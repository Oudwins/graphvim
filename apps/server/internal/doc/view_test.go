package doc_test

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/doc"
)

func viewStore(t *testing.T, dir, generation string) *doc.Store {
	t.Helper()
	s, err := doc.Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	b := testBase()
	b.Pr.Generation = generation
	if err := s.SetBase(b, false); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestViewMergesEntriesAndCountsWrites(t *testing.T) {
	dir := t.TempDir()
	s := viewStore(t, dir, "g1")
	v, err := s.View()
	if err != nil {
		t.Fatal(err)
	}
	if want := (doc.View{Generation: "g1"}); !reflect.DeepEqual(v, want) {
		t.Fatalf("empty view = %+v, want %+v", v, want)
	}
	if _, err := s.PatchView("g1", doc.ViewState{Reviewed: map[string]bool{"h1": true}, Tab: "review"}); err != nil {
		t.Fatal(err)
	}
	// Another page's entries are kept; an entry written again changes; the
	// tab is replaced only when given.
	v, err = s.PatchView("g1", doc.ViewState{
		Reviewed: map[string]bool{"h2": true},
		Folds:    map[string]bool{"f": true},
		Cursors:  map[string]string{"review": "h2:head"},
		Zooms:    map[string]float64{"g": 1.5},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.PatchView("g1", doc.ViewState{Replies: map[string]doc.SuggestionReply{"r1": {Suggestion: "s", Body: "one"}}}); err != nil {
		t.Fatal(err)
	}
	v, err = s.PatchView("g1", doc.ViewState{
		Reviewed: map[string]bool{"h1": false},
		Edits:    map[string]string{"s": "mine"},
		Replies:  map[string]doc.SuggestionReply{"r2": {Suggestion: "s", Body: "two"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	want := doc.View{Generation: "g1", Rev: 4, ViewState: doc.ViewState{
		Reviewed: map[string]bool{"h1": false, "h2": true},
		Folds:    map[string]bool{"f": true},
		Tab:      "review",
		Cursors:  map[string]string{"review": "h2:head"},
		Zooms:    map[string]float64{"g": 1.5},
		Edits:    map[string]string{"s": "mine"},
		Replies:  map[string]doc.SuggestionReply{"r1": {Suggestion: "s", Body: "one"}, "r2": {Suggestion: "s", Body: "two"}},
	}}
	if !reflect.DeepEqual(v, want) {
		t.Fatalf("view = %+v, want %+v", v, want)
	}
	// On disk, and in the snapshot.
	again, err := doc.Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	snap, err := again.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	if snap.View == nil || !reflect.DeepEqual(*snap.View, want) {
		t.Fatalf("snapshot view = %+v, want %+v", snap.View, want)
	}
}

func TestViewOfAnotherGenerationIsRefused(t *testing.T) {
	s := viewStore(t, t.TempDir(), "g1")
	if _, err := s.PatchView("g0", doc.ViewState{Reviewed: map[string]bool{"h1": true}}); !errors.Is(err, doc.ErrGeneration) {
		t.Fatalf("err = %v, want ErrGeneration", err)
	}
	if v, _ := s.View(); v.Rev != 0 || v.Reviewed != nil {
		t.Fatalf("view = %+v, want none", v)
	}
}

func TestViewWithoutBase(t *testing.T) {
	s, err := doc.Open(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.View(); !errors.Is(err, doc.ErrNoBase) {
		t.Fatalf("View err = %v", err)
	}
	if _, err := s.PatchView("", doc.ViewState{Tab: "x"}); !errors.Is(err, doc.ErrNoBase) {
		t.Fatalf("PatchView err = %v", err)
	}
}

// A base stored where none is starts a new generation, whose hunk ids
// start again from h1: the old generation's view is dropped, on disk too.
func TestNewGenerationDropsTheView(t *testing.T) {
	dir := t.TempDir()
	s := viewStore(t, dir, "g1")
	if _, err := s.PatchView("g1", doc.ViewState{Reviewed: map[string]bool{"h1": true}}); err != nil {
		t.Fatal(err)
	}
	// The same generation stored again keeps it.
	b, _ := s.Base()
	if err := s.SetBase(b, true); err != nil {
		t.Fatal(err)
	}
	if v, _ := s.View(); v.Rev != 1 {
		t.Fatalf("view after the same base = %+v", v)
	}
	if err := os.Remove(filepath.Join(dir, "base.json")); err != nil {
		t.Fatal(err)
	}
	s = viewStore(t, dir, "g2")
	if _, err := os.Stat(filepath.Join(dir, "view.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("view.json left: %v", err)
	}
	if v, _ := s.View(); !reflect.DeepEqual(v, doc.View{Generation: "g2"}) {
		t.Fatalf("view = %+v, want none", v)
	}
}

// A view.json of another generation, left by anything, reads as none.
func TestViewOfAnotherGenerationOnDiskReadsAsNone(t *testing.T) {
	dir := t.TempDir()
	s := viewStore(t, dir, "g2")
	if err := os.WriteFile(filepath.Join(dir, "view.json"), []byte(`{"generation":"g1","rev":4,"reviewed":{"h1":true}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	v, err := s.PatchView("g2", doc.ViewState{Folds: map[string]bool{"f": true}})
	if err != nil {
		t.Fatal(err)
	}
	if want := (doc.View{Generation: "g2", Rev: 1, ViewState: doc.ViewState{Folds: map[string]bool{"f": true}}}); !reflect.DeepEqual(v, want) {
		t.Fatalf("view = %+v, want %+v", v, want)
	}
}
