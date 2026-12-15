package doc

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/Oudwins/graphvim/apps/server/internal/atomicfile"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog/description"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog/diff"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
)

// Source is the small interface the caller injects so the store can
// validate excerpts and type sources, and capture their text for the
// snapshot. The store passes the pr of its current base, so the source
// always reads the commits that base names. Implementations typically read
// from git objects.
type Source interface {
	Source(pr Pr, side catalog.Side, path string) (lines []string, err error)
}

// ErrNoBase is the error of every read and write of a store with no base.
var ErrNoBase = errors.New("doc: no base stored")

// HasBase reports whether dir holds a stored base: the one answer to whether
// a PR has one. A Store's base in memory counts only while this holds, so
// deleting the files takes the PR away from every route at once.
func HasBase(dir string) bool {
	_, err := os.Stat(filepath.Join(dir, "base.json"))
	return err == nil
}

// Store is the on-disk home of one PR's base and doc. All mutations are
// atomic.
type Store struct {
	dir    string
	source Source

	mu   sync.Mutex
	base *Base
}

// Open loads the store under dir. The directory is created on the first
// write, so opening a store for a PR that never gets a base leaves nothing on
// disk. If base.json is missing the store starts empty and SetBase must be
// called before any mutation.
func Open(dir string, source Source) (*Store, error) {
	if dir == "" {
		return nil, errors.New("doc: empty store directory")
	}
	s := &Store{dir: dir, source: source}
	raw, err := os.ReadFile(filepath.Join(dir, "base.json"))
	if err == nil {
		var b Base
		if err := json.Unmarshal(raw, &b); err != nil {
			return nil, fmt.Errorf("doc: read base.json: %w", err)
		}
		catalog.Normalize(&b)
		s.base = &b
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return s, nil
}

// SetBase replaces the stored base and, when markStale is set (the diff
// changed, so blocks may name hunks that are gone), flags every stored tab
// as stale, in one step: no write or snapshot sees the new base with tabs
// not yet marked, and a failure leaves both files as they were. The caller
// builds the base (diff to hunks, file list); doc owns persistence, not git.
// A missing doc.json stays missing. A store with no base has no written
// tabs: tabs name the hunk ids of the base they were written against, so a
// doc.json left from an earlier base is removed in the same step. Its view
// (see View) goes too, once the base is written; one left behind is of
// another generation and read as none.
func (s *Store) SetBase(b Base, markStale bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	catalog.Normalize(&b)
	docPath := filepath.Join(s.dir, "doc.json")
	previous, err := os.ReadFile(docPath)
	hasDoc := !errors.Is(err, os.ErrNotExist)
	fresh := s.current() == nil
	dropping := hasDoc && fresh
	marking := markStale && hasDoc && !dropping
	if dropping {
		// Removed before the base is written, and put back if it cannot be.
		if err != nil {
			return err
		}
		if err := os.Remove(docPath); err != nil {
			return err
		}
	}
	if marking {
		// The marked doc is written before the base, and put back if the
		// base cannot be written.
		d, err := s.readDoc()
		if err != nil {
			return err
		}
		for i := range d.Tabs {
			d.Tabs[i].Stale = true
		}
		if err := writeJSON(docPath, d); err != nil {
			return err
		}
	}
	if err := writeJSON(filepath.Join(s.dir, "base.json"), b); err != nil {
		if marking || dropping {
			if restoreErr := atomicfile.Write(docPath, previous); restoreErr != nil {
				return fmt.Errorf("%w (and restoring doc.json failed: %v)", err, restoreErr)
			}
		}
		return err
	}
	s.base = &b
	if fresh {
		os.Remove(s.viewPath())
	}
	return nil
}

// current is the base in memory, forgotten once its file is gone (see
// HasBase), so a store whose files were deleted is never served or written
// to as if it were whole. The caller holds s.mu.
func (s *Store) current() *Base {
	if s.base != nil && !HasBase(s.dir) {
		s.base = nil
	}
	return s.base
}

// Base returns the stored base, or ErrNoBase.
func (s *Store) Base() (Base, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current() == nil {
		return Base{}, ErrNoBase
	}
	return *s.base, nil
}

// Doc returns the stored doc: no tabs when doc.json is missing. The default
// tabs are never stored; only Snapshot adds them.
func (s *Store) Doc() (Doc, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.readDoc()
}

func (s *Store) readDoc() (Doc, error) {
	return ReadDoc(s.dir)
}

// DocInfo stats the doc of the store under dir, which is replaced at every
// write: a caller may keep what it read of the doc while this stays the
// same. A store with no doc has none (os.ErrNotExist).
func DocInfo(dir string) (os.FileInfo, error) {
	return os.Stat(filepath.Join(dir, "doc.json"))
}

// ReadDoc reads the doc of the store under dir without its base, which is
// far larger: for a caller that needs only the written tabs. doc.json is
// replaced atomically, so this needs no store open.
func ReadDoc(dir string) (Doc, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "doc.json"))
	if errors.Is(err, os.ErrNotExist) {
		return Doc{Tabs: []Tab{}}, nil
	}
	if err != nil {
		return Doc{}, err
	}
	var d Doc
	if err := json.Unmarshal(raw, &d); err != nil {
		return Doc{}, fmt.Errorf("doc: read doc.json: %w", err)
	}
	catalog.Normalize(&d)
	return d, nil
}

// defaultTabs are the tabs the page shows in place of missing or stale
// written ones: the PR description, and every hunk in diff order followed
// by every changed file without hunks. Review has no blocks only when the
// PR changes nothing.
func (s *Store) defaultTabs() []Tab {
	desc := description.New()
	desc.SetBlockID("default-description")
	review := Tab{ID: "review", Title: "Review", Blocks: []catalog.Block{}}
	block := diff.New().(*diff.Block)
	block.SetBlockID("default-review")
	if s.base != nil {
		for _, h := range s.base.Hunks {
			block.Hunks = append(block.Hunks, h.ID)
		}
		for _, f := range s.base.Files {
			if len(f.Hunks) == 0 {
				block.Files = append(block.Files, f.Path)
			}
		}
	}
	if len(block.Hunks)+len(block.Files) > 0 {
		review.Blocks = []catalog.Block{block}
	}
	return []Tab{
		{ID: "description", Title: "Description", Blocks: []catalog.Block{desc}},
		review,
	}
}

// composeTabs is what the page and `graphvim show` list, and what every
// issue path numbers: each default unless a current stored tab has its id,
// then the stored tabs in order, leaving out stale stored tabs a default
// stands in for.
func composeTabs(defaults, stored []Tab) []Tab {
	current := map[string]bool{}
	for _, t := range stored {
		if !t.Stale {
			current[t.ID] = true
		}
	}
	isDefault := map[string]bool{}
	out := []Tab{}
	for _, t := range defaults {
		isDefault[t.ID] = true
		if !current[t.ID] {
			out = append(out, t)
		}
	}
	for _, t := range stored {
		if t.Stale && isDefault[t.ID] {
			continue
		}
		out = append(out, t)
	}
	return out
}

// Snapshot builds the Snapshot over the composed tabs (defaults plus stored
// ones): validates every block (which also fills the sources table with any
// excerpts), strips repoDir from the pr, and reports invalid blocks in
// Issues instead of failing. Errors only when there is no base or doc.json
// cannot be read.
func (s *Store) Snapshot() (Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current() == nil {
		return Snapshot{}, ErrNoBase
	}
	d, err := s.readDoc()
	if err != nil {
		return Snapshot{}, err
	}
	tabs := composeTabs(s.defaultTabs(), d.Tabs)
	found, sources := s.check(tabs)
	issues := make([]SnapshotIssue, len(found))
	for i, f := range found {
		issues[i] = f.SnapshotIssue
	}
	stale := false
	for _, t := range d.Tabs {
		stale = stale || t.Stale
	}
	history, err := s.readHistory()
	if err != nil {
		return Snapshot{}, err
	}
	view, err := s.readView()
	if err != nil {
		return Snapshot{}, err
	}
	snap := Snapshot{
		Pr:      s.base.Pr.SnapshotPr,
		Files:   s.base.Files,
		Hunks:   s.base.Hunks,
		Tabs:    tabs,
		Sources: sources,
		Issues:  issues,
		Stale:   stale,
		History: history,
		View:    &view,
	}
	catalog.Normalize(&snap)
	return snap, nil
}

func (s *Store) checkContext() *catalog.CheckContext {
	hunks := map[string]*git.Hunk{}
	files := map[string]*git.File{}
	if s.base != nil {
		for i := range s.base.Hunks {
			h := &s.base.Hunks[i]
			hunks[h.ID] = h
		}
		for i := range s.base.Files {
			f := &s.base.Files[i]
			files[f.Path] = f
		}
	}
	cc := &catalog.CheckContext{Hunks: hunks, Files: files}
	if s.source != nil && s.base != nil {
		pr := s.base.Pr
		cc.Source = func(side catalog.Side, path string) ([]string, error) {
			return s.source.Source(pr, side, path)
		}
	}
	return cc
}

// PutTab puts a tab at position among the stored tabs, replacing the tab
// with the same id when one exists. With position -1 a replaced tab stays
// where it is and a new one is appended. The tab is stored as not stale.
// Blocks missing an id, including blocks nested in sections, get one
// generated here.
func (s *Store) PutTab(tab Tab, position int) error {
	tab.Stale = false
	return s.update(func(d Doc) (Doc, error) {
		assignIDs(d, tab.Blocks)
		idx := indexOfTab(d, tab.ID)
		if idx >= 0 {
			if position < 0 {
				d.Tabs[idx] = tab
				return d, nil
			}
			d.Tabs = slices.Delete(d.Tabs, idx, idx+1)
		}
		d.Tabs = insertTab(d.Tabs, tab, position)
		return d, nil
	})
}

// RemoveTab deletes a tab by id. Removing the last tab is allowed; the
// caller gets back a doc with no tabs.
func (s *Store) RemoveTab(id string) error {
	return s.update(func(d Doc) (Doc, error) {
		idx := indexOfTab(d, id)
		if idx < 0 {
			return d, fmt.Errorf("doc: unknown tab %q", id)
		}
		d.Tabs = append(d.Tabs[:idx], d.Tabs[idx+1:]...)
		return d, nil
	})
}

// PutBlock puts a block at position among the tab's top-level blocks,
// replacing the block with the same id anywhere in the tab (including inside
// a section). With position -1 a replaced block stays where it is and a new
// one is appended. Missing ids, including nested ones, are generated.
func (s *Store) PutBlock(tabID string, block catalog.Block, position int) error {
	return s.update(func(d Doc) (Doc, error) {
		ti := indexOfTab(d, tabID)
		if ti < 0 {
			return d, fmt.Errorf("doc: unknown tab %q", tabID)
		}
		assignIDs(d, []catalog.Block{block})
		blocks := &d.Tabs[ti].Blocks
		if in, bi := locate(blocks, block.BlockID()); in != nil {
			if position < 0 {
				(*in)[bi] = block
				return d, nil
			}
			*in = slices.Delete(*in, bi, bi+1)
		}
		*blocks = insertBlock(*blocks, block, position)
		return d, nil
	})
}

// MoveBlock moves a block (found anywhere in the from tab, including inside
// a section) to the top level of another tab, or the same tab, at position
// (-1 appends).
func (s *Store) MoveBlock(fromTabID, blockID, toTabID string, position int) error {
	return s.update(func(d Doc) (Doc, error) {
		fi := indexOfTab(d, fromTabID)
		ti := indexOfTab(d, toTabID)
		if fi < 0 {
			return d, fmt.Errorf("doc: unknown tab %q", fromTabID)
		}
		if ti < 0 {
			return d, fmt.Errorf("doc: unknown tab %q", toTabID)
		}
		in, bi := locate(&d.Tabs[fi].Blocks, blockID)
		if in == nil {
			return d, fmt.Errorf("doc: unknown block %q in %q", blockID, fromTabID)
		}
		block := (*in)[bi]
		*in = append((*in)[:bi], (*in)[bi+1:]...)
		d.Tabs[ti].Blocks = insertBlock(d.Tabs[ti].Blocks, block, position)
		return d, nil
	})
}

// RemoveBlock removes a block by id from a tab, searching inside sections.
func (s *Store) RemoveBlock(tabID, blockID string) error {
	return s.update(func(d Doc) (Doc, error) {
		ti := indexOfTab(d, tabID)
		if ti < 0 {
			return d, fmt.Errorf("doc: unknown tab %q", tabID)
		}
		in, bi := locate(&d.Tabs[ti].Blocks, blockID)
		if in == nil {
			return d, fmt.Errorf("doc: unknown block %q in %q", blockID, tabID)
		}
		*in = append((*in)[:bi], (*in)[bi+1:]...)
		return d, nil
	})
}

// update runs fn on the current doc, validates and writes the result,
// keeping the previous version of each tab it changed in the tabs'
// history. A write is rejected for every issue it creates (see rejects);
// problems that were already there never block it.
func (s *Store) update(fn func(Doc) (Doc, error)) error {
	return s.updateWith(fn, func(before, after map[string][]byte) error {
		h, err := s.readHistory()
		if err != nil {
			return err
		}
		changed, err := record(h, before, after)
		if err != nil || !changed {
			return err
		}
		return writeJSON(s.historyPath(), h)
	})
}

// updateWith is update with then in place of keeping the history: it runs
// once the doc is written, with each stored tab's JSON before and after
// the write, still under the store's lock.
func (s *Store) updateWith(fn func(Doc) (Doc, error), then func(before, after map[string][]byte) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current() == nil {
		return ErrNoBase
	}
	d, err := s.readDoc()
	if err != nil {
		return err
	}
	stored := tabsJSON(d.Tabs)
	beforeTabs := s.allTabs(d.Tabs)
	before, _ := s.check(beforeTabs)
	// Read before fn runs: fn edits the blocks beforeTabs shares.
	heldBefore := held(beforeTabs)
	d, err = fn(d)
	if err != nil {
		return err
	}
	catalog.Normalize(&d)
	after, _ := s.check(s.allTabs(d.Tabs))
	if err := toIssues(rejects(before, after, heldBefore)); err != nil {
		return err
	}
	if err := writeJSON(filepath.Join(s.dir, "doc.json"), d); err != nil {
		return err
	}
	return then(stored, tabsJSON(d.Tabs))
}

// allTabs is every tab a write is checked against: the composed tabs, then
// the stale stored tabs a default stands in for (numbered after them), so a
// block written there is checked too and its id cannot clash.
func (s *Store) allTabs(stored []Tab) []Tab {
	defaults := s.defaultTabs()
	tabs := composeTabs(defaults, stored)
	for _, t := range stored {
		if t.Stale && slices.ContainsFunc(defaults, func(d Tab) bool { return d.ID == t.ID }) {
			tabs = append(tabs, t)
		}
	}
	return tabs
}

// held is which tab holds which block id, as "tab\x00id".
func held(tabs []Tab) map[string]bool {
	out := map[string]bool{}
	for _, t := range tabs {
		walk(t.Blocks, func(b catalog.Block) { out[t.ID+"\x00"+b.BlockID()] = true })
	}
	return out
}

// rejects is every issue after a write that no issue before it shares a key
// with (see issue): the problems the write creates, wherever they are filed,
// whether it added, replaced, moved or removed blocks. A duplicate id is
// reported once, at a holder in a tab that did not hold that id before the
// write when there is one (the copy just written).
func rejects(before, after []issue, heldBefore map[string]bool) []SnapshotIssue {
	old := map[string]bool{}
	for _, i := range before {
		old[i.key] = true
	}
	out := []SnapshotIssue{}
	dup := map[string]int{}
	for _, i := range after {
		if old[i.key] {
			continue
		}
		if !i.duplicate {
			out = append(out, i.SnapshotIssue)
			continue
		}
		j, seen := dup[i.key]
		if !seen {
			dup[i.key] = len(out)
			out = append(out, i.SnapshotIssue)
			continue
		}
		if kept := out[j]; heldBefore[kept.Tab+"\x00"+kept.Block] && !heldBefore[i.Tab+"\x00"+i.Block] {
			out[j] = i.SnapshotIssue
		}
	}
	return out
}

func toIssues(found []SnapshotIssue) error {
	if len(found) == 0 {
		return nil
	}
	issues := make(catalog.Issues, len(found))
	for i, f := range found {
		issues[i] = catalog.Issue{Path: f.Path, Message: f.Message, Block: f.Block}
	}
	return issues
}

// issue is a SnapshotIssue and the key that identifies the problem across
// writes: its tab and whether that tab is stale (the page hides what no
// longer validates in a stale tab, so clearing the mark makes its problems
// new), its block, its path inside that block and its message, so a write
// that only shifts positions keeps the key. Every copy of a duplicate id
// shares one key.
type issue struct {
	SnapshotIssue
	key       string
	duplicate bool
}

// check validates every tab and block (nested ones included) and gathers
// the excerpt captures into the snapshot sources table. Paths number tabs
// as they are in tabs. Never returns nil.
func (s *Store) check(tabs []Tab) ([]issue, map[string][]string) {
	issues := []issue{}
	sources := map[string][]string{}
	at := map[string][]string{}
	for ti, tab := range tabs {
		eachBlock(fmt.Sprintf("tabs[%d]", ti), tab.Blocks, func(p string, b catalog.Block) {
			if id := b.BlockID(); id != "" {
				at[id] = append(at[id], p)
			}
		})
	}
	cc := s.checkContext()
	for ti, tab := range tabs {
		tp := fmt.Sprintf("tabs[%d]", ti)
		add := func(block, path, msg string) {
			// The issue's place inside its block (or its tab, for a tab
			// issue or a block without an id).
			within := tp
			for _, p := range at[block] {
				if strings.HasPrefix(path, p) && (len(path) == len(p) || path[len(p)] == '.' || path[len(p)] == '[') {
					within = p
				}
			}
			key := strings.Join([]string{tab.ID, strconv.FormatBool(tab.Stale), block, path[len(within):], msg}, "\x00")
			issues = append(issues, issue{SnapshotIssue{Tab: tab.ID, Block: block, Path: path, Message: msg}, key, false})
		}
		if tab.ID == "" {
			add("", tp+".id", "tab id is empty")
		}
		if tab.Title == "" {
			add("", tp+".title", "tab title is empty")
		}
		eachBlock(tp, tab.Blocks, func(p string, b catalog.Block) {
			id := b.BlockID()
			if id == "" {
				add("", p, "block id is empty")
				return
			}
			if others := slices.DeleteFunc(slices.Clone(at[id]), func(o string) bool { return o == p }); len(others) > 0 {
				msg := fmt.Sprintf("duplicate block id %q (also at %s)", id, strings.Join(others, ", "))
				issues = append(issues, issue{SnapshotIssue{Tab: tab.ID, Block: id, Path: p, Message: msg}, "duplicate\x00" + id, true})
			}
		})
		for bi, b := range tab.Blocks {
			cc.Captures = cc.Captures[:0]
			for _, iss := range catalog.Validate(b, cc) {
				add(iss.Block, fmt.Sprintf("%s.blocks[%d]", tp, bi)+prefixDot(iss.Path), iss.Message)
			}
			for _, c := range cc.Captures {
				sources[SourceKey(c.Side, c.Path, c.Start, c.End)] = c.Lines
			}
		}
	}
	return issues, sources
}

func prefixDot(p string) string {
	if p == "" {
		return ""
	}
	if p[0] == '[' {
		return p
	}
	return "." + p
}

func indexOfTab(d Doc, id string) int {
	for i, t := range d.Tabs {
		if t.ID == id {
			return i
		}
	}
	return -1
}

// locate finds the block with id in blocks, searching inside containers,
// and returns the slice holding it plus its index (nil, -1 when absent).
func locate(blocks *[]catalog.Block, id string) (*[]catalog.Block, int) {
	for i, b := range *blocks {
		if b.BlockID() == id {
			return blocks, i
		}
		if children := catalog.Children(b); children != nil {
			if in, j := locate(children, id); in != nil {
				return in, j
			}
		}
	}
	return nil, -1
}

// eachBlock calls fn for every block under path (a tab's path), depth
// first, with the block's own path.
func eachBlock(path string, blocks []catalog.Block, fn func(string, catalog.Block)) {
	for bi, b := range blocks {
		p := fmt.Sprintf("%s.blocks[%d]", path, bi)
		fn(p, b)
		if children := catalog.Children(b); children != nil {
			eachBlock(p, *children, fn)
		}
	}
}

// walk calls fn for every block, depth first, including nested ones.
func walk(blocks []catalog.Block, fn func(catalog.Block)) {
	for _, b := range blocks {
		fn(b)
		if children := catalog.Children(b); children != nil {
			walk(*children, fn)
		}
	}
}

// assignIDs gives every block in blocks (nested included) that has no id
// the lowest free `b<n>`, free across d and blocks.
func assignIDs(d Doc, blocks []catalog.Block) {
	taken := map[string]bool{}
	mark := func(b catalog.Block) { taken[b.BlockID()] = true }
	for _, t := range d.Tabs {
		walk(t.Blocks, mark)
	}
	walk(blocks, mark)
	n := 1
	walk(blocks, func(b catalog.Block) {
		if b.BlockID() != "" {
			return
		}
		for taken[fmt.Sprintf("b%d", n)] {
			n++
		}
		id := fmt.Sprintf("b%d", n)
		b.SetBlockID(id)
		taken[id] = true
	})
}

func insertTab(tabs []Tab, tab Tab, position int) []Tab {
	if position < 0 || position > len(tabs) {
		return append(tabs, tab)
	}
	out := make([]Tab, 0, len(tabs)+1)
	out = append(out, tabs[:position]...)
	out = append(out, tab)
	out = append(out, tabs[position:]...)
	return out
}

func insertBlock(blocks []catalog.Block, block catalog.Block, position int) []catalog.Block {
	if position < 0 || position > len(blocks) {
		return append(blocks, block)
	}
	out := make([]catalog.Block, 0, len(blocks)+1)
	out = append(out, blocks[:position]...)
	out = append(out, block)
	out = append(out, blocks[position:]...)
	return out
}

// CheckBlocks validates blocks shown outside the doc (an agent's answer in
// the chat) as a tab's are, against the current base, giving blocks
// without an id one first. Paths start at `blocks[i]`. Sources is the
// excerpt lines the blocks need, keyed as Snapshot.Sources is.
func (s *Store) CheckBlocks(blocks []catalog.Block) (catalog.Issues, map[string][]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current() == nil {
		return nil, nil, ErrNoBase
	}
	assignIDs(Doc{}, blocks)
	found, sources := s.check([]Tab{{ID: "chat", Title: "chat", Blocks: blocks}})
	issues := catalog.Issues{}
	for _, f := range found {
		issues = append(issues, catalog.Issue{Path: strings.TrimPrefix(f.Path, "tabs[0]."), Message: f.Message, Block: f.Block})
	}
	return issues, sources, nil
}
