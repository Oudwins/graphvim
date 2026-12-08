package prs_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/prs/prstest"
)

func TestWorktreeAtHead(t *testing.T) {
	f := prstest.NewFixture(t)
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	ctx := context.Background()
	pr := prstest.PR
	if _, _, err := s.Prepare(ctx, pr, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	dir, err := s.Worktree(ctx, pr)
	if c := s.Checkout(pr); err != nil || c != (prs.Checkout{State: prs.CheckoutReady, Head: f.Head}) {
		t.Fatalf("worktree %q %+v %v", dir, c, err)
	}
	wt := prstest.OpenRepo(t, dir)
	if head := wt.Git("rev-parse", "HEAD"); head != f.Head {
		t.Fatalf("worktree HEAD %s, want %s", head, f.Head)
	}
	// A change made in it is dropped when the head moves.
	if err := os.WriteFile(filepath.Join(dir, "a.go"), []byte("scribbled"), 0o644); err != nil {
		t.Fatal(err)
	}
	wt.Git("checkout", "--quiet", "--detach", "--force", f.Base)
	os.WriteFile(filepath.Join(dir, "a.go"), []byte("scribbled"), 0o644)
	if _, err := s.Worktree(ctx, pr); err != nil {
		t.Fatal(err)
	}
	if head := wt.Git("rev-parse", "HEAD"); head != f.Head {
		t.Fatalf("worktree HEAD %s after a second call, want %s", head, f.Head)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, "a.go")); string(got) == "scribbled" {
		t.Fatal("the change survived")
	}
	// Deleting the PR's folder and asking again makes a new one.
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Worktree(ctx, pr); err != nil || s.Checkout(pr).State != prs.CheckoutReady {
		t.Fatalf("again: %+v %v", s.Checkout(pr), err)
	}
}

// A PR opened without a checkout gets its worktree from the daemon's
// clone of the repository, made once in the cache.
func TestWorktreeFromClone(t *testing.T) {
	f := prstest.NewFixture(t)
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	ctx := context.Background()
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	dir, err := s.Worktree(ctx, prstest.PR)
	if err != nil || s.Checkout(prstest.PR).State != prs.CheckoutReady {
		t.Fatalf("worktree %q %+v %v", dir, s.Checkout(prstest.PR), err)
	}
	if head := prstest.OpenRepo(t, dir).Git("rev-parse", "HEAD"); head != f.Head {
		t.Fatalf("worktree HEAD %s, want %s", head, f.Head)
	}
	clone := filepath.Join(root, "acme", "widgets", "clone")
	if _, err := os.Stat(filepath.Join(clone, ".git")); err != nil {
		t.Fatalf("no clone: %v", err)
	}
	// The clone is not made again.
	f.GitHub.CloneErr = errors.New("cloned twice")
	if _, err := s.Worktree(ctx, prstest.PR); err != nil || s.Checkout(prstest.PR).State != prs.CheckoutReady {
		t.Fatalf("again: %+v %v", s.Checkout(prstest.PR), err)
	}
}

// With no checkout and no clone, the worktree is an empty folder.
func TestWorktreeWithoutCheckout(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.CloneErr = errors.New("gh: not signed in")
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	dir, err := s.Worktree(ctx, prstest.PR)
	want := prs.Checkout{State: prs.CheckoutFailed, Head: f.Head, Error: "gh: not signed in"}
	if c := s.Checkout(prstest.PR); err != nil || c != want {
		t.Fatalf("worktree %q %+v %v", dir, c, err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("%s is not empty", dir)
	}
}

// A merged or closed PR's worktree goes, with what was made in it, once
// its agent lets it go; an open PR's stays.
func TestSweepWorktrees(t *testing.T) {
	f := prstest.NewFixture(t)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	dir, err := s.Worktree(ctx, prstest.PR)
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(dir, "built.txt"), []byte("x"), 0o644)
	asked := 0
	release := func(paths.PR) bool { asked++; return asked > 1 }
	s.SweepWorktrees(ctx, release)
	if _, err := os.Stat(dir); err != nil || asked != 0 {
		t.Fatalf("an open PR's worktree: %v, asked %d", err, asked)
	}
	f.GitHub.State = "MERGED"
	s.SweepWorktrees(ctx, release)
	if _, err := os.Stat(dir); err != nil || asked != 1 {
		t.Fatalf("a busy agent's worktree: %v, asked %d", err, asked)
	}
	s.SweepWorktrees(ctx, release)
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("a merged PR's worktree is still there: %v", err)
	}
	if c := s.Checkout(prstest.PR); c.State != prs.CheckoutRemoved {
		t.Fatalf("status %+v", c)
	}
	if list := f.Repo.Git("worktree", "list"); strings.Contains(list, dir) {
		t.Fatalf("the checkout still lists it: %s", list)
	}
}

// A clone cut short (the daemon stopped during it) is not taken for one:
// the next try clones again.
func TestCloneCutShortIsMadeAgain(t *testing.T) {
	f := prstest.NewFixture(t)
	clones := 0
	f.GitHub.BeforeClone = func(dir string) {
		clones++
		if clones == 1 {
			os.MkdirAll(filepath.Join(dir, ".git"), 0o755)
			f.GitHub.CloneErr = errors.New("signal: killed")
		}
	}
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	s.Worktree(ctx, prstest.PR)
	if c := s.Checkout(prstest.PR); c.State != prs.CheckoutFailed {
		t.Fatalf("after the cut: %+v", c)
	}
	f.GitHub.CloneErr = nil
	s.Worktree(ctx, prstest.PR)
	if c := s.Checkout(prstest.PR); c.State != prs.CheckoutReady || clones != 2 {
		t.Fatalf("after the second try: %+v, %d clones", c, clones)
	}
}
