package prs_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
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

// GitHub's diff of a PR may differ from the checkout's for the same commits
// (here: more context lines). A base built from one and then from the other
// keeps the diff hash but not the hunks: the diff changed, so the tabs that
// cite the old hunk ids are stale.
func TestOtherRenderingIsAChangedDiff(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.Diff = f.Repo.Git("diff", "-U5", f.Base, f.Head) + "\n"
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	store, _ := s.TestStore(t, prstest.PR)
	writeNotes(t, store, "h1")
	before, _ := store.Base()
	base, diff, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir)
	if err != nil || diff != prs.DiffChanged {
		t.Fatalf("prepare: %q %v", diff, err)
	}
	if base.Pr.DiffHash != before.Pr.DiffHash || hunkIDs(base) != "h2" {
		t.Fatalf("hash %s (was %s), hunks %s", base.Pr.DiffHash, before.Pr.DiffHash, hunkIDs(base))
	}
	if d, _ := store.Doc(); !d.Tabs[0].Stale {
		t.Fatal("the tab citing h1 must be stale")
	}
}

// A rebase that leaves the diff alone, read through GitHub because the
// checkout does not have the new head, is an unchanged diff from a base the
// checkout built: the same content through the other path.
func TestRebaseThroughGitHubIsUnchanged(t *testing.T) {
	f := prstest.NewFixture(t)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	store, _ := s.TestStore(t, prstest.PR)
	writeNotes(t, store, "h1")
	// The rebased head exists on GitHub only; fetching it fails.
	f.GitHub.Meta.HeadRefOid = strings.Repeat("e", 40)
	f.Repo.Git("config", "url."+prstest.NewRepo(t).Dir+".insteadOf", "https://github.com/acme/widgets.git")
	diff, ok, err := s.Refresh(ctx, prstest.PR, live(f.GitHub.Meta.HeadRefOid, "main", f.Base))
	if !ok || err != nil || diff != prs.DiffUnchanged {
		t.Fatalf("%q ok %v err %v", diff, ok, err)
	}
	b, _ := store.Base()
	if b.Pr.MergeBaseOid != "" || b.Pr.HeadOid != f.GitHub.Meta.HeadRefOid || hunkIDs(b) != "h1" {
		t.Fatalf("base = %+v %s", b.Pr, hunkIDs(b))
	}
	if snap, _ := store.Snapshot(); snap.Stale || len(snap.Issues) != 0 {
		t.Fatalf("stale %v issues %+v", snap.Stale, snap.Issues)
	}
}

// Edits GitHub makes without a commit (title, description, names) reach the
// stored pr on the next refresh: no diff is read and nothing goes stale.
func TestRefreshInfo(t *testing.T) {
	f := prstest.NewFixture(t)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	store, _ := s.TestStore(t, prstest.PR)
	writeNotes(t, store, "h1")
	var announced []string
	s.Announce = func(_ paths.PR, snap doc.Snapshot, diff prs.Diff, err error) {
		announced = append(announced, diff+":"+snap.Pr.Title)
	}
	f.GitHub.DiffErr = errors.New("must not fetch")
	l := live(f.Head, "main", f.Base)
	if _, ok, err := s.Refresh(ctx, prstest.PR, l); ok || err != nil {
		t.Fatalf("same info: ok %v err %v", ok, err)
	}
	l.Info.Title, l.Info.BodyHTML, l.Info.Author, l.Info.HeadRefName = "Spell it", "<p>new</p>", "dev2", "spelling"
	diff, ok, err := s.Refresh(ctx, prstest.PR, l)
	if !ok || err != nil || diff != prs.DiffUnchanged {
		t.Fatalf("%q ok %v err %v", diff, ok, err)
	}
	b, _ := store.Base()
	if b.Pr.Title != "Spell it" || b.Pr.BodyHTML != "<p>new</p>" || b.Pr.Author != "dev2" || b.Pr.HeadRefName != "spelling" || b.Pr.HeadOid != f.Head || hunkIDs(b) != "h1" {
		t.Fatalf("base = %+v %s", b.Pr, hunkIDs(b))
	}
	if d, _ := store.Doc(); d.Tabs[0].Stale {
		t.Fatal("an info edit marks nothing stale")
	}
	if strings.Join(announced, ",") != "unchanged:Spell it" {
		t.Fatalf("announced %v", announced)
	}
	// The stack moving on (a PR of it reviewed or checked) is stored too.
	l.Info.Stack = &github.Stack{Number: 4, BaseRefName: "main", Size: 1, Entries: []github.StackEntry{{Position: 1, Number: prstest.PR.Number, Checks: "PENDING"}}}
	if diff, ok, err := s.Refresh(ctx, prstest.PR, l); !ok || err != nil || diff != prs.DiffUnchanged {
		t.Fatalf("new stack: %q ok %v err %v", diff, ok, err)
	}
	l.Info.Stack = &github.Stack{Number: 4, BaseRefName: "main", Size: 1, Entries: []github.StackEntry{{Position: 1, Number: prstest.PR.Number, Checks: "SUCCESS"}}}
	if diff, ok, err := s.Refresh(ctx, prstest.PR, l); !ok || err != nil || diff != prs.DiffUnchanged {
		t.Fatalf("stack checks: %q ok %v err %v", diff, ok, err)
	}
	if b, _ := store.Base(); b.Pr.Stack == nil || b.Pr.Stack.Entries[0].Checks != "SUCCESS" {
		t.Fatalf("stored stack = %+v", b.Pr.Stack)
	}
	l.Info.Stack = &github.Stack{Number: 4, BaseRefName: "main", Size: 1, Entries: []github.StackEntry{{Position: 1, Number: prstest.PR.Number, Checks: "SUCCESS"}}}
	if _, ok, err := s.Refresh(ctx, prstest.PR, l); ok || err != nil {
		t.Fatalf("same stack: ok %v err %v", ok, err)
	}
}

// A checkout that has one of the PR's commits is the PR's repository even
// with no remote for it: a failed fetch is GitHub's or the network's
// failure, not a bad checkout.
func TestPrepareFetchFailsInTheRightCheckout(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.Meta.HeadRefOid = strings.Repeat("e", 40)
	f.Repo.Git("config", "url."+prstest.NewRepo(t).Dir+".insteadOf", "https://github.com/acme/widgets.git")
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	_, _, err := s.Prepare(context.Background(), prstest.PR, f.Repo.Dir)
	if err == nil || errors.Is(err, prs.ErrNotCheckout) || !strings.Contains(err.Error(), "fetching the PR's commits") {
		t.Fatalf("err = %v", err)
	}
}

// A remote on another host whose URL ends in owner/repo (an SSH host alias,
// say; here a directory) is fetched from before the public URL.
func TestPrepareFetchesFromAliasRemote(t *testing.T) {
	f := prstest.NewFixture(t)
	dir := filepath.Join(t.TempDir(), "gh-work", "acme", "widgets")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	other := prstest.OpenRepo(t, dir)
	other.Git("init", "-q")
	other.Git("fetch", "-q", f.Repo.Dir, "HEAD")
	other.Git("reset", "-q", "--hard", "FETCH_HEAD")
	head := other.Commit(map[string]string{"b.go": "x\n"})
	other.Git("update-ref", "refs/pull/7/head", head)
	other.Git("update-ref", "refs/heads/main", f.Base)
	f.GitHub.Meta.HeadRefOid = head
	f.GitHub.Diff = other.Git("diff", f.Base, head) + "\n"
	f.Repo.Git("remote", "add", "work", dir)
	f.Repo.Git("config", "url."+prstest.NewRepo(t).Dir+".insteadOf", "https://github.com/acme/widgets.git")
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	base, _, err := s.Prepare(context.Background(), prstest.PR, f.Repo.Dir)
	if err != nil || base.Pr.HeadOid != head || base.Pr.MergeBaseOid != f.Base {
		t.Fatalf("base = %+v, %v", base.Pr, err)
	}
}

// A PR's store stays in memory only while an operation runs on it or
// someone holds it, and operations racing its eviction share one store, so
// no write is lost.
func TestStoresEvictIdleEntries(t *testing.T) {
	f := prstest.NewFixture(t)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	if n := s.Open(); n != 0 {
		t.Fatalf("%d open after prepare", n)
	}
	release := s.Hold(prstest.PR)
	if n := s.Open(); n != 1 {
		t.Fatalf("%d open while held", n)
	}
	release()
	if n := s.Open(); n != 0 {
		t.Fatalf("%d open after release", n)
	}

	// A write in progress keeps the entry, and its events lock, through
	// another user coming and going: a second write waits for it.
	entered, finish := make(chan struct{}), make(chan struct{})
	go s.Write(prstest.PR, func(*doc.Store) error {
		close(entered)
		<-finish
		return nil
	})
	<-entered
	s.Hold(prstest.PR)()
	second := make(chan struct{})
	go func() {
		s.Write(prstest.PR, func(*doc.Store) error { return nil })
		close(second)
	}()
	select {
	case <-second:
		t.Fatal("a second write ran while the first held the PR")
	case <-time.After(100 * time.Millisecond):
	}
	close(finish)
	<-second

	var wg sync.WaitGroup
	for i := range 20 {
		wg.Add(3)
		go func() {
			defer wg.Done()
			id := fmt.Sprintf("t%d", i)
			if _, err := s.Write(prstest.PR, func(st *doc.Store) error {
				p := prose.New()
				p.(*prose.Block).Markdown = id
				return st.PutTab(doc.Tab{ID: id, Title: id, Blocks: []catalog.Block{p}}, -1)
			}); err != nil {
				t.Error(err)
			}
		}()
		go func() {
			defer wg.Done()
			release := s.Hold(prstest.PR)
			defer release()
			if _, err := s.Snapshot(prstest.PR); err != nil {
				t.Error(err)
			}
		}()
		go func() {
			defer wg.Done()
			if _, _, err := s.Refresh(ctx, prstest.PR, live(f.Head, "main", f.Base)); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	snap, err := s.Snapshot(prstest.PR)
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Tabs) != 22 { // description, review and the 20 written
		t.Fatalf("%d tabs, want 22", len(snap.Tabs))
	}
	if n := s.Open(); n != 0 {
		t.Fatalf("%d open at the end", n)
	}
}

// A rebuild through the other path with the same content keeps the stored
// hunks the pages hold, even where the renderings differ in what content
// leaves out (here the header's context text).
func TestUnchangedKeepsStoredHunks(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.Diff = strings.Replace(f.GitHub.Diff, "@@ -1,6 +1,6 @@", "@@ -1,6 +1,6 @@ func x()", 1)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	store, _ := s.TestStore(t, prstest.PR)
	before, _ := store.Base()
	base, diff, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir)
	if err != nil || diff != prs.DiffUnchanged {
		t.Fatalf("prepare: %q %v", diff, err)
	}
	if before.Hunks[0].Context != "func x()" || base.Hunks[0].Header != before.Hunks[0].Header || base.Pr.MergeBaseOid != f.Base {
		t.Fatalf("hunk %+v, was %+v; pr %+v", base.Hunks[0], before.Hunks[0], base.Pr)
	}
	if stored, _ := store.Base(); stored.Hunks[0].Header != before.Hunks[0].Header {
		t.Fatalf("stored header %q", stored.Hunks[0].Header)
	}
}

// A renamed or transferred repository keeps the PR's key under its old
// name: a checkout whose remote names the new one is the PR's and is
// fetched from, and the public URL and errors use the new name.
func TestPrepareFetchesFromRenamedRepositoryRemote(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.Meta.Owner, f.GitHub.Meta.Repo = "NewCo", "gadgets"
	dir := filepath.Join(t.TempDir(), "newco", "gadgets")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	other := prstest.OpenRepo(t, dir)
	other.Git("init", "-q")
	other.Git("fetch", "-q", f.Repo.Dir, "HEAD")
	other.Git("reset", "-q", "--hard", "FETCH_HEAD")
	head := other.Commit(map[string]string{"b.go": "x\n"})
	other.Git("update-ref", "refs/pull/7/head", head)
	other.Git("update-ref", "refs/heads/main", f.Base)
	f.GitHub.Meta.HeadRefOid = head
	f.GitHub.Diff = other.Git("diff", f.Base, head) + "\n"
	f.Repo.Git("remote", "add", "origin", "git@github.com:NewCo/gadgets.git")
	f.Repo.Git("config", "url."+dir+".insteadOf", "git@github.com:NewCo/gadgets.git")
	for _, public := range []string{"https://github.com/acme/widgets.git", "https://github.com/NewCo/gadgets.git"} {
		f.Repo.Git("config", "url."+prstest.NewRepo(t).Dir+".insteadOf", public)
	}
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	base, _, err := s.Prepare(context.Background(), prstest.PR, f.Repo.Dir)
	if err != nil || base.Pr.HeadOid != head || base.Pr.MergeBaseOid != f.Base {
		t.Fatalf("base = %+v, %v", base.Pr, err)
	}

	// A checkout with none of the PR's commits and no remote for it is
	// another repository's, named as GitHub names the PR's.
	unrelated := prstest.NewRepo(t)
	unrelated.Commit(map[string]string{"z": "z\n"})
	unrelated.Git("config", "url."+prstest.NewRepo(t).Dir+".insteadOf", "https://github.com/NewCo/gadgets.git")
	unrelated.Git("config", "url."+prstest.NewRepo(t).Dir+".insteadOf", "https://github.com/acme/widgets.git")
	_, _, err = s.Prepare(context.Background(), prstest.PR, unrelated.Dir)
	if !errors.Is(err, prs.ErrNotCheckout) || !strings.Contains(err.Error(), "no remote for github.com/NewCo/gadgets") {
		t.Fatalf("err = %v", err)
	}
}

// Every read of the PR from GitHub, the prepare's and the page's, goes to
// Saw with the PR's state.
func TestSaw(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.Meta.Row = github.InboxPR{Number: prstest.PR.Number, Title: "prepared"}
	f.GitHub.Meta.Status.State = "OPEN"
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	var saw []string
	s.Saw = func(pr paths.PR, row github.InboxPR, state string) {
		if pr != prstest.PR {
			t.Errorf("saw %v", pr)
		}
		saw = append(saw, row.Title+":"+state)
	}
	ctx := context.Background()
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	l := live(f.Head, "main", f.Base)
	l.Row = github.InboxPR{Number: prstest.PR.Number, Title: "page"}
	l.Info.Status.State = "CLOSED"
	if _, _, err := s.Refresh(ctx, prstest.PR, l); err != nil {
		t.Fatal(err)
	}
	// A read with no row (a fake's, or a base's own metadata) is not one.
	if _, _, err := s.Refresh(ctx, prstest.PR, live(f.Head, "main", f.Base)); err != nil {
		t.Fatal(err)
	}
	if strings.Join(saw, ",") != "prepared:OPEN,prepared:OPEN,page:CLOSED" {
		t.Fatalf("saw %v", saw)
	}
}

// The inbox's read of a PR brings the stored base's title and status to it,
// announced like an unchanged diff; the same read again changes nothing.
func TestObserve(t *testing.T) {
	f := prstest.NewFixture(t)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	row := github.InboxPR{Number: prstest.PR.Number, Title: "Read by the inbox", Checks: "SUCCESS"}
	current := func() bool { return true }
	if err := s.Observe(prstest.PR, row, current); err != nil || s.Has(prstest.PR) {
		t.Fatalf("no base: err %v, has %v", err, s.Has(prstest.PR))
	}
	ctx := context.Background()
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	var announced []string
	s.Announce = func(_ paths.PR, snap doc.Snapshot, diff prs.Diff, err error) {
		announced = append(announced, diff+":"+snap.Pr.Title+":"+snap.Pr.Status.CI)
	}
	// A newer read of the PR is not overwritten.
	stale := row
	stale.Title = "Older than the page's read"
	if err := s.Observe(prstest.PR, stale, func() bool { return false }); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := s.Observe(prstest.PR, row, current); err != nil {
			t.Fatal(err)
		}
	}
	store, _ := s.TestStore(t, prstest.PR)
	b, _ := store.Base()
	if b.Pr.Title != "Read by the inbox" || b.Pr.Status.State != "OPEN" || b.Pr.Status.CI != github.CIPassed || b.Pr.HeadOid != f.Head {
		t.Fatalf("base = %+v", b.Pr)
	}
	if strings.Join(announced, ",") != "unchanged:Read by the inbox:passed" {
		t.Fatalf("announced %v", announced)
	}
}
