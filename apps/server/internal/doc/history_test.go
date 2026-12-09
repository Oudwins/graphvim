package doc_test

import (
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog/prose"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
)

func markdownOf(t *testing.T, s *doc.Store, tab string) string {
	t.Helper()
	d, err := s.Doc()
	if err != nil {
		t.Fatal(err)
	}
	for _, tb := range d.Tabs {
		if tb.ID == tab {
			return tb.Blocks[0].(*prose.Block).Markdown
		}
	}
	return "(none)"
}

func TestHistoryUndoRedo(t *testing.T) {
	s := openStore(t)
	if err := s.PutTab(proseTab("flow", "one"), -1); err != nil {
		t.Fatal(err)
	}
	if err := s.PutTab(proseTab("flow", "two"), -1); err != nil {
		t.Fatal(err)
	}
	// A block write is a version too.
	b := prose.New().(*prose.Block)
	b.Markdown = "three"
	b.SetBlockID("p1")
	if err := s.PutBlock("flow", b, -1); err != nil {
		t.Fatal(err)
	}
	h, err := s.History()
	if err != nil {
		t.Fatal(err)
	}
	th := h["flow"]
	if len(th.Versions) != 4 || th.Versions[0].Tab != nil || th.Shown != 3 {
		t.Fatalf("history %+v", th)
	}

	// Undo twice, redo once.
	for _, step := range []struct {
		version int
		want    string
	}{{2, "two"}, {1, "one"}, {2, "two"}} {
		if err := s.ShowVersion("flow", step.version); err != nil {
			t.Fatal(err)
		}
		if got := markdownOf(t, s, "flow"); got != step.want {
			t.Fatalf("version %d shows %q, want %q", step.version, got, step.want)
		}
	}
	// Showing a version adds none; a write after an undo drops what was undone.
	if h, _ := s.History(); len(h["flow"].Versions) != 4 || h["flow"].Shown != 2 {
		t.Fatalf("after undo: %+v", h["flow"])
	}
	if err := s.PutTab(proseTab("flow", "four"), -1); err != nil {
		t.Fatal(err)
	}
	h, _ = s.History()
	if th := h["flow"]; len(th.Versions) != 4 || th.Shown != 3 {
		t.Fatalf("after a new write: %+v", th)
	}
	// Version 0 is before the tab existed: showing it removes the tab.
	if err := s.ShowVersion("flow", 0); err != nil {
		t.Fatal(err)
	}
	if got := markdownOf(t, s, "flow"); got != "(none)" {
		t.Fatalf("version 0 shows %q", got)
	}
	if err := s.ShowVersion("flow", 9); err == nil || !strings.Contains(err.Error(), "versions 0 to 3") {
		t.Fatalf("out of range: %v", err)
	}
	if err := s.ShowVersion("nope", 0); err == nil {
		t.Fatal("a tab without history was shown")
	}
}

func TestHistoryVersionIsValidated(t *testing.T) {
	s := openStore(t)
	s.PutTab(proseTab("a", "one"), -1)
	s.PutTab(proseTab("a", "two"), -1)
	// Another tab takes the id version 1's block has, so putting it back
	// would hold one id twice.
	other := proseTab("b", "other")
	if err := s.RemoveTab("a"); err != nil {
		t.Fatal(err)
	}
	if err := s.PutTab(other, -1); err != nil {
		t.Fatal(err)
	}
	if err := s.ShowVersion("a", 1); err == nil || !strings.Contains(err.Error(), "duplicate block id") {
		t.Fatalf("a version clashing with the doc was put back: %v", err)
	}
}

func TestHistoryKeepsTwentyVersions(t *testing.T) {
	s := openStore(t)
	for i := range 25 {
		if err := s.PutTab(proseTab("a", strings.Repeat("x", i+1)), -1); err != nil {
			t.Fatal(err)
		}
	}
	h, _ := s.History()
	if th := h["a"]; len(th.Versions) != 20 || th.Shown != 19 || th.Versions[0].Tab == nil {
		t.Fatalf("history of %d versions, shown %d", len(th.Versions), th.Shown)
	}
}

func TestSnapshotCarriesHistory(t *testing.T) {
	s := openStore(t)
	s.PutTab(proseTab("a", "one"), -1)
	snap, err := s.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	if th := snap.History["a"]; len(th.Versions) != 2 || th.Shown != 1 {
		t.Fatalf("snapshot history %+v", snap.History)
	}
}
