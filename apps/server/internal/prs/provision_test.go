package prs_test

import (
	"context"
	"errors"
	"maps"
	"path/filepath"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog/prose"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/prs/prstest"
)

// provisioning runs s's Provision until the test ends and returns the
// checkout states it announces, in order.
func provisioning(t *testing.T, s *prs.Stores) <-chan prs.Checkout {
	t.Helper()
	states := make(chan prs.Checkout, 64)
	s.AnnounceCheckout = func(pr paths.PR, c prs.Checkout) {
		if pr == prstest.PR {
			states <- c
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		s.Provision(ctx)
		close(done)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("Provision did not stop with its context")
		}
	})
	return states
}

// until reads states up to one in state and returns the states read.
func until(t *testing.T, states <-chan prs.Checkout, state string) []string {
	t.Helper()
	var seen []string
	for {
		select {
		case c := <-states:
			seen = append(seen, c.State)
			if c.State == state {
				return seen
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("no %s state, saw %v", state, seen)
		}
	}
}

func eqStates(t *testing.T, got []string, want ...string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("states %v, want %v", got, want)
	}
	for i := range got {
		if got[i] != want[i] {
			t.Fatalf("states %v, want %v", got, want)
		}
	}
}

func baseOf(t *testing.T, s *prs.Stores) doc.Base {
	t.Helper()
	store, err := s.TestStore(t, prstest.PR)
	if err != nil {
		t.Fatal(err)
	}
	b, err := store.Base()
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func worktreeHead(t *testing.T, root string) string {
	t.Helper()
	return prstest.OpenRepo(t, filepath.Join(paths.PRDir(root, prstest.PR), "worktree")).Git("rev-parse", "HEAD")
}

// A PR whose page is first loaded is built from GitHub at once, then
// cloned, built again through the clone and given its worktree in the
// background; loading it again costs nothing more.
func TestProvisionAtFirstLoad(t *testing.T) {
	f := prstest.NewFixture(t)
	var c counted
	root := t.TempDir()
	s := prs.New(root, c.reader(f))
	states := provisioning(t, s)
	ctx := context.Background()
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	eqStates(t, until(t, states, prs.CheckoutReady), prs.CheckoutQueued, prs.CheckoutCloning, prs.CheckoutFetching, prs.CheckoutReady)
	clone := filepath.Join(root, "acme", "widgets", "clone")
	if b := baseOf(t, s); b.Pr.RepoDir != clone || b.Pr.MergeBaseOid != f.Base || b.Pr.HeadOid != f.Head {
		t.Fatalf("base %+v", b.Pr)
	}
	if got := s.Checkout(prstest.PR); got != (prs.Checkout{State: prs.CheckoutReady, Head: f.Head}) {
		t.Fatalf("status %+v", got)
	}
	if head := worktreeHead(t, root); head != f.Head {
		t.Fatalf("worktree HEAD %s, want %s", head, f.Head)
	}
	c.took()
	f.GitHub.CloneErr = errors.New("cloned twice")
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	if err := s.Prefetch(ctx, prstest.PR, f.Head, "main"); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-states:
		t.Fatalf("provisioned again: %+v", got)
	case <-time.After(100 * time.Millisecond):
	}
	if got := c.took(); got != [2]int32{} {
		t.Fatalf("loading it again took %v calls", got)
	}
	// Excerpts read the checkout.
	if line, err := excerpt(t, s, "a.go"); err != nil || line != "1" {
		t.Fatalf("excerpt %q %v", line, err)
	}
}

// A PR the inbox lists is provisioned through the checkout another PR of its
// repository was prepared from, with no clone.
func TestProvisionAtPrefetch(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.CloneErr = errors.New("no clone wanted")
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	other := paths.PR{Owner: "acme", Repo: "widgets", Number: 8}
	if err := prepared(root, other, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	states := provisioning(t, s)
	if err := s.Prefetch(context.Background(), prstest.PR, f.Head, "main"); err != nil {
		t.Fatal(err)
	}
	eqStates(t, until(t, states, prs.CheckoutReady), prs.CheckoutQueued, prs.CheckoutFetching, prs.CheckoutReady)
	if b := baseOf(t, s); b.Pr.RepoDir != f.Repo.Dir || b.Pr.MergeBaseOid != f.Base {
		t.Fatalf("base %+v", b.Pr)
	}
}

// prepared stores a base for pr built through dir, as a prepare of another
// PR leaves it, for repoFor to find.
func prepared(root string, pr paths.PR, dir string) error {
	store, err := doc.Open(paths.PRDir(root, pr), nil)
	if err != nil {
		return err
	}
	return store.SetBase(doc.Base{Pr: doc.Pr{SnapshotPr: doc.SnapshotPr{Key: pr, Number: pr.Number, HeadOid: "x", Generation: "g"}, RepoDir: dir}}, false)
}

// A PR with written tabs keeps its base, so they do not go stale: the
// checkout is set in it for Refresh to build through, and the worktree is
// at the base's head.
func TestProvisionKeepsWrittenTabs(t *testing.T) {
	f := prstest.NewFixture(t)
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	ctx := context.Background()
	// Discovered before it is provisioned.
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	p := prose.New()
	p.(*prose.Block).Markdown = "hi"
	if _, err := s.Write(prstest.PR, func(st *doc.Store) error {
		return st.PutTab(doc.Tab{ID: "notes", Title: "Notes", Blocks: []catalog.Block{p}}, -1)
	}); err != nil {
		t.Fatal(err)
	}
	before := baseOf(t, s)
	// The PR moved since: only its page's refresh may say so.
	pushed := f.Repo.Commit(map[string]string{"a.go": prstest.Lines("1", "two", "three", "4", "5", "6", "7", "8", "9", "10")})
	f.SetHead(pushed)
	until(t, provisioning(t, s), prs.CheckoutReady)
	clone := filepath.Join(root, "acme", "widgets", "clone")
	b := baseOf(t, s)
	if b.Pr.RepoDir != clone || b.Pr.MergeBaseOid != "" || b.Pr.HeadOid != f.Head || b.Pr.Generation != before.Pr.Generation {
		t.Fatalf("base %+v", b.Pr)
	}
	if written, stale, err := s.Written(prstest.PR); !written || stale || err != nil {
		t.Fatalf("written %v stale %v %v", written, stale, err)
	}
	if head := worktreeHead(t, root); head != f.Head {
		t.Fatalf("worktree HEAD %s, want the base's %s", head, f.Head)
	}
}

// A failed clone is said with its error and not tried again for the same
// head until the checkout retry passed.
func TestProvisionFailure(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.CloneErr = errors.New("gh: not signed in")
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	now := time.Now()
	s.Now = func() time.Time { return now }
	states := provisioning(t, s)
	ctx := context.Background()
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	eqStates(t, until(t, states, prs.CheckoutFailed), prs.CheckoutQueued, prs.CheckoutCloning, prs.CheckoutFailed)
	want := prs.Checkout{State: prs.CheckoutFailed, Head: f.Head, Error: "gh: not signed in"}
	if got := s.Checkout(prstest.PR); got != want {
		t.Fatalf("status %+v", got)
	}
	f.GitHub.CloneErr = nil
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-states:
		t.Fatalf("tried again at once: %+v", got)
	case <-time.After(100 * time.Millisecond):
	}
	now = now.Add(6 * time.Minute)
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	until(t, states, prs.CheckoutReady)
}

// When the head moves, the refresh rebuilds the base through the checkout
// and the worktree follows it to the new head.
func TestRefreshMovesTheWorktree(t *testing.T) {
	f := prstest.NewFixture(t)
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	states := provisioning(t, s)
	ctx := context.Background()
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	eqStates(t, until(t, states, prs.CheckoutReady), prs.CheckoutQueued, prs.CheckoutFetching, prs.CheckoutReady)
	pushed := f.Repo.Commit(map[string]string{"a.go": prstest.Lines("1", "two", "three", "4", "5", "6", "7", "8", "9", "10")})
	f.SetHead(pushed)
	live := github.Snapshot{HeadOid: pushed, BaseRefName: "main", BaseRefOid: f.Base, Info: prstest.Info}
	if _, ok, err := s.Refresh(ctx, prstest.PR, live); !ok || err != nil {
		t.Fatalf("refresh %v %v", ok, err)
	}
	eqStates(t, until(t, states, prs.CheckoutReady), prs.CheckoutQueued, prs.CheckoutFetching, prs.CheckoutReady)
	if b := baseOf(t, s); b.Pr.HeadOid != pushed || b.Pr.MergeBaseOid == "" {
		t.Fatalf("base %+v", b.Pr)
	}
	if head := worktreeHead(t, root); head != pushed {
		t.Fatalf("worktree HEAD %s, want %s", head, pushed)
	}
}

// PRs of other repositories are provisioned at once, each repository's
// clone made once: a PR of a repository being cloned waits for it.
func TestProvisionRepositoriesInParallel(t *testing.T) {
	f := prstest.NewFixture(t)
	same := paths.PR{Owner: "acme", Repo: "widgets", Number: 8}
	other := paths.PR{Owner: "acme", Repo: "gadgets", Number: 9}
	f.GitHub.Also = []paths.PR{same, other}
	started := make(chan string, 4)
	release := make(chan struct{})
	f.GitHub.BeforeClone = func(dir string) {
		started <- dir
		<-release
	}
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		s.Provision(ctx)
		close(done)
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
	for _, pr := range []paths.PR{prstest.PR, same, other} {
		if err := s.EnsureBase(ctx, pr); err != nil {
			t.Fatal(err)
		}
	}
	clones := map[string]bool{}
	for range 2 {
		select {
		case dir := <-started:
			clones[dir] = true
		case <-time.After(10 * time.Second):
			t.Fatalf("clones started together: %v", clones)
		}
	}
	want := map[string]bool{filepath.Join(root, "acme", "widgets", "clone.partial"): true, filepath.Join(root, "acme", "gadgets", "clone.partial"): true}
	if !maps.Equal(clones, want) {
		t.Fatalf("clones %v, want %v", clones, want)
	}
	close(release)
	deadline := time.Now().Add(10 * time.Second)
	for _, pr := range []paths.PR{prstest.PR, same, other} {
		for s.Checkout(pr).State != prs.CheckoutReady {
			if time.Now().After(deadline) {
				t.Fatalf("%v: %+v", pr, s.Checkout(pr))
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	if len(started) != 0 {
		t.Fatalf("a repository was cloned twice: %s", <-started)
	}
}
