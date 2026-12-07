package doc_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/all"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog/diff"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog/graph"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog/prose"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
)

func intPtr(n int) *int { return &n }

// sourceFunc is a doc.Source that ignores the pr.
type sourceFunc func(side catalog.Side, path string) ([]string, error)

func (f sourceFunc) Source(_ doc.Pr, side catalog.Side, path string) ([]string, error) {
	return f(side, path)
}

// markStale sets the store's current base again, marking every tab stale.
func markStale(t *testing.T, s *doc.Store) {
	t.Helper()
	b, err := s.Base()
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetBase(b, true); err != nil {
		t.Fatal(err)
	}
}

func testBase() doc.Base {
	n1, n2, n3 := 10, 11, 12
	return doc.Base{
		Pr: doc.Pr{
			SnapshotPr: doc.SnapshotPr{Owner: "o", Repo: "r", Number: 1, HeadOid: "head", MergeBaseOid: "base"},
			RepoDir:    "/tmp/repo",
		},
		Files: []git.File{{Path: "a.go", OldPath: "a.go", Status: "modified", Hunks: []string{"h1"}}},
		Hunks: []git.Hunk{{
			ID: "h1", Path: "a.go", Header: "@@ -10,3 +10,3 @@",
			Lines: []git.Line{
				{T: " ", O: intPtr(10), N: &n1, Text: "x"},
				{T: "-", O: intPtr(11), Text: "y"},
				{T: "+", N: &n2, Text: "Y"},
				{T: " ", O: intPtr(12), N: &n3, Text: "z"},
			},
		}},
	}
}

func openStore(t *testing.T) *doc.Store {
	t.Helper()
	s, err := doc.Open(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetBase(testBase(), false); err != nil {
		t.Fatal(err)
	}
	return s
}

func tabIDs(tabs []doc.Tab) string {
	ids := []string{}
	for _, t := range tabs {
		id := t.ID
		if t.Stale {
			id += "*"
		}
		ids = append(ids, id)
	}
	return strings.Join(ids, ",")
}

func proseTab(id, markdown string) doc.Tab {
	p := prose.New()
	p.(*prose.Block).Markdown = markdown
	return doc.Tab{ID: id, Title: id, Blocks: []catalog.Block{p}}
}

func TestDefaultTabs(t *testing.T) {
	dir := t.TempDir()
	s, err := doc.Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetBase(testBase(), false); err != nil {
		t.Fatal(err)
	}

	// Never written: the two defaults, nothing stored.
	d, err := s.Doc()
	if err != nil || len(d.Tabs) != 0 {
		t.Fatalf("stored doc = %+v, %v; want no tabs", d.Tabs, err)
	}
	snap, err := s.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	if got := tabIDs(snap.Tabs); got != "description,review" || snap.Stale || len(snap.Issues) != 0 {
		t.Fatalf("tabs = %s, stale %v, issues %+v", got, snap.Stale, snap.Issues)
	}
	if snap.Tabs[0].Title != "Description" || snap.Tabs[0].Blocks[0].BlockID() != "default-description" || snap.Tabs[0].Blocks[0].BlockType() != "description" {
		t.Fatalf("description tab = %+v", snap.Tabs[0])
	}
	rv := snap.Tabs[1].Blocks[0].(*diff.Block)
	if snap.Tabs[1].Title != "Review" || rv.BlockID() != "default-review" || strings.Join(rv.Hunks, ",") != "h1" || len(rv.Folded) != 0 {
		t.Fatalf("review tab = %+v", snap.Tabs[1])
	}
	if _, err := os.Stat(filepath.Join(dir, "doc.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("snapshot must not write doc.json: %v", err)
	}

	// Written and current: Description default, then the stored tabs; a
	// stored review replaces the default one. Defaults are never stored.
	if err := s.PutTab(proseTab("review", "mine"), -1); err != nil {
		t.Fatal(err)
	}
	if err := s.PutTab(proseTab("notes", "n"), -1); err != nil {
		t.Fatal(err)
	}
	if d, _ := s.Doc(); tabIDs(d.Tabs) != "review,notes" {
		t.Fatalf("stored = %s", tabIDs(d.Tabs))
	}
	snap, _ = s.Snapshot()
	if got := tabIDs(snap.Tabs); got != "description,review,notes" || snap.Stale {
		t.Fatalf("tabs = %s, stale %v", got, snap.Stale)
	}
	if snap.Tabs[1].Blocks[0].BlockType() != "prose" {
		t.Fatalf("want the stored review, got %+v", snap.Tabs[1])
	}
	if err := s.PutTab(proseTab("description", "own"), 0); err != nil {
		t.Fatal(err)
	}
	if snap, _ = s.Snapshot(); tabIDs(snap.Tabs) != "description,review,notes" || snap.Tabs[0].Blocks[0].BlockType() != "prose" {
		t.Fatalf("stored description must replace the default, got %s", tabIDs(snap.Tabs))
	}

	// Stale: both defaults stand in for stale stored defaults; other tabs
	// stay, flagged.
	markStale(t, s)
	snap, _ = s.Snapshot()
	if got := tabIDs(snap.Tabs); got != "description,review,notes*" || !snap.Stale {
		t.Fatalf("tabs = %s, stale %v", got, snap.Stale)
	}
	if snap.Tabs[0].Blocks[0].BlockType() != "description" || snap.Tabs[1].Blocks[0].BlockType() != "diff" {
		t.Fatalf("want default tabs, got %+v", snap.Tabs[:2])
	}

	// Putting a tab clears its mark; the doc stays stale while any stored
	// tab is, including one a default stands in for.
	if err := s.PutTab(proseTab("notes", "again"), -1); err != nil {
		t.Fatal(err)
	}
	if snap, _ = s.Snapshot(); tabIDs(snap.Tabs) != "description,review,notes" || !snap.Stale {
		t.Fatalf("tabs = %s, stale %v", tabIDs(snap.Tabs), snap.Stale)
	}
	if d, _ := s.Doc(); tabIDs(d.Tabs) != "description*,review*,notes" {
		t.Fatalf("stored = %s", tabIDs(d.Tabs))
	}
	if err := s.RemoveTab("description"); err != nil {
		t.Fatal(err)
	}
	if err := s.PutTab(proseTab("review", "fresh"), -1); err != nil {
		t.Fatal(err)
	}
	if snap, _ = s.Snapshot(); tabIDs(snap.Tabs) != "description,review,notes" || snap.Stale {
		t.Fatalf("tabs = %s, stale %v", tabIDs(snap.Tabs), snap.Stale)
	}
}

func TestDefaultReviewWithoutHunks(t *testing.T) {
	s, err := doc.Open(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	base := testBase()
	base.Files, base.Hunks = nil, nil
	if err := s.SetBase(base, false); err != nil {
		t.Fatal(err)
	}
	snap, err := s.Snapshot()
	if err != nil || tabIDs(snap.Tabs) != "description,review" || len(snap.Tabs[1].Blocks) != 0 || len(snap.Issues) != 0 {
		t.Fatalf("snap = %+v, %v", snap, err)
	}
}

func TestMarkStaleWithoutDoc(t *testing.T) {
	dir := t.TempDir()
	s, err := doc.Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetBase(testBase(), true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "doc.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("marking stale must not create doc.json: %v", err)
	}
}

func TestPutAndRemoveTab(t *testing.T) {
	s := openStore(t)
	if err := s.PutTab(proseTab("notes", "hello"), -1); err != nil {
		t.Fatal(err)
	}
	d, _ := s.Doc()
	if len(d.Tabs) != 1 || d.Tabs[0].ID != "notes" {
		t.Fatalf("expected notes tab, got %+v", d.Tabs)
	}
	if err := s.RemoveTab("review"); err == nil {
		t.Fatal("a default tab is not stored, so removing it must fail")
	}
	if err := s.RemoveTab("notes"); err != nil {
		t.Fatal(err)
	}
	d, _ = s.Doc()
	if len(d.Tabs) != 0 {
		t.Fatalf("want empty, got %+v", d.Tabs)
	}
}

func TestPutBlockAssignsID(t *testing.T) {
	s := openStore(t)
	p := prose.New()
	p.(*prose.Block).Markdown = "a"
	if err := s.PutTab(doc.Tab{ID: "t", Title: "T", Blocks: []catalog.Block{}}, -1); err != nil {
		t.Fatal(err)
	}
	if err := s.PutBlock("t", p, -1); err != nil {
		t.Fatal(err)
	}
	if p.BlockID() == "" {
		t.Fatalf("expected generated id, got empty")
	}
}

func TestValidateReportsLocation(t *testing.T) {
	s := openStore(t)
	raw := []byte(`{"id":"b1","type":"prose","markdown":""}`)
	b, iss := catalog.UnmarshalBlock(raw)
	if len(iss) != 0 {
		t.Fatalf("unmarshal issues: %s", iss.Error())
	}
	cc := &catalog.CheckContext{}
	errs := catalog.Validate(b, cc)
	if len(errs) == 0 {
		t.Fatalf("expected validation to fail")
	}
	if !strings.Contains(errs.Error(), "markdown") {
		t.Fatalf("expected error to mention markdown, got %s", errs.Error())
	}
	_ = s
}

func TestRefErrorNamesLocation(t *testing.T) {
	base := testBase()
	s, err := doc.Open(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetBase(base, false); err != nil {
		t.Fatal(err)
	}
	raw := []byte(`{
      "id":"b1","type":"findings",
      "items":[{"title":"x","severity":"low","note":"note","refs":[{"hunk":"h4"}]}]
    }`)
	b, iss := catalog.UnmarshalBlock(raw)
	if len(iss) > 0 {
		t.Fatalf("unmarshal issues: %s", iss.Error())
	}
	cc := &catalog.CheckContext{Hunks: map[string]*git.Hunk{"h1": &base.Hunks[0]}}
	errs := catalog.Validate(b, cc)
	if len(errs) == 0 {
		t.Fatalf("expected validation error for unknown hunk")
	}
	msg := errs.Error()
	if !strings.Contains(msg, "unknown hunk h4") || !strings.Contains(msg, "items[0].refs[0]") {
		t.Fatalf("expected location + message, got %s", msg)
	}
}

func TestLineRangeNotInHunk(t *testing.T) {
	base := testBase()
	raw := []byte(`{
      "id":"b1","type":"findings",
      "items":[{"title":"x","severity":"low","note":"n","refs":[{"hunk":"h1","lines":[99,100]}]}]
    }`)
	b, iss := catalog.UnmarshalBlock(raw)
	if len(iss) > 0 {
		t.Fatalf("unmarshal issues: %s", iss.Error())
	}
	cc := &catalog.CheckContext{Hunks: map[string]*git.Hunk{"h1": &base.Hunks[0]}}
	errs := catalog.Validate(b, cc)
	if len(errs) == 0 {
		t.Fatalf("expected validation to fail")
	}
	if !strings.Contains(errs.Error(), "lines 99-100 are not in h1") {
		t.Fatalf("want precise location, got %s", errs.Error())
	}
}

func TestSnapshotCapturesExcerpt(t *testing.T) {
	s, err := doc.Open(t.TempDir(), sourceFunc(func(side catalog.Side, path string) ([]string, error) {
		return []string{"a", "b", "c", "d", "e"}, nil
	}))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetBase(testBase(), false); err != nil {
		t.Fatal(err)
	}
	raw := []byte(`{
      "id":"b1","type":"excerpt","code":[{"path":"foo.go","lines":[2,4],"side":"head"}]
    }`)
	b, iss := catalog.UnmarshalBlock(raw)
	if len(iss) > 0 {
		t.Fatalf("unmarshal issues: %s", iss.Error())
	}
	if err := s.PutTab(doc.Tab{ID: "x", Title: "X", Blocks: []catalog.Block{b}}, -1); err != nil {
		t.Fatal(err)
	}
	snap, err := s.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	key := doc.SourceKey(catalog.SideHead, "foo.go", 2, 4)
	lines, ok := snap.Sources[key]
	if !ok {
		t.Fatalf("expected sources[%q]; got %+v", key, snap.Sources)
	}
	if strings.Join(lines, "") != "bcd" {
		t.Fatalf("want b,c,d; got %+v", lines)
	}
	if snap.Pr.Author != "" || snap.Pr.Owner != "o" {
		t.Fatalf("snapshot pr lost fields: %+v", snap.Pr)
	}
	// repoDir is stripped: SnapshotPr has no RepoDir field, so a marshal
	// roundtrip must not expose it.
	data, _ := json.Marshal(snap.Pr)
	if strings.Contains(string(data), "repoDir") {
		t.Fatalf("snapshot pr should not expose repoDir, got %s", data)
	}
}

func TestDocPersists(t *testing.T) {
	dir := t.TempDir()
	s, err := doc.Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetBase(testBase(), false); err != nil {
		t.Fatal(err)
	}
	p := prose.New()
	p.(*prose.Block).Markdown = "stored"
	if err := s.PutTab(doc.Tab{ID: "t", Title: "T", Blocks: []catalog.Block{p}}, -1); err != nil {
		t.Fatal(err)
	}

	s2, err := doc.Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	d, err := s2.Doc()
	if err != nil {
		t.Fatal(err)
	}
	if len(d.Tabs) != 1 || len(d.Tabs[0].Blocks) != 1 {
		t.Fatalf("expected one tab with one block, got %+v", d.Tabs)
	}
	if d.Tabs[0].Blocks[0].(*prose.Block).Markdown != "stored" {
		t.Fatalf("round-trip lost markdown")
	}

	data, err := s2.Base()
	if err != nil {
		t.Fatal(err)
	}
	if data.Pr.Owner != "o" {
		t.Fatalf("base not reloaded: %+v", data.Pr)
	}
	_ = filepath.Join
}

func TestMoveBlock(t *testing.T) {
	s := openStore(t)
	p := prose.New()
	p.(*prose.Block).Markdown = "x"
	if err := s.PutTab(doc.Tab{ID: "a", Title: "A"}, -1); err != nil {
		t.Fatal(err)
	}
	if err := s.PutTab(doc.Tab{ID: "b", Title: "B"}, -1); err != nil {
		t.Fatal(err)
	}
	if err := s.PutBlock("a", p, -1); err != nil {
		t.Fatal(err)
	}
	if err := s.MoveBlock("a", p.BlockID(), "b", -1); err != nil {
		t.Fatal(err)
	}
	d, _ := s.Doc()
	if len(d.Tabs[0].Blocks) != 0 || len(d.Tabs[1].Blocks) != 1 {
		t.Fatalf("expected move; got %+v", d.Tabs)
	}
}

func TestSectionRejectsNesting(t *testing.T) {
	raw := []byte(`{
      "id":"s","type":"section","title":"Inner","blocks":[
        {"id":"s2","type":"section","title":"Nested","blocks":[]}
      ]
    }`)
	b, iss := catalog.UnmarshalBlock(raw)
	if len(iss) > 0 {
		t.Fatalf("unmarshal: %s", iss.Error())
	}
	errs := catalog.Validate(b, &catalog.CheckContext{})
	if len(errs) == 0 {
		t.Fatalf("expected nesting error")
	}
	if !strings.Contains(errs.Error(), "section cannot contain another section") {
		t.Fatalf("want nesting error, got %s", errs.Error())
	}
}

func mustBlock(t *testing.T, raw string) catalog.Block {
	t.Helper()
	b, iss := catalog.UnmarshalBlock(json.RawMessage(raw))
	if len(iss) > 0 {
		t.Fatalf("unmarshal: %s", iss.Error())
	}
	return b
}

func fiveLines(catalog.Side, string) ([]string, error) {
	return []string{"a", "b", "c", "d", "e"}, nil
}

// nestedStore has one stored tab t holding one section (generated id)
// containing a prose, an excerpt and a findings block referencing h1.
func nestedStore(t *testing.T) *doc.Store {
	t.Helper()
	s, err := doc.Open(t.TempDir(), sourceFunc(fiveLines))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetBase(testBase(), false); err != nil {
		t.Fatal(err)
	}
	sec := mustBlock(t, `{"type":"section","title":"S","blocks":[
      {"type":"prose","markdown":"p"},
      {"type":"excerpt","code":[{"path":"f.go","lines":[1,2]}]},
      {"type":"findings","items":[{"title":"x","severity":"low","note":"n","refs":[{"hunk":"h1"}]}]}
    ]}`)
	if err := s.PutTab(doc.Tab{ID: "t", Title: "T", Blocks: []catalog.Block{sec}}, -1); err != nil {
		t.Fatal(err)
	}
	return s
}

func blockIDs(blocks []catalog.Block) []string {
	out := []string{}
	for _, b := range blocks {
		out = append(out, b.BlockID())
		if c := catalog.Children(b); c != nil {
			out = append(out, blockIDs(*c)...)
		}
	}
	return out
}

func TestNestedIDsGenerated(t *testing.T) {
	s := nestedStore(t)
	d, _ := s.Doc()
	ids := blockIDs(d.Tabs[0].Blocks)
	seen := map[string]bool{}
	for _, id := range ids {
		if id == "" || seen[id] {
			t.Fatalf("want unique non-empty ids, got %v", ids)
		}
		seen[id] = true
	}
	if len(ids) != 4 {
		t.Fatalf("want 4 blocks (section, 3 children), got %v", ids)
	}
}

func TestNestedDuplicateIDRejected(t *testing.T) {
	s := openStore(t)
	if err := s.PutTab(proseTab("a", "x"), -1); err != nil { // its block is b1
		t.Fatal(err)
	}
	sec := mustBlock(t, `{"type":"section","title":"S","blocks":[{"id":"b1","type":"prose","markdown":"p"}]}`)
	err := s.PutTab(doc.Tab{ID: "t", Title: "T", Blocks: []catalog.Block{sec}}, -1)
	var issues catalog.Issues
	if !errors.As(err, &issues) {
		t.Fatalf("want catalog.Issues, got %v", err)
	}
	if !strings.Contains(issues.Error(), `tabs[3].blocks[0].blocks[0]: duplicate block id "b1" (also at tabs[2].blocks[0])`) {
		t.Fatalf("want nested duplicate error, got %s", issues.Error())
	}
}

func TestNestedSectionRejectedOnWrite(t *testing.T) {
	s := openStore(t)
	sec := mustBlock(t, `{"type":"section","title":"S","blocks":[{"type":"section","title":"N","blocks":[]}]}`)
	err := s.PutTab(doc.Tab{ID: "t", Title: "T", Blocks: []catalog.Block{sec}}, -1)
	if err == nil || !strings.Contains(err.Error(), "tabs[2].blocks[0].blocks[0]: a section cannot contain another section") {
		t.Fatalf("want nesting error, got %v", err)
	}
}

func TestNestedWriteIssuePath(t *testing.T) {
	s := nestedStore(t)
	d, _ := s.Doc()
	sec := d.Tabs[0].Blocks[0]
	inner := (*catalog.Children(sec))[2]
	bad := mustBlock(t, `{"id":"`+inner.BlockID()+`","type":"findings","items":[{"title":"x","severity":"low","note":""}]}`)
	err := s.PutBlock("t", bad, -1)
	var issues catalog.Issues
	if !errors.As(err, &issues) {
		t.Fatalf("want catalog.Issues, got %v", err)
	}
	if len(issues) != 1 || issues[0].Path != "tabs[2].blocks[0].blocks[2].items[0].note" || issues[0].Block != inner.BlockID() {
		t.Fatalf("want precise nested path, got %#v", issues)
	}
}

func TestNestedPutRemoveMove(t *testing.T) {
	s := nestedStore(t)
	if err := s.PutTab(doc.Tab{ID: "other", Title: "Other"}, 0); err != nil {
		t.Fatal(err)
	}
	d, _ := s.Doc()
	sec := d.Tabs[1].Blocks[0]
	proseID := (*catalog.Children(sec))[0].BlockID()
	excerptID := (*catalog.Children(sec))[1].BlockID()

	// PutBlock replaces the nested block in place.
	repl := prose.New()
	repl.SetBlockID(proseID)
	repl.(*prose.Block).Markdown = "replaced"
	if err := s.PutBlock("t", repl, -1); err != nil {
		t.Fatal(err)
	}
	d, _ = s.Doc()
	children := *catalog.Children(d.Tabs[1].Blocks[0])
	if len(d.Tabs[1].Blocks) != 1 || children[0].(*prose.Block).Markdown != "replaced" {
		t.Fatalf("want in-place nested replace, got %+v", d.Tabs[1].Blocks)
	}

	// MoveBlock pulls a nested block out to another tab's top level.
	if err := s.MoveBlock("t", excerptID, "other", 0); err != nil {
		t.Fatal(err)
	}
	d, _ = s.Doc()
	if d.Tabs[0].Blocks[0].BlockID() != excerptID || len(*catalog.Children(d.Tabs[1].Blocks[0])) != 2 {
		t.Fatalf("want excerpt moved to other[0], got %+v", d.Tabs)
	}

	// RemoveBlock finds nested blocks.
	if err := s.RemoveBlock("t", proseID); err != nil {
		t.Fatal(err)
	}
	d, _ = s.Doc()
	if got := blockIDs(d.Tabs[1].Blocks); len(got) != 2 {
		t.Fatalf("want section + 1 child, got %v", got)
	}
	if err := s.RemoveBlock("t", "nope"); err == nil {
		t.Fatalf("want unknown block error")
	}
}

func TestSnapshotNestedCapturesAndStaleIssues(t *testing.T) {
	s := nestedStore(t)
	snap, err := s.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Issues) != 0 {
		t.Fatalf("want no issues, got %+v", snap.Issues)
	}
	if got := snap.Sources[doc.SourceKey(catalog.SideHead, "f.go", 1, 2)]; strings.Join(got, "") != "ab" {
		t.Fatalf("want nested excerpt captured, got %+v", snap.Sources)
	}

	// The diff changed: h1 is gone. Snapshot still works and reports the
	// dangling nested finding; the default review follows the new base.
	base := testBase()
	base.Hunks[0].ID = "h2"
	base.Files[0].Hunks = []string{"h2"}
	if err := s.SetBase(base, false); err != nil {
		t.Fatal(err)
	}
	snap, err = s.Snapshot()
	if err != nil {
		t.Fatalf("snapshot must not fail on stale blocks: %v", err)
	}
	if tabIDs(snap.Tabs) != "description,review,t" {
		t.Fatalf("want tabs kept, got %s", tabIDs(snap.Tabs))
	}
	findingsID := (*catalog.Children(snap.Tabs[2].Blocks[0]))[2].BlockID()
	want := doc.SnapshotIssue{Tab: "t", Block: findingsID, Path: "tabs[2].blocks[0].blocks[2].items[0].refs[0]", Message: "unknown hunk h1"}
	if len(snap.Issues) != 1 || snap.Issues[0] != want {
		t.Fatalf("want %+v, got %+v", want, snap.Issues)
	}

	// t is not stale, yet its issue does not reject writes of other
	// blocks, in t or elsewhere...
	p := prose.New()
	p.(*prose.Block).Markdown = "x"
	if err := s.PutBlock("t", p, -1); err != nil {
		t.Fatalf("want write accepted, got %v", err)
	}
	if err := s.PutTab(proseTab("other", "y"), -1); err != nil {
		t.Fatalf("want tab put accepted, got %v", err)
	}
	if err := s.RemoveTab("other"); err != nil {
		t.Fatal(err)
	}

	// ...and the same holds once t is stale.
	markStale(t, s)
	if err := s.PutBlock("t", p, -1); err != nil {
		t.Fatalf("want write accepted, got %v", err)
	}
	if snap, _ = s.Snapshot(); len(snap.Issues) != 1 || !snap.Stale {
		t.Fatalf("stale issues must still be listed: %+v", snap.Issues)
	}
	// ...but the written block's own issues do, nested ones included.
	bad := mustBlock(t, `{"type":"section","title":"B","blocks":[{"type":"findings","items":[{"title":"x","severity":"low","note":"n","refs":[{"hunk":"h1"}]}]}]}`)
	if err := s.PutBlock("t", bad, -1); err == nil || !strings.Contains(err.Error(), "unknown hunk h1") {
		t.Fatalf("want written block rejected, got %v", err)
	}
	// Moving the stale finding's section within its stale tab creates no
	// problem; moving it to another tab files its issue there, a new one.
	secID := snap.Tabs[2].Blocks[0].BlockID()
	if err := s.MoveBlock("t", secID, "t", 0); err != nil {
		t.Fatalf("want move within the tab accepted, got %v", err)
	}
	if err := s.PutTab(proseTab("dest", "y"), -1); err != nil {
		t.Fatal(err)
	}
	if err := s.MoveBlock("t", secID, "dest", -1); err == nil || !strings.Contains(err.Error(), "unknown hunk h1") {
		t.Fatalf("want move to another tab rejected, got %v", err)
	}
	// block put keeps the tab's mark; tab put clears it, so all of the
	// tab's issues count again.
	if d, _ := s.Doc(); !d.Tabs[0].Stale {
		t.Fatal("block put must keep the stale mark")
	}
	d, _ := s.Doc()
	if err := s.PutTab(d.Tabs[0], -1); err == nil || !strings.Contains(err.Error(), "unknown hunk h1") {
		t.Fatalf("want tab put rejected, got %v", err)
	}
}

func TestNoNullInJSON(t *testing.T) {
	s, err := doc.Open(t.TempDir(), sourceFunc(fiveLines))
	if err != nil {
		t.Fatal(err)
	}
	base := testBase()
	base.Files = append(base.Files, git.File{Path: "bin", Status: "added", Binary: true}) // Hunks nil
	if err := s.SetBase(base, false); err != nil {
		t.Fatal(err)
	}
	// Authored JSON with every optional slice left out.
	authored := mustBlock(t, `{"type":"section","title":"S","blocks":[
      {"type":"graph","nodes":[{"id":"a","label":"A","changed":"added","description":"d"}]},
      {"type":"interfaces","nodes":[{"id":"n","label":"N","changed":"added","description":"d","tier":"cross-feature"}],
       "types":[{"id":"t","name":"T","source":{"path":"f.go","line":1},"type":"x","previous":{"type":"y"}}]},
      {"type":"findings","items":[{"title":"x","severity":"low","note":"n"}]},
      {"type":"entities","entities":[{"name":"E","changed":"added","description":"d"}]}
    ]}`)
	// Built in Go with nil slices, bypassing UnmarshalBlock.
	built := &graph.Block{
		BlockMeta: catalog.BlockMeta{Type: "graph"},
		Nodes:     []graph.Node{{ID: "z", Label: "Z", Changed: "added", Description: "d"}},
	}
	if err := s.PutTab(doc.Tab{ID: "t", Title: "T", Blocks: []catalog.Block{authored, built}}, -1); err != nil {
		t.Fatal(err)
	}
	if err := s.PutTab(doc.Tab{ID: "empty", Title: "Empty"}, -1); err != nil {
		t.Fatal(err)
	}
	snap, err := s.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	out, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), "null") {
		t.Fatalf("snapshot JSON contains null: %s", out)
	}
	for _, want := range []string{`"edges":[]`, `"refs":[]`, `"fields":[]`, `"pseudocode":[]`, `"types":[]`, `"blocks":[]`, `"issues":[]`, `"hunks":[]`} {
		if !strings.Contains(string(out), want) {
			t.Fatalf("want %s in %s", want, out)
		}
	}
	d, err := s.Doc()
	if err != nil {
		t.Fatal(err)
	}
	if out, _ := json.Marshal(d); strings.Contains(string(out), "null") {
		t.Fatalf("doc JSON contains null: %s", out)
	}
}

// SetBase with markStale is one step: no snapshot shows the new base with a
// tab not yet marked, and a tab written as soon as the new base is visible
// is never marked.
func TestSetBaseMarksStaleAtomically(t *testing.T) {
	for range 20 {
		s := openStore(t)
		if err := s.PutTab(proseTab("old", "o"), -1); err != nil {
			t.Fatal(err)
		}
		next := testBase()
		next.Pr.HeadOid = "next"
		next.Hunks[0].ID, next.Files[0].Hunks = "h2", []string{"h2"}

		done := make(chan struct{})
		failure := make(chan string, 2)
		var watcher, writer sync.WaitGroup
		watcher.Add(1)
		go func() {
			defer watcher.Done()
			for {
				select {
				case <-done:
					return
				default:
				}
				snap, err := s.Snapshot()
				if err != nil || snap.Pr.HeadOid != "next" {
					continue
				}
				for _, tab := range snap.Tabs {
					if tab.ID == "old" && !tab.Stale {
						failure <- "a snapshot paired the new base with an unmarked tab"
						return
					}
				}
			}
		}()
		writer.Add(1)
		go func() {
			defer writer.Done()
			// h2 exists only in the new base, so this write succeeds only
			// once the new base is in place.
			b := diff.New().(*diff.Block)
			b.Hunks = []string{"h2"}
			for s.PutTab(doc.Tab{ID: "new", Title: "New", Blocks: []catalog.Block{b}}, -1) != nil {
			}
		}()
		if err := s.SetBase(next, true); err != nil {
			t.Fatal(err)
		}
		writer.Wait()
		close(done)
		watcher.Wait()
		select {
		case msg := <-failure:
			t.Fatal(msg)
		default:
		}
		if d, _ := s.Doc(); tabIDs(d.Tabs) != "old*,new" {
			t.Fatalf("stored = %s", tabIDs(d.Tabs))
		}
	}
}

// A write is rejected only for the issues it creates.
func TestWriteRejectsOnlyNewIssues(t *testing.T) {
	s := openStore(t)
	broken := mustBlock(t, `{"id":"broken","type":"findings","items":[{"title":"x","severity":"low","note":"n","refs":[{"hunk":"h1"}]}]}`)
	if err := s.PutTab(doc.Tab{ID: "a", Title: "A", Blocks: []catalog.Block{broken}}, -1); err != nil {
		t.Fatal(err)
	}
	// h1 goes away without the tab being marked stale: block "broken" no
	// longer validates.
	next := testBase()
	next.Hunks[0].ID, next.Files[0].Hunks = "h2", []string{"h2"}
	if err := s.SetBase(next, false); err != nil {
		t.Fatal(err)
	}
	if err := s.PutTab(proseTab("b", "fine"), -1); err != nil {
		t.Fatalf("tab put elsewhere: %v", err)
	}
	fine := mustBlock(t, `{"id":"fine","type":"prose","markdown":"p"}`)
	if err := s.PutBlock("a", fine, -1); err != nil {
		t.Fatalf("block put next to the broken block: %v", err)
	}
	if err := s.MoveBlock("a", "fine", "b", -1); err != nil {
		t.Fatalf("moving a valid block: %v", err)
	}
	if err := s.MoveBlock("a", "broken", "b", -1); err == nil || !strings.Contains(err.Error(), "unknown hunk h1") {
		t.Fatalf("moving the broken block: %v", err)
	}
	if err := s.PutBlock("b", broken, -1); err == nil || !strings.Contains(err.Error(), "unknown hunk h1") {
		t.Fatalf("putting the broken block: %v", err)
	}
	// Putting the tab that holds it unchanged creates nothing new; changing
	// the broken block's problem does.
	d, _ := s.Doc()
	if err := s.PutTab(d.Tabs[0], -1); err != nil {
		t.Fatalf("putting the tab that holds it unchanged: %v", err)
	}
	worse := mustBlock(t, `{"id":"broken","type":"findings","items":[{"title":"x","severity":"low","note":"n","refs":[{"hunk":"h7"}]}]}`)
	if err := s.PutTab(doc.Tab{ID: "a", Title: "A", Blocks: []catalog.Block{worse}}, -1); err == nil || !strings.Contains(err.Error(), "unknown hunk h7") {
		t.Fatalf("putting the tab with a new problem: %v", err)
	}
	// Inserting a tab before the broken one shifts its path, not its
	// problem.
	if err := s.PutTab(proseTab("first", "f"), 0); err != nil {
		t.Fatalf("tab put before the broken tab: %v", err)
	}
	if err := s.RemoveBlock("a", "broken"); err != nil {
		t.Fatalf("removing the broken block: %v", err)
	}
	if err := s.RemoveBlock("b", "fine"); err != nil {
		t.Fatalf("removal: %v", err)
	}
	if err := s.RemoveTab("b"); err != nil {
		t.Fatalf("removal: %v", err)
	}
}

// A written block may not share its id with any other block, whatever the
// order or staleness of the tabs.
func TestWriteRejectsDuplicateIDAnywhere(t *testing.T) {
	s := openStore(t)
	if err := s.PutTab(proseTab("first", "x"), -1); err != nil {
		t.Fatal(err)
	}
	if err := s.PutTab(doc.Tab{ID: "later", Title: "Later", Blocks: []catalog.Block{mustBlock(t, `{"id":"dup","type":"prose","markdown":"p"}`)}}, -1); err != nil {
		t.Fatal(err)
	}
	markStale(t, s)
	// "first" comes before the stale tab that holds "dup".
	err := s.PutTab(doc.Tab{ID: "first", Title: "First", Blocks: []catalog.Block{mustBlock(t, `{"id":"dup","type":"prose","markdown":"q"}`)}}, -1)
	if err == nil || !strings.Contains(err.Error(), `tabs[2].blocks[0]: duplicate block id "dup" (also at tabs[3].blocks[0])`) {
		t.Fatalf("want duplicate rejected, got %v", err)
	}
	if err := s.PutBlock("first", mustBlock(t, `{"id":"dup","type":"prose","markdown":"q"}`), -1); err == nil || !strings.Contains(err.Error(), "duplicate block id") {
		t.Fatalf("want duplicate block rejected, got %v", err)
	}
	// A default tab's block id counts too.
	if err := s.PutBlock("first", mustBlock(t, `{"id":"default-review","type":"prose","markdown":"q"}`), -1); err == nil || !strings.Contains(err.Error(), "duplicate block id") {
		t.Fatalf("want clash with a default block rejected, got %v", err)
	}
}

// show (Snapshot.Issues) and a rejected write number the same block alike.
func TestIssuePathsMatchSnapshot(t *testing.T) {
	s := openStore(t)
	broken := mustBlock(t, `{"id":"broken","type":"findings","items":[{"title":"x","severity":"low","note":"n","refs":[{"hunk":"h1"}]}]}`)
	if err := s.PutTab(doc.Tab{ID: "a", Title: "A", Blocks: []catalog.Block{broken}}, -1); err != nil {
		t.Fatal(err)
	}
	next := testBase()
	next.Hunks[0].ID, next.Files[0].Hunks = "h2", []string{"h2"}
	if err := s.SetBase(next, false); err != nil {
		t.Fatal(err)
	}
	snap, _ := s.Snapshot()
	// A second broken block put first in the tab is numbered as the
	// snapshot numbers the block in that place.
	err := s.PutBlock("a", mustBlock(t, `{"id":"broken2","type":"findings","items":[{"title":"x","severity":"low","note":"n","refs":[{"hunk":"h1"}]}]}`), 0)
	var issues catalog.Issues
	if len(snap.Issues) != 1 || !errors.As(err, &issues) || len(issues) != 1 || issues[0].Path != snap.Issues[0].Path || snap.Issues[0].Path != "tabs[2].blocks[0].items[0].refs[0]" {
		t.Fatalf("snapshot %+v, write %v", snap.Issues, err)
	}
}

func TestDefaultReviewListsHunklessFiles(t *testing.T) {
	s, err := doc.Open(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	base := testBase()
	base.Files = append(base.Files, git.File{Path: "img.png", OldPath: "img.png", Status: "modified", Binary: true, Hunks: []string{}})
	if err := s.SetBase(base, false); err != nil {
		t.Fatal(err)
	}
	snap, _ := s.Snapshot()
	b := snap.Tabs[1].Blocks[0].(*diff.Block)
	if strings.Join(b.Hunks, ",") != "h1" || strings.Join(b.Files, ",") != "img.png" || len(snap.Issues) != 0 {
		t.Fatalf("review = %+v, issues %+v", b, snap.Issues)
	}
	// Only hunkless files: still one diff block.
	base.Files, base.Hunks = base.Files[1:], nil
	if err := s.SetBase(base, false); err != nil {
		t.Fatal(err)
	}
	if snap, _ = s.Snapshot(); len(snap.Tabs[1].Blocks) != 1 || len(snap.Issues) != 0 {
		t.Fatalf("review = %+v, issues %+v", snap.Tabs[1].Blocks, snap.Issues)
	}
}

// A write may not create a problem filed under another block: a section put
// in place of a block inside a section, or a section emptied by removing or
// moving its last child.
func TestWriteRejectsProblemsFiledUnderParent(t *testing.T) {
	s := openStore(t)
	sec := mustBlock(t, `{"id":"s","type":"section","title":"S","blocks":[{"id":"inner","type":"prose","markdown":"p"}]}`)
	if err := s.PutTab(doc.Tab{ID: "t", Title: "T", Blocks: []catalog.Block{sec}}, -1); err != nil {
		t.Fatal(err)
	}
	if err := s.PutTab(proseTab("other", "o"), -1); err != nil {
		t.Fatal(err)
	}
	nested := mustBlock(t, `{"id":"inner","type":"section","title":"N","blocks":[{"id":"deep","type":"prose","markdown":"d"}]}`)
	if err := s.PutBlock("t", nested, -1); err == nil || !strings.Contains(err.Error(), "tabs[2].blocks[0].blocks[0]: a section cannot contain another section") {
		t.Fatalf("section in a section: %v", err)
	}
	if err := s.RemoveBlock("t", "inner"); err == nil || !strings.Contains(err.Error(), "tabs[2].blocks[0].blocks: a section holds at least one block") {
		t.Fatalf("removing the last child: %v", err)
	}
	if err := s.MoveBlock("t", "inner", "other", -1); err == nil || !strings.Contains(err.Error(), "a section holds at least one block") {
		t.Fatalf("moving the last child out: %v", err)
	}
	if d, _ := s.Doc(); len(blockIDs(d.Tabs[0].Blocks)) != 2 {
		t.Fatalf("stored = %v", blockIDs(d.Tabs[0].Blocks))
	}
	// With a second child, removing one leaves a valid section.
	if err := s.PutBlock("t", mustBlock(t, `{"id":"s","type":"section","title":"S","blocks":[{"id":"inner","type":"prose","markdown":"p"},{"id":"two","type":"prose","markdown":"q"}]}`), -1); err != nil {
		t.Fatal(err)
	}
	if err := s.RemoveBlock("t", "inner"); err != nil {
		t.Fatalf("removing one of two children: %v", err)
	}
}

// A duplicate id is one problem: reported once, at the copy just written.
func TestDuplicateIDReportedOnce(t *testing.T) {
	s := openStore(t)
	if err := s.PutTab(doc.Tab{ID: "a", Title: "A", Blocks: []catalog.Block{mustBlock(t, `{"id":"x","type":"prose","markdown":"p"}`)}}, -1); err != nil {
		t.Fatal(err)
	}
	err := s.PutTab(doc.Tab{ID: "b", Title: "B", Blocks: []catalog.Block{mustBlock(t, `{"id":"x","type":"prose","markdown":"q"}`)}}, 0)
	var issues catalog.Issues
	if !errors.As(err, &issues) || len(issues) != 1 || issues[0].Path != "tabs[2].blocks[0]" || issues[0].Block != "x" {
		t.Fatalf("want one issue at the new copy, got %v", err)
	}
}

// SetBase changes base.json and doc.json together or not at all.
func TestSetBaseFailureKeepsPreviousState(t *testing.T) {
	next := testBase()
	next.Pr.HeadOid = "next"
	next.Hunks[0].ID, next.Files[0].Hunks = "h2", []string{"h2"}

	t.Run("unreadable doc", func(t *testing.T) {
		dir := t.TempDir()
		s, _ := doc.Open(dir, nil)
		if err := s.SetBase(testBase(), false); err != nil {
			t.Fatal(err)
		}
		if err := s.PutTab(proseTab("old", "o"), -1); err != nil {
			t.Fatal(err)
		}
		docPath := filepath.Join(dir, "doc.json")
		os.Chmod(docPath, 0)
		defer os.Chmod(docPath, 0o600)
		if err := s.SetBase(next, true); err == nil {
			t.Fatal("want an error")
		}
		if b, _ := s.Base(); b.Pr.HeadOid != "head" {
			t.Fatalf("base in memory = %s", b.Pr.HeadOid)
		}
		again, err := doc.Open(dir, nil)
		if err != nil {
			t.Fatal(err)
		}
		if b, _ := again.Base(); b.Pr.HeadOid != "head" {
			t.Fatalf("base on disk = %s", b.Pr.HeadOid)
		}
	})

	t.Run("unwritable base", func(t *testing.T) {
		dir := t.TempDir()
		s, _ := doc.Open(dir, nil)
		if err := s.SetBase(testBase(), false); err != nil {
			t.Fatal(err)
		}
		if err := s.PutTab(proseTab("old", "o"), -1); err != nil {
			t.Fatal(err)
		}
		// A non-empty directory in place of base.json: the rename fails.
		os.Remove(filepath.Join(dir, "base.json"))
		os.MkdirAll(filepath.Join(dir, "base.json", "x"), 0o700)
		if err := s.SetBase(next, true); err == nil {
			t.Fatal("want an error")
		}
		if d, _ := s.Doc(); tabIDs(d.Tabs) != "old" {
			t.Fatalf("doc = %s, want the tab unmarked", tabIDs(d.Tabs))
		}
		if b, _ := s.Base(); b.Pr.HeadOid != "head" {
			t.Fatalf("base in memory = %s", b.Pr.HeadOid)
		}
	})
}

// position means the same for a new tab or block and a replaced one: given,
// it ends up there; left out, a replaced one keeps its place and a new one
// goes last.
func TestPutPosition(t *testing.T) {
	s := openStore(t)
	order := func() string {
		d, err := s.Doc()
		if err != nil {
			t.Fatal(err)
		}
		var ids []string
		for _, tab := range d.Tabs {
			ids = append(ids, tab.ID)
		}
		ids = append(ids, "|")
		for _, tab := range d.Tabs {
			if tab.ID == "c" {
				for _, b := range tab.Blocks {
					ids = append(ids, b.BlockID())
				}
			}
		}
		return strings.Join(ids, " ")
	}
	block := func(id string) catalog.Block {
		b := prose.New()
		b.SetBlockID(id)
		b.(*prose.Block).Markdown = id
		return b
	}
	for _, step := range []struct {
		do   func() error
		want string
	}{
		{func() error { return s.PutTab(proseTab("a", "a"), -1) }, "a |"},
		{func() error { return s.PutTab(proseTab("b", "b"), -1) }, "a b |"},
		{func() error { return s.PutTab(doc.Tab{ID: "c", Title: "C", Blocks: []catalog.Block{}}, 0) }, "c a b |"},
		{func() error { return s.PutTab(proseTab("b", "again"), -1) }, "c a b |"},
		{func() error { return s.PutTab(proseTab("b", "moved"), 0) }, "b c a |"},
		{func() error { return s.PutTab(proseTab("b", "last"), 9) }, "c a b |"},
		{func() error { return s.PutBlock("c", block("x"), -1) }, "c a b | x"},
		{func() error { return s.PutBlock("c", block("y"), -1) }, "c a b | x y"},
		{func() error { return s.PutBlock("c", block("z"), 0) }, "c a b | z x y"},
		{func() error { return s.PutBlock("c", block("x"), -1) }, "c a b | z x y"},
		{func() error { return s.PutBlock("c", block("y"), 0) }, "c a b | y z x"},
		{func() error { return s.PutBlock("c", block("y"), 9) }, "c a b | z x y"},
	} {
		if err := step.do(); err != nil {
			t.Fatal(err)
		}
		if got := order(); got != step.want {
			t.Fatalf("got %q, want %q", got, step.want)
		}
	}
}

// Tabs name the hunk ids of the base they were written against, so a store
// with no base has none: a doc.json left from an earlier base (its base.json
// deleted) is removed when a base is stored again, whether the store was
// open meanwhile or opened after. A base whose doc.json was deleted has no
// written tabs.
func TestSetBaseWithoutBaseDropsDoc(t *testing.T) {
	for _, reopen := range []bool{false, true} {
		dir := t.TempDir()
		s := openStoreIn(t, dir)
		if err := s.PutTab(proseTab("old", "o"), -1); err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(filepath.Join(dir, "base.json")); err != nil {
			t.Fatal(err)
		}
		if reopen {
			var err error
			if s, err = doc.Open(dir, nil); err != nil {
				t.Fatal(err)
			}
		}
		if err := s.SetBase(testBase(), false); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(filepath.Join(dir, "doc.json")); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("reopen %v: doc.json kept: %v", reopen, err)
		}
		snap, err := s.Snapshot()
		if err != nil || tabIDs(snap.Tabs) != "description,review" {
			t.Fatalf("reopen %v: tabs %s, %v", reopen, tabIDs(snap.Tabs), err)
		}
	}

	dir := t.TempDir()
	s := openStoreIn(t, dir)
	if err := s.PutTab(proseTab("old", "o"), -1); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dir, "doc.json")); err != nil {
		t.Fatal(err)
	}
	if snap, err := s.Snapshot(); err != nil || tabIDs(snap.Tabs) != "description,review" {
		t.Fatalf("without doc.json: tabs %s, %v", tabIDs(snap.Tabs), err)
	}
}

func openStoreIn(t *testing.T, dir string) *doc.Store {
	t.Helper()
	s, err := doc.Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetBase(testBase(), false); err != nil {
		t.Fatal(err)
	}
	return s
}
