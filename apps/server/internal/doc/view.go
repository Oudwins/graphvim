package doc

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
)

// ViewState is what a PR's page keeps between visits (UiState in
// packages/review): the hunks marked reviewed or not, the folds the user
// changed, the tab shown, each tab's cursor stop, each graph's zoom, what
// the user decided of each suggested comment (open, approved, denied or
// sent), the body they gave it in place of its own (Edits) and their replies
// to it, none of which GitHub has until the suggestion is sent. Every map is
// keyed by what the page names (hunk ids, fold keys, tab ids, graph ids,
// suggestion ids, reply ids) and every entry is a choice the user made, so
// an entry is set and changed but never removed.
type ViewState struct {
	Reviewed    map[string]bool            `json:"reviewed,omitempty"`
	Folds       map[string]bool            `json:"folds,omitempty"`
	Tab         string                     `json:"tab,omitempty"`
	Cursors     map[string]string          `json:"cursors,omitempty"`
	Zooms       map[string]float64         `json:"zooms,omitempty"`
	Suggestions map[string]string          `json:"suggestions,omitempty"`
	Edits       map[string]string          `json:"edits,omitempty"`
	Replies     map[string]SuggestionReply `json:"replies,omitempty"`
}

// SuggestionReply is the user's reply to the suggested comment Suggestion,
// written At (RFC 3339). One they deleted has no Body.
type SuggestionReply struct {
	Suggestion string `json:"suggestion"`
	Body       string `json:"body"`
	At         string `json:"at"`
}

// View is a PR's ViewState in the base's generation, kept in view.json. It
// names hunks by id, which are unique only within one generation (see
// SnapshotPr.Generation), so a new generation starts with none. Rev counts
// the writes within the generation: pages get the view both with the
// document and as "view" events, in no set order, and keep the higher.
type View struct {
	Generation string `json:"generation"`
	Rev        int    `json:"rev"`
	ViewState
}

// ErrGeneration is the error of a view write for a generation that is not
// the base's: it names the hunks of a base that was built again from
// nothing, so it is not applied.
var ErrGeneration = errors.New("doc: the view was written for another generation of the PR")

func (s *Store) viewPath() string { return filepath.Join(s.dir, "view.json") }

// View returns the stored view of the base's generation, or ErrNoBase.
func (s *Store) View() (View, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current() == nil {
		return View{}, ErrNoBase
	}
	return s.readView()
}

// readView is the view of the base's generation: an empty one at rev 0 when
// view.json is missing or of another generation. The caller holds s.mu and
// has checked there is a base.
func (s *Store) readView() (View, error) {
	empty := View{Generation: s.base.Pr.Generation}
	raw, err := os.ReadFile(s.viewPath())
	if errors.Is(err, os.ErrNotExist) {
		return empty, nil
	}
	if err != nil {
		return View{}, err
	}
	var v View
	if err := json.Unmarshal(raw, &v); err != nil {
		return View{}, fmt.Errorf("doc: read view.json: %w", err)
	}
	if v.Generation != empty.Generation {
		return empty, nil
	}
	return v, nil
}

// PatchView writes patch over the view of generation, which must be the
// base's (ErrGeneration otherwise), and returns the view written, one rev
// on. Each map is merged entry by entry, so pages writing different entries
// at once keep both, and a tab replaces the stored one. The file is on disk
// when it returns.
func (s *Store) PatchView(generation string, patch ViewState) (View, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current() == nil {
		return View{}, ErrNoBase
	}
	if generation != s.base.Pr.Generation {
		return View{}, ErrGeneration
	}
	v, err := s.readView()
	if err != nil {
		return View{}, err
	}
	v.Rev++
	v.Reviewed = merge(v.Reviewed, patch.Reviewed)
	v.Folds = merge(v.Folds, patch.Folds)
	v.Cursors = merge(v.Cursors, patch.Cursors)
	v.Zooms = merge(v.Zooms, patch.Zooms)
	v.Suggestions = merge(v.Suggestions, patch.Suggestions)
	v.Edits = merge(v.Edits, patch.Edits)
	v.Replies = merge(v.Replies, patch.Replies)
	if patch.Tab != "" {
		v.Tab = patch.Tab
	}
	if err := writeJSON(s.viewPath(), v); err != nil {
		return View{}, err
	}
	return v, nil
}

func merge[V any](into, from map[string]V) map[string]V {
	if len(from) == 0 {
		return into
	}
	if into == nil {
		into = map[string]V{}
	}
	maps.Copy(into, from)
	return into
}
