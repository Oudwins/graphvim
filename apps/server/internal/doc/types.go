// Package doc owns the review document: a Base (pr + files + hunks) and a
// Doc (tabs of blocks). It validates every block against the catalog,
// persists both files atomically under a caller-chosen directory, and
// builds the Snapshot the web renders.
package doc

import (
	"encoding/json"
	"fmt"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// Pr is the pull request a doc is written for: what the web sees plus
// RepoDir, the checkout, which stays server-side.
type Pr struct {
	SnapshotPr
	RepoDir string `json:"repoDir"`
}

// Base is what the caller writes once per PR fetch: the pr, its changed
// files and every hunk. HunkSeq is the highest hunk id number ever handed
// out for this PR, so a new hunk never reuses an id handed out before.
type Base struct {
	Pr      Pr         `json:"pr"`
	Files   []git.File `json:"files"`
	Hunks   []git.Hunk `json:"hunks"`
	HunkSeq int        `json:"hunkSeq"`
}

// Tab holds an ordered list of blocks under a title. Blocks are dispatched
// through the catalog on unmarshal. Stale is set when the PR's diff changed
// after the tab was written, and cleared when the tab is put again.
type Tab struct {
	ID     string          `json:"id"`
	Title  string          `json:"title"`
	Blocks []catalog.Block `json:"blocks"`
	Stale  bool            `json:"stale,omitempty"`
}

// Doc is the persisted document.
type Doc struct {
	Tabs []Tab `json:"tabs"`
}

// SnapshotPr is Pr without repoDir; what the web and the exported file see.
// Key is the PR's key, under which it is stored and served: everything that
// addresses the PR (routes, links, saved page state) is built from it.
// Owner and Repo are spelled as GitHub spells them now, for display only:
// for a renamed or transferred repository they are not the key's.
// Generation is drawn at random when the base is built with no previous
// base, and kept by every later build of it: hunk ids are unique only
// within one generation, so page state saved by hunk id is kept per
// generation. BodyHTML is the description as GitHub renders it.
// BaseRefOid is the base branch's commit when the base was built. MergeBaseOid is empty when the base was built
// from GitHub's diff rather than the checkout. DiffHash is GitHub's diff
// hash then (empty when GitHub refused the diff): the page compares it with
// the live one to tell whether its base is behind; it never decides
// whether the diff changed or tabs are stale. Stack is the PR's GitHub
// stack (null in none) and Status where the PR stands (open, merged or
// closed, its reviewers, checks and merge) as GitHub last said, stored with
// the rest of Info (see github.Info) so the page shows them as it opens.
type SnapshotPr struct {
	Key          paths.PR      `json:"key"`
	Generation   string        `json:"generation"`
	Owner        string        `json:"owner"`
	Repo         string        `json:"repo"`
	Number       int           `json:"number"`
	URL          string        `json:"url"`
	Title        string        `json:"title"`
	BodyHTML     string        `json:"bodyHTML"`
	Author       string        `json:"author"`
	BaseRefName  string        `json:"baseRefName"`
	HeadRefName  string        `json:"headRefName"`
	BaseRefOid   string        `json:"baseRefOid,omitempty"`
	HeadOid      string        `json:"headOid"`
	MergeBaseOid string        `json:"mergeBaseOid"`
	DiffHash     string        `json:"diffHash,omitempty"`
	Additions    int           `json:"additions"`
	Deletions    int           `json:"deletions"`
	Stack        *github.Stack `json:"stack,omitempty"`
	Status       github.Status `json:"status"`
}

// Snapshot is what the web renders and the exported HTML inlines. One flat
// value, no transformations beyond stripping repoDir and gathering captured
// excerpt lines into a sources table. Tabs are the default tabs plus the
// stored ones (see composeTabs). Stored blocks that no longer validate (e.g.
// the diff changed and a hunk they name is gone) stay in Tabs and are
// listed in Issues.
type Snapshot struct {
	Pr      SnapshotPr          `json:"pr"`
	Files   []git.File          `json:"files"`
	Hunks   []git.Hunk          `json:"hunks"`
	Tabs    []Tab               `json:"tabs"`
	Sources map[string][]string `json:"sources"`
	Issues  []SnapshotIssue     `json:"issues"`
	// Stale is true when any stored tab is stale.
	Stale bool `json:"stale"`
	// History is the stored tabs' versions, for undo and redo; the export
	// leaves it out.
	History History `json:"history,omitempty"`
	// View is the page's view state, read with the base it belongs to, so
	// the page paints with it; "view" events carry it from then on. Pages
	// keep it apart from the document, and the export leaves it out.
	View *View `json:"view,omitempty"`
}

// SnapshotIssue is one validation problem in the stored doc. Tab is the tab
// id; Block is the id of the innermost block the issue belongs to ("" for
// tab-level issues); Path is the full doc path, e.g.
// `tabs[1].blocks[0].blocks[2].items[0].note`.
type SnapshotIssue struct {
	Tab     string `json:"tab"`
	Block   string `json:"block"`
	Path    string `json:"path"`
	Message string `json:"message"`
}

// UnmarshalJSON dispatches each block through catalog. Decode issues come
// back as catalog.Issues with `blocks[i]...` paths.
func (t *Tab) UnmarshalJSON(data []byte) error {
	var raw struct {
		ID     string            `json:"id"`
		Title  string            `json:"title"`
		Blocks []json.RawMessage `json:"blocks"`
		Stale  bool              `json:"stale"`
	}
	if err := catalog.DecodeStrict(data, &raw); err != nil {
		return err
	}
	t.ID = raw.ID
	t.Title = raw.Title
	t.Stale = raw.Stale
	blocks, issues := catalog.UnmarshalBlocks(raw.Blocks)
	if len(issues) > 0 {
		for i := range issues {
			issues[i].Path = "blocks" + issues[i].Path
		}
		return issues
	}
	t.Blocks = blocks
	if t.Blocks == nil {
		t.Blocks = []catalog.Block{}
	}
	return nil
}

// SourceKey is the key used in Snapshot.Sources for a captured excerpt. It
// is `side:path:start-end`, chosen so the web can look up by (side, path,
// range) without any extra plumbing.
func SourceKey(side catalog.Side, path string, start, end int) string {
	return fmt.Sprintf("%s:%s:%d-%d", side, path, start, end)
}
