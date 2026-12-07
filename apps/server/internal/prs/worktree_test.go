package prs_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"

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
	dir, checkout, err := s.Worktree(ctx, pr)
	if err != nil || !checkout {
		t.Fatalf("worktree %q %v %v", dir, checkout, err)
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
	if _, _, err := s.Worktree(ctx, pr); err != nil {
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
	if _, checkout, err := s.Worktree(ctx, pr); err != nil || !checkout {
		t.Fatalf("again: %v %v", checkout, err)
	}
}

func TestWorktreeWithoutCheckout(t *testing.T) {
	f := prstest.NewFixture(t)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	dir, checkout, err := s.Worktree(ctx, prstest.PR)
	if err != nil || checkout {
		t.Fatalf("worktree %q %v %v", dir, checkout, err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("%s is not empty", dir)
	}
}
