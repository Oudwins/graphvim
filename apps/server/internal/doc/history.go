package doc

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
)

// historyLimit is how many versions of a tab its history keeps.
const historyLimit = 20

// TabHistory is a stored tab's versions, oldest first, as every write left
// it: a write after an undo drops the versions undone. Shown is the version
// the doc holds.
type TabHistory struct {
	Versions []TabVersion `json:"versions"`
	Shown    int          `json:"shown"`
}

// TabVersion is one version of a tab; with no Tab, the tab not existing
// (before it was first put, after it was removed).
type TabVersion struct {
	Tab *Tab `json:"tab,omitempty"`
}

// History is every stored tab's history, by tab id. It lives beside the
// doc in tab-history.json and is never exported.
type History map[string]TabHistory

func (s *Store) historyPath() string { return filepath.Join(s.dir, "tab-history.json") }

// History returns the tabs' histories.
func (s *Store) History() (History, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.readHistory()
}

func (s *Store) readHistory() (History, error) {
	raw, err := os.ReadFile(s.historyPath())
	if errors.Is(err, os.ErrNotExist) {
		return History{}, nil
	}
	if err != nil {
		return nil, err
	}
	h := History{}
	if err := json.Unmarshal(raw, &h); err != nil {
		return nil, fmt.Errorf("doc: read tab-history.json: %w", err)
	}
	return h, nil
}

// tabsJSON is each tab's JSON by id, to tell which tabs a write changed.
func tabsJSON(tabs []Tab) map[string][]byte {
	out := map[string][]byte{}
	for _, t := range tabs {
		out[t.ID], _ = json.Marshal(t)
	}
	return out
}

// record adds to h a version for each tab whose JSON differs between before
// and after (by id, nil for a tab that is not there), and reports whether
// any did.
func record(h History, before, after map[string][]byte) (bool, error) {
	ids := []string{}
	for id := range before {
		ids = append(ids, id)
	}
	for id := range after {
		if _, ok := before[id]; !ok {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	changed := false
	for _, id := range ids {
		if string(before[id]) == string(after[id]) {
			continue
		}
		prev, err := decodeTab(before[id])
		if err != nil {
			return false, err
		}
		next, err := decodeTab(after[id])
		if err != nil {
			return false, err
		}
		th, ok := h[id]
		if !ok {
			th = TabHistory{Versions: []TabVersion{{Tab: prev}}}
		}
		th.Versions = append(th.Versions[:th.Shown+1], TabVersion{Tab: next})
		if over := len(th.Versions) - historyLimit; over > 0 {
			th.Versions = th.Versions[over:]
		}
		th.Shown = len(th.Versions) - 1
		h[id] = th
		changed = true
	}
	return changed, nil
}

func decodeTab(raw []byte) (*Tab, error) {
	if raw == nil {
		return nil, nil
	}
	var t Tab
	if err := json.Unmarshal(raw, &t); err != nil {
		return nil, err
	}
	return &t, nil
}

// ShowVersion puts version of the tab's history back in the doc (undo,
// redo), validated as any write is, without adding a version: the history
// then shows that version. A version without a tab removes the tab.
func (s *Store) ShowVersion(tabID string, version int) error {
	var h History
	return s.updateWith(func(d Doc) (Doc, error) {
		var err error
		if h, err = s.readHistory(); err != nil {
			return d, err
		}
		th, ok := h[tabID]
		if !ok {
			return d, fmt.Errorf("doc: tab %q has no history", tabID)
		}
		if version < 0 || version >= len(th.Versions) {
			return d, fmt.Errorf("doc: tab %q has versions 0 to %d, not %d", tabID, len(th.Versions)-1, version)
		}
		th.Shown = version
		h[tabID] = th
		idx := indexOfTab(d, tabID)
		target := th.Versions[version].Tab
		switch {
		case target == nil && idx >= 0:
			d.Tabs = slices.Delete(d.Tabs, idx, idx+1)
		case target != nil && idx >= 0:
			d.Tabs[idx] = *target
		case target != nil:
			d.Tabs = append(d.Tabs, *target)
		}
		return d, nil
	}, func(_, _ map[string][]byte) error {
		return writeJSON(s.historyPath(), h)
	})
}
