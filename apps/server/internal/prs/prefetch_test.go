package prs_test

import (
	"context"
	"sync"
	"sync/atomic"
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

// counted is f's GitHub counting its calls, metadata and diff.
type counted struct {
	meta, diff atomic.Int32
}

func (c *counted) reader(f *prstest.Fixture) prs.GitHub {
	gh := f.GitHub.Reader()
	meta, diff := gh.Metadata, gh.Diff
	gh.Metadata = func(ctx context.Context, pr paths.PR) (github.Metadata, error) {
		c.meta.Add(1)
		return meta(ctx, pr)
	}
	gh.Diff = func(ctx context.Context, pr paths.PR) (string, error) {
		c.diff.Add(1)
		return diff(ctx, pr)
	}
	return gh
}

// took returns the calls since the last took.
func (c *counted) took() [2]int32 {
	return [2]int32{c.meta.Swap(0), c.diff.Swap(0)}
}

func TestPrefetchReadsGitHubOnlyForANewOrMovedPR(t *testing.T) {
	ctx := context.Background()
	f := prstest.NewFixture(t)
	var c counted
	s := prs.New(t.TempDir(), c.reader(f))
	pr := prstest.PR
	base := func() doc.Base {
		t.Helper()
		store, _ := s.TestStore(t, pr)
		b, err := store.Base()
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	if err := s.Prefetch(ctx, pr, f.Head, "main"); err != nil {
		t.Fatal(err)
	}
	if got := c.took(); got != [2]int32{2, 1} {
		t.Fatalf("a new PR took %v calls (metadata, diff)", got)
	}
	if b := base(); b.Pr.HeadOid != f.Head || b.Pr.RepoDir != "" || b.Pr.DiffHash == "" {
		t.Fatalf("base %+v", b.Pr)
	}
	if err := s.Prefetch(ctx, pr, f.Head, "main"); err != nil || c.took() != [2]int32{} {
		t.Fatalf("an unmoved PR: %v", err)
	}

	// A push: rebuilt from GitHub, keeping the checkout for Refresh to try.
	if _, _, err := s.Prepare(ctx, pr, f.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	c.took()
	pushed := f.Repo.Commit(map[string]string{"a.go": prstest.Lines("1", "two", "three", "4", "5", "6", "7", "8", "9", "10")})
	f.SetHead(pushed)
	if err := s.Prefetch(ctx, pr, pushed, "main"); err != nil {
		t.Fatal(err)
	}
	if got := c.took(); got != [2]int32{2, 1} {
		t.Fatalf("a moved PR took %v calls", got)
	}
	if b := base(); b.Pr.HeadOid != pushed || b.Pr.RepoDir != f.Repo.Dir || b.Pr.MergeBaseOid != "" {
		t.Fatalf("base after a push %+v", b.Pr)
	}

	// A PR with written tabs is left to its page: nothing goes stale here.
	p := prose.New()
	p.(*prose.Block).Markdown = "hi"
	if _, err := s.Write(pr, func(st *doc.Store) error {
		return st.PutTab(doc.Tab{ID: "notes", Title: "Notes", Blocks: []catalog.Block{p}}, -1)
	}); err != nil {
		t.Fatal(err)
	}
	f.SetHead(f.Head)
	if err := s.Prefetch(ctx, pr, f.Head, "main"); err != nil || c.took() != [2]int32{} {
		t.Fatalf("a PR with tabs: %v", err)
	}
	if written, stale, err := s.Written(pr); !written || stale || err != nil || base().Pr.HeadOid != pushed {
		t.Fatalf("written %v stale %v %v", written, stale, err)
	}
}

func TestPrefetchAndThePageBuildTheBaseOnce(t *testing.T) {
	f := prstest.NewFixture(t)
	var c counted
	gh := c.reader(f)
	started, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	meta := gh.Metadata
	gh.Metadata = func(ctx context.Context, pr paths.PR) (github.Metadata, error) {
		once.Do(func() { close(started); <-release })
		return meta(ctx, pr)
	}
	s := prs.New(t.TempDir(), gh)
	ctx := context.Background()
	errs := make(chan error, 2)
	go func() { errs <- s.Prefetch(ctx, prstest.PR, f.Head, "main") }()
	<-started
	go func() { errs <- s.EnsureBase(ctx, prstest.PR) }()
	time.Sleep(20 * time.Millisecond)
	close(release)
	for range 2 {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	if got := c.took(); got != [2]int32{2, 1} {
		t.Fatalf("took %v calls, want one build", got)
	}
}
