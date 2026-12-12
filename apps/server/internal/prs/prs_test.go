package prs_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/all"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog/prose"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/prs/prstest"
)

func TestPrepare(t *testing.T) {
	f := prstest.NewFixture(t)
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	ctx := context.Background()
	pr := prstest.PR

	if s.Has(pr) {
		t.Fatal("Has before prepare")
	}
	base, diff, err := s.Prepare(ctx, pr, f.Repo.Dir)
	if err != nil {
		t.Fatal(err)
	}
	if diff != prs.DiffNew {
		t.Fatalf("diff = %q, want new", diff)
	}
	if base.Pr.MergeBaseOid != f.Base || base.Pr.HeadOid != f.Head || base.Pr.RepoDir != f.Repo.Dir {
		t.Fatalf("pr = %+v", base.Pr)
	}
	if len(base.Hunks) != 1 || base.Hunks[0].ID != "h1" || base.Hunks[0].Path != "a.go" {
		t.Fatalf("hunks = %+v", base.Hunks)
	}
	if !s.Has(pr) {
		t.Fatal("Has after prepare")
	}

	// Write a tab, then re-prepare with the same diff: the doc stays.
	store, err := s.TestStore(t, pr)
	if err != nil {
		t.Fatal(err)
	}
	p := prose.New()
	p.(*prose.Block).Markdown = "hi"
	if err := store.PutTab(doc.Tab{ID: "notes", Title: "Notes", Blocks: []catalog.Block{p}}, -1); err != nil {
		t.Fatal(err)
	}
	if _, diff, err = s.Prepare(ctx, pr, f.Repo.Dir); err != nil || diff != prs.DiffUnchanged {
		t.Fatalf("second prepare: %q %v", diff, err)
	}

	// New diff: written tabs are marked stale, not dropped.
	f.SetHead(f.Repo.Commit(map[string]string{"a.go": prstest.Lines("1", "2", "three", "4", "5", "6", "7", "8", "9", "ten")}))
	if _, diff, err = s.Prepare(ctx, pr, f.Repo.Dir); err != nil || diff != prs.DiffChanged {
		t.Fatalf("third prepare: %q %v", diff, err)
	}
	d, _ := store.Doc()
	if len(d.Tabs) != 1 || !d.Tabs[0].Stale || len(d.Tabs[0].Blocks) != 1 {
		t.Fatalf("changed diff must mark the tab stale, got %+v", d.Tabs)
	}
	if snap, _ := store.Snapshot(); !snap.Stale {
		t.Fatal("snapshot must be stale")
	}
	if _, err := os.Stat(filepath.Join(paths.PRDir(root, pr), "doc.previous.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("no doc.previous.json expected: %v", err)
	}

	list, err := s.List()
	if err != nil || len(list) != 1 || list[0].Pr.Title != "Spell three" {
		t.Fatalf("list = %+v, %v", list, err)
	}
}

func TestPrepareComparesHunksWithoutHash(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.DiffErr = errors.New("diff too large")
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	if _, diff, _ := s.Prepare(ctx, prstest.PR, f.Repo.Dir); diff != prs.DiffUnchanged {
		t.Fatalf("diff = %q, want unchanged", diff)
	}
}

// movingHead returns f's reader whose head moves to the commit next
// returns (once, or on every diff fetch when always is set) just before
// GitHub's diff is read, as a push landing mid-prepare does.
func movingHead(f *prstest.Fixture, next func() string, always bool) prs.GitHub {
	gh := f.GitHub.Reader()
	diff, moved := gh.Diff, false
	gh.Diff = func(ctx context.Context, pr paths.PR) (string, error) {
		if always || !moved {
			moved = true
			f.SetHead(next())
		}
		return diff(ctx, pr)
	}
	return gh
}

func TestPrepareHeadMovesWhileReading(t *testing.T) {
	ctx := context.Background()
	for _, fromGitHub := range []bool{false, true} {
		f := prstest.NewFixture(t)
		var head string
		s := prs.New(t.TempDir(), movingHead(f, func() string {
			head = f.Repo.Commit(map[string]string{"b.go": "x\n"})
			return head
		}, false))
		prepare := func() (doc.Base, prs.Diff, error) { return s.Prepare(ctx, prstest.PR, f.Repo.Dir) }
		if fromGitHub {
			prepare = func() (doc.Base, prs.Diff, error) {
				if err := s.EnsureBase(ctx, prstest.PR); err != nil {
					return doc.Base{}, "", err
				}
				store, _ := s.TestStore(t, prstest.PR)
				b, err := store.Base()
				return b, prs.DiffNew, err
			}
		}
		base, _, err := prepare()
		if err != nil {
			t.Fatal(err)
		}
		if base.Pr.HeadOid != head || base.Pr.DiffHash != github.HashDiff(f.GitHub.Diff) || fileHunks(base) != "h1,h2" {
			t.Fatalf("github %v: base = %+v, hunks %s", fromGitHub, base.Pr, fileHunks(base))
		}
	}

	// A head that never stops moving is an error, not a mismatched base.
	f := prstest.NewFixture(t)
	i := 0
	s := prs.New(t.TempDir(), movingHead(f, func() string {
		i++
		return f.Repo.Commit(map[string]string{"b.go": strings.Repeat("x", i) + "\n"})
	}, true))
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err == nil || !strings.Contains(err.Error(), "kept moving") {
		t.Fatalf("want an error, got %v", err)
	}
	if s.Has(prstest.PR) {
		t.Fatal("nothing must be stored")
	}
}

func TestPrepareMissingCommit(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.Meta.HeadRefOid = "0123456789012345678901234567890123456789"
	// The fixture repo has no remote: the fallback URL would need the
	// network, so point a matching remote at an empty local repo instead.
	empty := prstest.NewRepo(t)
	f.Repo.Git("remote", "add", "origin", "https://github.com/acme/widgets.git")
	f.Repo.Git("config", "url."+empty.Dir+".insteadOf", "https://github.com/acme/widgets.git")
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	if _, _, err := s.Prepare(context.Background(), prstest.PR, f.Repo.Dir); err == nil {
		t.Fatal("want an error for a missing head commit")
	}
}

// excerpt writes a tab holding an excerpt of lines 1-1 of path at the
// head and returns that line, or the write's error.
func excerpt(t *testing.T, s *prs.Stores, path string) (string, error) {
	t.Helper()
	store, err := s.TestStore(t, prstest.PR)
	if err != nil {
		t.Fatal(err)
	}
	b, issues := catalog.UnmarshalBlock([]byte(`{"type":"excerpt","code":[{"path":"` + path + `","lines":[1,1]}]}`))
	if len(issues) > 0 {
		t.Fatal(issues.Error())
	}
	if err := store.PutTab(doc.Tab{ID: "excerpt", Title: "Excerpt", Blocks: []catalog.Block{b}}, -1); err != nil {
		return "", err
	}
	snap, err := store.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	return snap.Sources[doc.SourceKey(catalog.SideHead, path, 1, 1)][0], nil
}

// writeNotes stores one tab whose findings name hunk id.
func writeNotes(t *testing.T, store *doc.Store, id string) {
	t.Helper()
	b, issues := catalog.UnmarshalBlock([]byte(`{"type":"findings","items":[{"title":"t","severity":"low","note":"n","refs":[{"hunk":"` + id + `"}]}]}`))
	if len(issues) > 0 {
		t.Fatal(issues.Error())
	}
	if err := store.PutTab(doc.Tab{ID: "notes", Title: "Notes", Blocks: []catalog.Block{b}}, -1); err != nil {
		t.Fatal(err)
	}
}

func hunkIDs(b doc.Base) string {
	ids := []string{}
	for _, h := range b.Hunks {
		ids = append(ids, h.ID)
	}
	return strings.Join(ids, ",")
}

func TestUnchangedDiffNewHead(t *testing.T) {
	f := prstest.NewFixture(t)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	store, _ := s.TestStore(t, prstest.PR)
	writeNotes(t, store, "h1")

	// A rebase-like new commit with the same diff.
	f.Repo.Git("commit", "-q", "--allow-empty", "-m", "rebased")
	f.SetHead(f.Repo.Git("rev-parse", "HEAD"))
	base, diff, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir)
	if err != nil || diff != prs.DiffUnchanged {
		t.Fatalf("prepare: %q %v", diff, err)
	}
	if base.Pr.HeadOid != f.GitHub.Meta.HeadRefOid || hunkIDs(base) != "h1" {
		t.Fatalf("base = %+v", base.Pr)
	}
	snap, _ := store.Snapshot()
	if snap.Stale || len(snap.Issues) != 0 {
		t.Fatalf("stale %v, issues %+v", snap.Stale, snap.Issues)
	}
	for _, tab := range snap.Tabs {
		if tab.Stale {
			t.Fatalf("tab %s stale", tab.ID)
		}
	}
}

// setB points the fixture's head at a new commit where b.go holds content,
// or is deleted when content is "".
func setB(f *prstest.Fixture, content string) {
	if content == "" {
		f.Repo.Git("rm", "-q", "b.go")
		f.Repo.Git("commit", "-q", "-m", "rm b")
		f.SetHead(f.Repo.Git("rev-parse", "HEAD"))
		return
	}
	f.SetHead(f.Repo.Commit(map[string]string{"b.go": content}))
}

func fileHunks(b doc.Base) string {
	ids := []string{}
	for _, file := range b.Files {
		ids = append(ids, file.Hunks...)
	}
	return strings.Join(ids, ",")
}

func TestStableHunkIDs(t *testing.T) {
	f := prstest.NewFixture(t)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	step := func(b, want string) doc.Base {
		t.Helper()
		if b != "-" {
			setB(f, b)
		}
		base, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir)
		if err != nil {
			t.Fatal(err)
		}
		if got := hunkIDs(base); got != want {
			t.Fatalf("hunks = %s, want %s", got, want)
		}
		if got := fileHunks(base); got != want {
			t.Fatalf("file hunks = %s, want %s", got, want)
		}
		return base
	}
	step("-", "h1")
	step("x\n", "h1,h2")
	// b.go's hunk changes: a.go's h1 keeps its id, the new one gets h3.
	step("y\n", "h1,h3")
	// b.go goes away, then its first version comes back: h2 is never
	// handed out again.
	step("", "h1")
	base := step("x\n", "h1,h4")
	if base.HunkSeq != 4 {
		t.Fatalf("hunkSeq = %d", base.HunkSeq)
	}

	// A tab naming a hunk that is gone is stale and invalid.
	store, _ := s.TestStore(t, prstest.PR)
	writeNotes(t, store, "h4")
	step("y\n", "h1,h5")
	snap, _ := store.Snapshot()
	if !snap.Stale || len(snap.Issues) != 1 || !strings.Contains(snap.Issues[0].Message, "unknown hunk h4") {
		t.Fatalf("stale %v, issues %+v", snap.Stale, snap.Issues)
	}
}

func TestEnsureBase(t *testing.T) {
	f := prstest.NewFixture(t)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	store, _ := s.TestStore(t, prstest.PR)
	base, _ := store.Base()
	if base.Pr.RepoDir != "" || base.Pr.MergeBaseOid != "" || base.Pr.HeadOid != f.Head || base.Pr.DiffHash == "" || hunkIDs(base) != "h1" {
		t.Fatalf("base = %+v", base)
	}
	if _, err := excerpt(t, s, "a.go"); err == nil || !strings.Contains(err.Error(), "no checkout") {
		t.Fatalf("excerpt without checkout: %v", err)
	}
	// A checkout prepare of the same diff afterwards is unchanged.
	if _, diff, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil || diff != prs.DiffUnchanged {
		t.Fatalf("prepare after GitHub base: %q %v", diff, err)
	}
	if err := s.EnsureBase(ctx, paths.NewPR("acme", "widgets", 8)); err == nil {
		t.Fatal("want an error for an unknown PR")
	}
	// A base that exists is left alone: nothing is fetched.
	f.GitHub.DiffErr = errors.New("diff too large")
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatalf("existing base: %v", err)
	}
	if b, _ := store.Base(); b.Pr.MergeBaseOid != f.Base {
		t.Fatalf("the checkout base was replaced: %+v", b.Pr)
	}
	if err := prs.New(t.TempDir(), f.GitHub.Reader()).EnsureBase(ctx, prstest.PR); err == nil || !strings.Contains(err.Error(), "diff too large") {
		t.Fatalf("want gh's error, got %v", err)
	}
}

// A base stored before Info had the PR's status gets GitHub's, with its
// diff and tabs kept.
func TestEnsureBaseFillsMissingStatus(t *testing.T) {
	f := prstest.NewFixture(t)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	store, _ := s.TestStore(t, prstest.PR)
	writeNotes(t, store, "h1")
	old, _ := store.Base()
	old.Pr.Status = github.Status{}
	if err := store.SetBase(old, false); err != nil {
		t.Fatal(err)
	}
	f.GitHub.DiffErr = errors.New("diff too large")
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	b, _ := store.Base()
	if !reflect.DeepEqual(b.Pr.Status, prstest.Info.Status) || b.Pr.MergeBaseOid != f.Base {
		t.Fatalf("base = %+v", b.Pr)
	}
	if snap, _ := store.Snapshot(); len(snap.Tabs) == 0 || snap.Stale {
		t.Fatalf("tabs %d, stale %v", len(snap.Tabs), snap.Stale)
	}
}

func TestEnsureBaseRejectedLeavesNothing(t *testing.T) {
	f := prstest.NewFixture(t)
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	if err := s.EnsureBase(context.Background(), paths.NewPR("acme", "widgets", 8)); err == nil {
		t.Fatal("want an error for an unknown PR")
	}
	if entries, err := os.ReadDir(root); err != nil || len(entries) != 0 {
		t.Fatalf("cache after a rejected PR: %v %v", entries, err)
	}
}

// live is the snapshot of the fixture's PR at head on branch at commit base.
func live(head, branch, base string) github.Snapshot {
	return github.Snapshot{HeadOid: head, BaseRefName: branch, BaseRefOid: base, Info: prstest.Info}
}

func TestRefresh(t *testing.T) {
	ctx := context.Background()

	t.Run("no base", func(t *testing.T) {
		f := prstest.NewFixture(t)
		s := prs.New(t.TempDir(), f.GitHub.Reader())
		if _, ok, err := s.Refresh(ctx, prstest.PR, live("other", "main", "")); ok || err != nil {
			t.Fatalf("ok %v err %v", ok, err)
		}
		if s.Has(prstest.PR) {
			t.Fatal("refresh must not create a base")
		}
	})

	t.Run("same head", func(t *testing.T) {
		f := prstest.NewFixture(t)
		s := prs.New(t.TempDir(), f.GitHub.Reader())
		if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
			t.Fatal(err)
		}
		f.GitHub.DiffErr = errors.New("must not fetch")
		if _, ok, err := s.Refresh(ctx, prstest.PR, live(f.Head, "main", f.Base)); ok || err != nil {
			t.Fatalf("ok %v err %v", ok, err)
		}
	})

	t.Run("checkout", func(t *testing.T) {
		f := prstest.NewFixture(t)
		s := prs.New(t.TempDir(), f.GitHub.Reader())
		if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
			t.Fatal(err)
		}
		setB(f, "x\n")
		diff, ok, err := s.Refresh(ctx, prstest.PR, live(f.GitHub.Meta.HeadRefOid, "main", f.Base))
		if !ok || err != nil || diff != prs.DiffChanged {
			t.Fatalf("%q ok %v err %v", diff, ok, err)
		}
		store, _ := s.TestStore(t, prstest.PR)
		b, _ := store.Base()
		if b.Pr.RepoDir != f.Repo.Dir || b.Pr.MergeBaseOid != f.Base || hunkIDs(b) != "h1,h2" {
			t.Fatalf("base = %+v", b.Pr)
		}
		if line, err := excerpt(t, s, "b.go"); err != nil || line != "x" {
			t.Fatalf("excerpt at new head: %q %v", line, err)
		}
	})

	t.Run("fallback", func(t *testing.T) {
		f := prstest.NewFixture(t)
		s := prs.New(t.TempDir(), f.GitHub.Reader())
		now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
		s.Now = func() time.Time { return now }
		if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
			t.Fatal(err)
		}
		// Held open, as by an open page: the time of a failed try lives as
		// long as the store stays open.
		store, _ := s.TestStore(t, prstest.PR)
		// The new head is pushed to a copy of the repo; the checkout does
		// not have it, and fetching it first fails (the remote resolves to
		// an empty repo), so the refresh falls back to GitHub's diff.
		other := prstest.NewRepo(t)
		other.Git("fetch", "-q", f.Repo.Dir, "HEAD")
		other.Git("reset", "-q", "--hard", "FETCH_HEAD")
		head := other.Commit(map[string]string{"b.go": "x\n"})
		other.Git("update-ref", "refs/pull/7/head", head)
		other.Git("update-ref", "refs/heads/main", f.Base)
		f.GitHub.Meta.HeadRefOid = head
		f.GitHub.Diff = other.Git("diff", f.Base, head) + "\n"
		empty := prstest.NewRepo(t)
		f.Repo.Git("remote", "add", "origin", "https://github.com/acme/widgets.git")
		f.Repo.Git("config", "url."+empty.Dir+".insteadOf", "https://github.com/acme/widgets.git")
		diff, ok, err := s.Refresh(ctx, prstest.PR, live(head, "main", f.Base))
		if !ok || err != nil || diff != prs.DiffChanged {
			t.Fatalf("%q ok %v err %v", diff, ok, err)
		}
		b, _ := store.Base()
		if b.Pr.RepoDir != f.Repo.Dir || b.Pr.MergeBaseOid != "" || b.Pr.HeadOid != head || hunkIDs(b) != "h1,h2" {
			t.Fatalf("base = %+v %s", b.Pr, hunkIDs(b))
		}
		if _, err := excerpt(t, s, "b.go"); err == nil || !strings.Contains(err.Error(), "does not have head "+head) {
			t.Fatalf("excerpt while the checkout lacks the head: %v", err)
		}

		// The fetch works now, but the same head is not tried again through
		// the checkout until five minutes after the failed try.
		f.Repo.Git("config", "--remove-section", "url."+empty.Dir)
		f.Repo.Git("config", "url."+other.Dir+".insteadOf", "https://github.com/acme/widgets.git")
		if _, ok, err := s.Refresh(ctx, prstest.PR, live(head, "main", f.Base)); ok || err != nil {
			t.Fatalf("within five minutes: ok %v err %v", ok, err)
		}
		now = now.Add(4*time.Minute + 59*time.Second)
		if _, ok, err := s.Refresh(ctx, prstest.PR, live(head, "main", f.Base)); ok || err != nil {
			t.Fatalf("within five minutes: ok %v err %v", ok, err)
		}
		if b, _ := store.Base(); b.Pr.MergeBaseOid != "" {
			t.Fatalf("checkout tried too early: %+v", b.Pr)
		}

		// Five minutes on, the refresh uses the checkout again and excerpts
		// read from it.
		now = now.Add(time.Second)
		diff, ok, err = s.Refresh(ctx, prstest.PR, live(head, "main", f.Base))
		if !ok || err != nil || diff != prs.DiffUnchanged {
			t.Fatalf("retry: %q ok %v err %v", diff, ok, err)
		}
		if b, _ := store.Base(); b.Pr.MergeBaseOid != f.Base || b.Pr.RepoDir != f.Repo.Dir {
			t.Fatalf("base after retry = %+v", b.Pr)
		}
		if line, err := excerpt(t, s, "b.go"); err != nil || line != "x" {
			t.Fatalf("excerpt after retry: %q %v", line, err)
		}
		if _, ok, err := s.Refresh(ctx, prstest.PR, live(head, "main", f.Base)); ok || err != nil {
			t.Fatalf("nothing to do: ok %v err %v", ok, err)
		}
	})

	t.Run("new base branch", func(t *testing.T) {
		f := prstest.NewFixture(t)
		first := f.Head
		setB(f, "x\n")
		s := prs.New(t.TempDir(), f.GitHub.Reader())
		if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
			t.Fatal(err)
		}
		store, _ := s.TestStore(t, prstest.PR)
		writeNotes(t, store, "h2")
		// Retargeted onto a branch that holds the PR's first commit: the
		// head stays, the diff shrinks to b.go.
		f.Repo.Git("branch", "release", first)
		f.GitHub.Meta.BaseRefName, f.GitHub.Meta.BaseRefOid = "release", first
		f.GitHub.Diff = f.Repo.Git("diff", first, f.GitHub.Meta.HeadRefOid) + "\n"
		head := f.GitHub.Meta.HeadRefOid
		if _, ok, err := s.Refresh(ctx, prstest.PR, live(head, "main", f.Base)); ok || err != nil {
			t.Fatalf("same head and base: ok %v err %v", ok, err)
		}
		diff, ok, err := s.Refresh(ctx, prstest.PR, live(head, "release", first))
		if !ok || err != nil || diff != prs.DiffChanged {
			t.Fatalf("%q ok %v err %v", diff, ok, err)
		}
		b, _ := store.Base()
		if b.Pr.BaseRefName != "release" || b.Pr.HeadOid != head || b.Pr.MergeBaseOid != first || hunkIDs(b) != "h2" {
			t.Fatalf("base = %+v %s", b.Pr, hunkIDs(b))
		}
		if d, _ := store.Doc(); !d.Tabs[0].Stale {
			t.Fatal("a changed diff marks the tab stale")
		}
	})

	t.Run("no checkout", func(t *testing.T) {
		f := prstest.NewFixture(t)
		s := prs.New(t.TempDir(), f.GitHub.Reader())
		if err := s.EnsureBase(ctx, prstest.PR); err != nil {
			t.Fatal(err)
		}
		setB(f, "x\n")
		if diff, ok, err := s.Refresh(ctx, prstest.PR, live(f.GitHub.Meta.HeadRefOid, "main", f.Base)); !ok || err != nil || diff != prs.DiffChanged {
			t.Fatalf("%q ok %v err %v", diff, ok, err)
		}
		f.GitHub.DiffErr = errors.New("diff too large")
		f.SetHead(f.Repo.Commit(map[string]string{"a.go": prstest.Lines("x")}))
		if _, ok, err := s.Refresh(ctx, prstest.PR, live(f.GitHub.Meta.HeadRefOid, "main", f.Base)); ok || err == nil {
			t.Fatalf("want error, ok %v err %v", ok, err)
		}
	})
}

// Merging part of a PR into its base branch moves neither the head nor the
// base branch name, only the base commit; the diff shrinks and the refresh
// must rebuild.
func TestRefreshBaseCommitMoved(t *testing.T) {
	ctx := context.Background()
	f := prstest.NewFixture(t)
	first := f.Head
	setB(f, "x\n")
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	store, _ := s.TestStore(t, prstest.PR)
	writeNotes(t, store, "h1")
	head := f.GitHub.Meta.HeadRefOid
	f.GitHub.Meta.BaseRefOid = first
	f.GitHub.Diff = f.Repo.Git("diff", first, head) + "\n"
	diff, ok, err := s.Refresh(ctx, prstest.PR, live(head, "main", first))
	if !ok || err != nil || diff != prs.DiffChanged {
		t.Fatalf("%q ok %v err %v", diff, ok, err)
	}
	b, _ := store.Base()
	if b.Pr.BaseRefOid != first || b.Pr.MergeBaseOid != first || hunkIDs(b) != "h2" {
		t.Fatalf("base = %+v %s", b.Pr, hunkIDs(b))
	}
	if d, _ := store.Doc(); !d.Tabs[0].Stale {
		t.Fatal("a changed diff marks the tab stale")
	}
	if _, ok, err := s.Refresh(ctx, prstest.PR, live(head, "main", first)); ok || err != nil {
		t.Fatalf("nothing moved: ok %v err %v", ok, err)
	}
}

// A base commit that moves while the PR is read makes the build start over.
func TestPrepareBaseMovesWhileReading(t *testing.T) {
	f := prstest.NewFixture(t)
	gh := f.GitHub.Reader()
	diff, moved := gh.Diff, false
	gh.Diff = func(ctx context.Context, pr paths.PR) (string, error) {
		if !moved {
			moved = true
			f.GitHub.Meta.BaseRefOid = f.Head
			f.GitHub.Diff = "\n"
		}
		return diff(ctx, pr)
	}
	s := prs.New(t.TempDir(), gh)
	base, _, err := s.Prepare(context.Background(), prstest.PR, f.Repo.Dir)
	if err != nil {
		t.Fatal(err)
	}
	if base.Pr.BaseRefOid != f.Head || base.Pr.MergeBaseOid != f.Head || len(base.Hunks) != 0 {
		t.Fatalf("base = %+v, %d hunks", base.Pr, len(base.Hunks))
	}
}

// Without GitHub's diff the comparison falls back to content, which must
// tell two versions of a binary file apart.
func TestPrepareComparesBinaryWithoutHash(t *testing.T) {
	f := prstest.NewFixture(t)
	f.SetHead(f.Repo.Commit(map[string]string{"logo.png": "\x00png one"}))
	f.GitHub.DiffErr = errors.New("diff too large")
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	ctx := context.Background()
	if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	f.SetHead(f.Repo.Commit(map[string]string{"logo.png": "\x00png two"}))
	if _, diff, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil || diff != prs.DiffChanged {
		t.Fatalf("binary change: %q %v", diff, err)
	}
	f.Repo.Git("commit", "-q", "--allow-empty", "-m", "same diff")
	f.SetHead(f.Repo.Git("rev-parse", "HEAD"))
	if _, diff, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil || diff != prs.DiffUnchanged {
		t.Fatalf("same binary: %q %v", diff, err)
	}
}

// A path whose type changed is one file: the page opens with no issues.
func TestPrepareTypeChange(t *testing.T) {
	f := prstest.NewFixture(t)
	f.Repo.Git("rm", "-q", "a.go")
	if err := os.Symlink("target", filepath.Join(f.Repo.Dir, "a.go")); err != nil {
		t.Fatal(err)
	}
	f.Repo.Git("add", "-A")
	f.Repo.Git("commit", "-q", "-m", "link")
	f.SetHead(f.Repo.Git("rev-parse", "HEAD"))
	for _, fromGitHub := range []bool{false, true} {
		s := prs.New(t.TempDir(), f.GitHub.Reader())
		var err error
		if fromGitHub {
			err = s.EnsureBase(context.Background(), prstest.PR)
		} else {
			_, _, err = s.Prepare(context.Background(), prstest.PR, f.Repo.Dir)
		}
		if err != nil {
			t.Fatal(err)
		}
		store, _ := s.TestStore(t, prstest.PR)
		snap, err := store.Snapshot()
		if err != nil {
			t.Fatal(err)
		}
		if len(snap.Files) != 1 || snap.Files[0].Status != "typechanged" || len(snap.Files[0].Hunks) != 2 || len(snap.Issues) != 0 {
			t.Fatalf("github %v: files %+v, issues %+v", fromGitHub, snap.Files, snap.Issues)
		}
	}
}

// The PR's key is lower case; what the page shows is GitHub's spelling.
func TestRepositorySpelling(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.Meta.Owner, f.GitHub.Meta.Repo = "Acme", "Widgets"
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	pr := paths.NewPR("ACME", "widgets", 7)
	if pr != prstest.PR {
		t.Fatalf("key = %+v", pr)
	}
	base, _, err := s.Prepare(context.Background(), pr, f.Repo.Dir)
	if err != nil {
		t.Fatal(err)
	}
	if base.Pr.Owner != "Acme" || base.Pr.Repo != "Widgets" {
		t.Fatalf("pr = %+v", base.Pr)
	}
	if _, err := os.Stat(filepath.Join(root, "acme", "widgets", "7", "base.json")); err != nil {
		t.Fatal(err)
	}
}

// A repository renamed or transferred: GitHub names it otherwise than the
// PR was asked for. The base is stored and keyed under the name asked for,
// and carries GitHub's name for display only.
func TestRenamedRepository(t *testing.T) {
	f := prstest.NewFixture(t)
	f.GitHub.Meta.Owner, f.GitHub.Meta.Repo = "NewCo", "gadgets"
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	if err := s.EnsureBase(context.Background(), prstest.PR); err != nil {
		t.Fatal(err)
	}
	snap, err := s.Snapshot(prstest.PR)
	if err != nil {
		t.Fatal(err)
	}
	if snap.Pr.Key != prstest.PR || snap.Pr.Owner != "NewCo" || snap.Pr.Repo != "gadgets" {
		t.Fatalf("pr = %+v", snap.Pr)
	}
	list, err := s.List()
	if err != nil || len(list) != 1 || list[0].Pr.Key != prstest.PR {
		t.Fatalf("list = %+v, %v", list, err)
	}
	owners, _ := os.ReadDir(root)
	if len(owners) != 1 || owners[0].Name() != "acme" {
		t.Fatalf("cache root holds %v", owners)
	}
}

// A base built with no previous base gets a new generation; every later
// build of it keeps it, whatever the diff; once its files are deleted, the
// next build is a new generation, as its hunk ids start again.
func TestGeneration(t *testing.T) {
	f := prstest.NewFixture(t)
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	ctx := context.Background()
	first, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir)
	if err != nil {
		t.Fatal(err)
	}
	if first.Pr.Generation == "" {
		t.Fatal("no generation")
	}
	f.SetHead(f.Repo.Commit(map[string]string{"a.go": prstest.Lines("1", "2", "three", "4", "5", "6", "7", "8", "9", "ten")}))
	changed, diff, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir)
	if err != nil || diff != prs.DiffChanged {
		t.Fatalf("diff = %q, %v", diff, err)
	}
	if changed.Pr.Generation != first.Pr.Generation {
		t.Fatalf("generation %q after a changed diff, want %q", changed.Pr.Generation, first.Pr.Generation)
	}
	if err := os.RemoveAll(paths.PRDir(root, prstest.PR)); err != nil {
		t.Fatal(err)
	}
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	again, err := s.Snapshot(prstest.PR)
	if err != nil {
		t.Fatal(err)
	}
	if again.Pr.Generation == "" || again.Pr.Generation == first.Pr.Generation || again.Hunks[0].ID != "h1" {
		t.Fatalf("generation %q (hunk %s) after a rebuild from nothing, first was %q", again.Pr.Generation, again.Hunks[0].ID, first.Pr.Generation)
	}
}

// Opening the page while a checkout prepare runs must not replace the
// checkout base with one from GitHub, and two pages fetch once.
func TestEnsureBaseWaitsForPrepare(t *testing.T) {
	f := prstest.NewFixture(t)
	gh := f.GitHub.Reader()
	started, release := make(chan struct{}), make(chan struct{})
	var mu sync.Mutex
	fetches := 0
	diff := gh.Diff
	gh.Diff = func(ctx context.Context, pr paths.PR) (string, error) {
		mu.Lock()
		fetches++
		first := fetches == 1
		mu.Unlock()
		if first {
			close(started)
			<-release
		}
		return diff(ctx, pr)
	}
	s := prs.New(t.TempDir(), gh)
	ctx := context.Background()
	var wg sync.WaitGroup
	errs := make(chan error, 3)
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir)
		errs <- err
	}()
	<-started
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs <- s.EnsureBase(ctx, prstest.PR)
		}()
	}
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	store, _ := s.TestStore(t, prstest.PR)
	if b, _ := store.Base(); b.Pr.MergeBaseOid != f.Base || b.Pr.RepoDir != f.Repo.Dir {
		t.Fatalf("checkout base replaced: %+v", b.Pr)
	}
	if fetches != 1 {
		t.Fatalf("diff fetched %d times, want 1", fetches)
	}
}

// A PR whose files are deleted while another user holds its store has no
// base anywhere: a write is refused without recreating the folder, and the
// next EnsureBase builds it again as for a PR never opened.
func TestDeletedFilesDropTheBase(t *testing.T) {
	f := prstest.NewFixture(t)
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	pr := prstest.PR
	if err := s.EnsureBase(context.Background(), pr); err != nil {
		t.Fatal(err)
	}
	defer s.Hold(pr)()
	dir := paths.PRDir(root, pr)
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	if s.Has(pr) {
		t.Fatal("Has after the files were deleted")
	}
	p := prose.New()
	p.(*prose.Block).Markdown = "hi"
	_, err := s.Write(pr, func(st *doc.Store) error {
		return st.PutTab(doc.Tab{ID: "notes", Title: "Notes", Blocks: []catalog.Block{p}}, -1)
	})
	if !errors.Is(err, doc.ErrNoBase) {
		t.Fatalf("write = %v, want doc.ErrNoBase", err)
	}
	if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the write recreated %s: %v", dir, err)
	}
	if _, err := s.Snapshot(pr); !errors.Is(err, doc.ErrNoBase) {
		t.Fatalf("snapshot = %v, want doc.ErrNoBase", err)
	}
	if err := s.EnsureBase(context.Background(), pr); err != nil {
		t.Fatal(err)
	}
	if !s.Has(pr) {
		t.Fatal("EnsureBase did not store the base again")
	}
	if list, err := s.List(); err != nil || len(list) != 1 {
		t.Fatalf("list = %+v %v", list, err)
	}
}

// A prepare that stores the same base again tells no page: they have it.
// One whose head moved with the diff left alone is still announced.
func TestSamePrepareIsNotAnnounced(t *testing.T) {
	f := prstest.NewFixture(t)
	s := prs.New(t.TempDir(), f.GitHub.Reader())
	var announced []prs.Diff
	s.Announce = func(_ paths.PR, _ doc.Snapshot, diff prs.Diff, _ error) { announced = append(announced, diff) }
	ctx := context.Background()
	for range 2 {
		if _, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil {
			t.Fatal(err)
		}
	}
	if len(announced) != 1 || announced[0] != prs.DiffNew {
		t.Fatalf("announced %v, want [new]", announced)
	}
	f.Repo.Git("commit", "-q", "--allow-empty", "-m", "same diff")
	f.GitHub.Meta.HeadRefOid = f.Repo.Git("rev-parse", "HEAD")
	if _, diff, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir); err != nil || diff != prs.DiffUnchanged {
		t.Fatalf("prepare after the head moved: %q %v", diff, err)
	}
	if len(announced) != 2 || announced[1] != prs.DiffUnchanged {
		t.Fatalf("announced %v, want [new unchanged]", announced)
	}
}

// With only base.json deleted, the next base is a new generation whose hunk
// ids start again and name other code than the tabs written before meant:
// those tabs are dropped, not kept or marked stale, so a page held open
// meanwhile reads the new generation with the default tabs only.
func TestDeletedBaseDropsWrittenTabs(t *testing.T) {
	f := prstest.NewFixture(t)
	root := t.TempDir()
	s := prs.New(root, f.GitHub.Reader())
	ctx := context.Background()
	first, _, err := s.Prepare(ctx, prstest.PR, f.Repo.Dir)
	if err != nil {
		t.Fatal(err)
	}
	store, _ := s.TestStore(t, prstest.PR)
	writeNotes(t, store, "h1")
	dir := paths.PRDir(root, prstest.PR)
	if err := os.Remove(filepath.Join(dir, "base.json")); err != nil {
		t.Fatal(err)
	}
	if err := s.EnsureBase(ctx, prstest.PR); err != nil {
		t.Fatal(err)
	}
	snap, err := s.Snapshot(prstest.PR)
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, tab := range snap.Tabs {
		ids = append(ids, tab.ID)
	}
	if snap.Pr.Generation == first.Pr.Generation || strings.Join(ids, ",") != "description,review" || snap.Stale || len(snap.Issues) != 0 {
		t.Fatalf("generation %q (first %q), tabs %v, stale %v, issues %v", snap.Pr.Generation, first.Pr.Generation, ids, snap.Stale, snap.Issues)
	}
	if _, err := os.Stat(filepath.Join(dir, "doc.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("doc.json kept: %v", err)
	}
}

// A checkout fetch that hangs until its time is up leaves the refresh time
// to store GitHub's diff, and a failed checkout try is not repeated for the
// same head and base until checkoutRetry passed, even when GitHub's diff
// failed too and nothing was stored.
func TestRefreshSlowCheckoutFetch(t *testing.T) {
	f := prstest.NewFixture(t)
	gh := f.GitHub.Reader()
	metadata, diff := gh.Metadata, gh.Diff
	gh.Metadata = func(ctx context.Context, pr paths.PR) (github.Metadata, error) {
		if err := ctx.Err(); err != nil {
			return github.Metadata{}, err
		}
		return metadata(ctx, pr)
	}
	gh.Diff = func(ctx context.Context, pr paths.PR) (string, error) {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		return diff(ctx, pr)
	}
	s := prs.New(t.TempDir(), gh)
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	s.Now = func() time.Time { return now }
	if _, _, err := s.Prepare(context.Background(), prstest.PR, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	store, _ := s.TestStore(t, prstest.PR)

	// origin's upload-pack notes each start, then waits until git, killed
	// when its context ends, is gone.
	scratch := t.TempDir()
	started := filepath.Join(scratch, "started")
	script := filepath.Join(scratch, "upload-pack")
	body := "#!/bin/sh\necho >> '" + started + "'\ni=0\nwhile kill -0 $PPID 2>/dev/null && [ $i -lt 600 ]; do sleep 0.05; i=$((i+1)); done\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	remote := filepath.Join(t.TempDir(), "acme", "widgets")
	if err := os.MkdirAll(remote, 0o755); err != nil {
		t.Fatal(err)
	}
	prstest.OpenRepo(t, remote).Git("init", "-q")
	f.Repo.Git("remote", "add", "origin", remote)
	f.Repo.Git("config", "remote.origin.uploadpack", "exec "+script)
	f.Repo.Git("config", "url."+prstest.NewRepo(t).Dir+".insteadOf", "https://github.com/acme/widgets.git")
	fetches := func() int {
		raw, _ := os.ReadFile(started)
		return strings.Count(string(raw), "\n")
	}
	refresh := func(head string) (bool, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_, ok, err := s.Refresh(ctx, prstest.PR, live(head, "main", f.Base))
		return ok, err
	}

	// The checkout's fetch runs out of its time; GitHub's diff is stored
	// with the rest.
	head := strings.Repeat("e", 40)
	f.GitHub.Meta.HeadRefOid = head
	if ok, err := refresh(head); !ok || err != nil {
		t.Fatalf("ok %v err %v", ok, err)
	}
	if b, _ := store.Base(); b.Pr.HeadOid != head || b.Pr.MergeBaseOid != "" || b.Pr.RepoDir != f.Repo.Dir {
		t.Fatalf("base = %+v", b.Pr)
	}
	if n := fetches(); n != 1 {
		t.Fatalf("%d checkout fetches, want 1", n)
	}

	// The head moves and GitHub's diff fails too: nothing is stored, and
	// the next refresh reads GitHub's diff without trying the checkout.
	head = strings.Repeat("d", 40)
	f.GitHub.Meta.HeadRefOid = head
	f.GitHub.DiffErr = errors.New("diff too large")
	if ok, err := refresh(head); ok || err == nil {
		t.Fatalf("want error, ok %v err %v", ok, err)
	}
	if n := fetches(); n != 2 {
		t.Fatalf("%d checkout fetches, want 2", n)
	}
	f.GitHub.DiffErr = nil
	if ok, err := refresh(head); !ok || err != nil {
		t.Fatalf("ok %v err %v", ok, err)
	}
	if b, _ := store.Base(); b.Pr.HeadOid != head {
		t.Fatalf("base = %+v", b.Pr)
	}
	if n := fetches(); n != 2 {
		t.Fatalf("checkout tried again at once: %d fetches, want 2", n)
	}

	// Five minutes after the failed try, the checkout is tried again.
	now = now.Add(5 * time.Minute)
	if ok, err := refresh(head); ok || err != nil {
		t.Fatalf("ok %v err %v", ok, err)
	}
	if n := fetches(); n != 3 {
		t.Fatalf("%d checkout fetches, want 3", n)
	}
}
