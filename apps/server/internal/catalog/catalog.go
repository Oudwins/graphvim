// Package catalog is the registry of block types. Each block type lives in its
// own subpackage with a Zog schema and an authoring guide; the subpackage
// registers itself in init() and is wired into the binary through the
// catalog/all blank-import package.
package catalog

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"sort"
	"strings"
	"sync"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/git"
)

// BlockMeta is embedded in every concrete block struct to carry the envelope.
type BlockMeta struct {
	ID   string `json:"id"`
	Type string `json:"type"`
}

func (m BlockMeta) BlockID() string          { return m.ID }
func (m BlockMeta) BlockType() string        { return m.Type }
func (m *BlockMeta) SetBlockID(id string)    { m.ID = id }
func (m *BlockMeta) SetBlockType(typ string) { m.Type = typ }

// Block is a validated block. Concrete types live in catalog subpackages.
type Block interface {
	BlockID() string
	BlockType() string
	SetBlockID(string)
	SetBlockType(string)
}

// Container is implemented by blocks that hold other blocks (section). The
// children live under the block's `blocks` JSON field; ChildBlocks returns a
// pointer to that slice so the doc store can insert and remove in place.
type Container interface {
	Block
	ChildBlocks() *[]Block
}

// Children returns the child slice of a container block, or nil.
func Children(b Block) *[]Block {
	if c, ok := b.(Container); ok {
		return c.ChildBlocks()
	}
	return nil
}

// Side selects which commit a code reference is read against. Kept as a
// plain string so Go struct fields match the Zog shape; the constants
// below are the only two valid values.
type Side = string

const (
	SideHead = "head"
	SideBase = "base"
)

// CheckContext is handed to a block's cross-field check. It exposes the base
// so refs and excerpts can be verified against the actual diff.
type CheckContext struct {
	// Hunks is indexed by hunk id. nil when no base is available.
	Hunks map[string]*git.Hunk
	// Files is the base's changed files indexed by path. nil when no base
	// is available.
	Files map[string]*git.File
	// Source reads a file's full line slice. nil skips excerpt range checks.
	Source SourceFunc
	// Captures receives any excerpt ranges the block uses; the doc store
	// turns them into the Snapshot's sources table.
	Captures []Capture
}

// SourceFunc reads the file's full line slice at head or base.
type SourceFunc func(side Side, path string) ([]string, error)

// Capture records a file range the block references, for the snapshot.
type Capture struct {
	Side  Side     `json:"side"`
	Path  string   `json:"path"`
	Start int      `json:"start"`
	End   int      `json:"end"`
	Lines []string `json:"lines"`
}

// CheckHunkRef verifies a {hunk, lines} reference against the base: the
// hunk exists, and both ends of lines are lines of the hunk on one side.
// That is the new side, or, when no new-side line falls in the range, the
// old side with both ends on removed lines (removed code), which is how the
// page picks the lines it shows.
func CheckHunkRef(cc *CheckContext, path, hunkID string, lines []int) *Issue {
	if len(lines) != 0 && len(lines) != 2 {
		return &Issue{Path: path, Message: "lines must be [start, end]"}
	}
	if len(lines) == 2 && lines[0] > lines[1] {
		return &Issue{Path: path, Message: fmt.Sprintf("lines %d-%d: start is after end", lines[0], lines[1])}
	}
	if cc == nil || cc.Hunks == nil {
		return nil
	}
	h, ok := cc.Hunks[hunkID]
	if !ok {
		return &Issue{Path: path, Message: fmt.Sprintf("unknown hunk %s", hunkID)}
	}
	if len(lines) == 0 {
		return nil
	}
	start, end := lines[0], lines[1]
	newSide, oldRemoved := map[int]bool{}, map[int]bool{}
	inRange := false
	for _, l := range h.Lines {
		if l.N != nil {
			newSide[*l.N] = true
			inRange = inRange || *l.N >= start && *l.N <= end
		}
		if l.O != nil && l.T == "-" {
			oldRemoved[*l.O] = true
		}
	}
	if newSide[start] && newSide[end] || !inRange && oldRemoved[start] && oldRemoved[end] {
		return nil
	}
	return &Issue{Path: path, Message: fmt.Sprintf("lines %d-%d are not in %s (%s): both ends must be new-file lines of the hunk, or old-file lines of code it removes", start, end, hunkID, h.Header)}
}

// CheckCode verifies one Code entry: exactly one of hunk or path, then the
// hunk ref or the excerpt.
func CheckCode(cc *CheckContext, path string, c Code) Issues {
	var issues Issues
	if c.IsRef() == c.IsExcerpt() {
		issues = append(issues, Issue{Path: path, Message: "set either hunk or path, not both"})
		return issues
	}
	if c.IsRef() {
		if iss := CheckHunkRef(cc, path, c.Hunk, c.Lines); iss != nil {
			issues = append(issues, *iss)
		}
		return issues
	}
	if len(c.Lines) != 2 {
		issues = append(issues, Issue{Path: path, Message: "excerpt lines must be [start, end]"})
		return issues
	}
	if iss := CheckExcerpt(cc, path, c.Side, c.Path, [2]int{c.Lines[0], c.Lines[1]}); iss != nil {
		issues = append(issues, *iss)
	}
	return issues
}

// CheckExcerpt verifies an excerpt {path, lines, side} against the Source and
// records a capture when valid.
func CheckExcerpt(cc *CheckContext, p string, side Side, path string, lines [2]int) *Issue {
	start, end := lines[0], lines[1]
	if start < 1 || end < start {
		return &Issue{Path: p, Message: fmt.Sprintf("lines %d-%d: want 1 <= start <= end", start, end)}
	}
	if cc == nil || cc.Source == nil {
		return nil
	}
	if side == "" {
		side = SideHead
	}
	text, err := cc.Source(side, path)
	if err != nil {
		return readIssue(p, side, path, err)
	}
	if end > len(text) {
		return &Issue{Path: p, Message: fmt.Sprintf("%s %s:%d-%d does not exist (file has %d lines)", side, path, start, end, len(text))}
	}
	cc.Captures = append(cc.Captures, Capture{
		Side:  side,
		Path:  path,
		Start: start,
		End:   end,
		Lines: append([]string(nil), text[start-1:end]...),
	})
	return nil
}

// readIssue is the issue for a source that could not be read: a path the
// commit lacks in the author's terms, anything else with the reason.
func readIssue(p string, side Side, path string, err error) *Issue {
	if errors.Is(err, git.ErrNoPath) {
		return &Issue{Path: p, Message: fmt.Sprintf("%s %s", side, err)}
	}
	return &Issue{Path: p, Message: fmt.Sprintf("read %s %s: %s", side, path, err.Error())}
}

// CheckTypeSource verifies a {path, line, side} source exists.
func CheckTypeSource(cc *CheckContext, p string, side Side, path string, line int) *Issue {
	if cc == nil || cc.Source == nil {
		return nil
	}
	if side == "" {
		side = SideHead
	}
	text, err := cc.Source(side, path)
	if err != nil {
		return readIssue(p, side, path, err)
	}
	if line < 1 || line > len(text) {
		return &Issue{Path: p, Message: fmt.Sprintf("%s %s:%d does not exist (file has %d lines)", side, path, line, len(text))}
	}
	return nil
}

// Issue is one validation error. Path pinpoints the offending node relative
// to whatever was validated (a block, or the whole doc for doc.Store). Block
// is the id of the innermost block the issue belongs to ("" for tab-level
// issues); for nested blocks it is the child's id, not the section's.
type Issue struct {
	Path    string `json:"path"`
	Message string `json:"message"`
	Block   string `json:"block"`
}

func (i Issue) Error() string {
	if i.Path == "" {
		return i.Message
	}
	return i.Path + ": " + i.Message
}

// Issues is a list of validation errors.
type Issues []Issue

func (is Issues) Error() string {
	if len(is) == 0 {
		return ""
	}
	out := ""
	for i, e := range is {
		if i > 0 {
			out += "\n"
		}
		out += e.Error()
	}
	return out
}

// Entry describes one block type. Schema is the root Zog struct for the
// block's body (envelope id and type live outside it).
type Entry struct {
	Type   string
	Guide  string
	Schema *z.StructSchema
	// GoType is the reflect.Type of the concrete block struct (not a pointer).
	GoType reflect.Type
	// NewFunc returns a new zero value of the concrete block, as a Block.
	NewFunc func() Block
	// CheckFunc runs cross-field and ref checks after the Zog schema passes.
	CheckFunc func(Block, *CheckContext) Issues
}

var (
	mu      sync.RWMutex
	entries = map[string]*Entry{}
)

// Register adds an entry. Call from init() in the block's subpackage.
func Register(e *Entry) {
	if e.Type == "" {
		panic("catalog: Register called without Type")
	}
	mu.Lock()
	defer mu.Unlock()
	if _, exists := entries[e.Type]; exists {
		panic("catalog: duplicate registration for " + e.Type)
	}
	entries[e.Type] = e
}

// Get returns the entry for a block type, or nil.
func Get(typ string) *Entry {
	mu.RLock()
	defer mu.RUnlock()
	return entries[typ]
}

// Types returns every registered block type, sorted.
func Types() []string {
	mu.RLock()
	defer mu.RUnlock()
	out := make([]string, 0, len(entries))
	for k := range entries {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// All returns every entry, sorted by Type.
func All() []*Entry {
	names := Types()
	out := make([]*Entry, 0, len(names))
	for _, n := range names {
		out = append(out, entries[n])
	}
	return out
}

// UnmarshalBlock decodes one authored block from raw JSON, dispatching on its
// type field. The returned block's ID and Type are set from the envelope.
// Unknown fields are rejected, so a misspelt field is an error, and
// nil slices and maps are replaced with empty ones (see Normalize).
func UnmarshalBlock(raw json.RawMessage) (Block, Issues) {
	var env BlockMeta
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, Issues{{Message: "invalid block json: " + err.Error()}}
	}
	if env.Type == "" {
		return nil, Issues{{Message: "missing type"}}
	}
	entry := Get(env.Type)
	if entry == nil {
		return nil, Issues{{Message: fmt.Sprintf("unknown block type %q", env.Type)}}
	}
	b := entry.NewFunc()
	if err := DecodeStrict(raw, b); err != nil {
		// Containers report their children's decode issues with paths.
		var nested Issues
		if errors.As(err, &nested) {
			return nil, nested
		}
		return nil, Issues{{Message: "invalid block json: " + err.Error()}}
	}
	b.SetBlockID(env.ID)
	b.SetBlockType(env.Type)
	Normalize(b)
	return b, nil
}

// DecodeStrict unmarshals data into v, rejecting unknown fields.
func DecodeStrict(data []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	return dec.Decode(v)
}

// Normalize replaces every nil slice and nil map reachable from v (a
// pointer) with an empty one, so encoding/json never writes `null` where
// the generated TS says array or record. Fields tagged omitempty are left
// alone: they are omitted either way and typed optional. Values stored
// inside maps are only filled one level deep (map values are not
// addressable); no current type nests further than that.
func Normalize(v any) {
	normalize(reflect.ValueOf(v))
}

func normalize(v reflect.Value) {
	switch v.Kind() {
	case reflect.Pointer, reflect.Interface:
		if !v.IsNil() {
			normalize(v.Elem())
		}
	case reflect.Struct:
		t := v.Type()
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			if !f.IsExported() {
				continue
			}
			tag := f.Tag.Get("json")
			if tag == "-" {
				continue
			}
			fv := v.Field(i)
			if _, opts, _ := strings.Cut(tag, ","); !strings.Contains(","+opts+",", ",omitempty,") {
				fillNil(fv)
			}
			normalize(fv)
		}
	case reflect.Slice, reflect.Array:
		for i := 0; i < v.Len(); i++ {
			fillNil(v.Index(i))
			normalize(v.Index(i))
		}
	case reflect.Map:
		for _, k := range v.MapKeys() {
			e := v.MapIndex(k)
			switch {
			case e.Kind() == reflect.Slice && e.IsNil():
				v.SetMapIndex(k, reflect.MakeSlice(e.Type(), 0, 0))
			case e.Kind() == reflect.Map && e.IsNil():
				v.SetMapIndex(k, reflect.MakeMap(e.Type()))
			}
		}
	}
}

func fillNil(v reflect.Value) {
	if !v.CanSet() {
		return
	}
	switch {
	case v.Kind() == reflect.Slice && v.IsNil():
		v.Set(reflect.MakeSlice(v.Type(), 0, 0))
	case v.Kind() == reflect.Map && v.IsNil():
		v.Set(reflect.MakeMap(v.Type()))
	}
}

// UnmarshalBlocks decodes a slice of blocks. Shared by Tab and the section
// container block so the dispatcher lives in one place.
func UnmarshalBlocks(raw []json.RawMessage) ([]Block, Issues) {
	out := make([]Block, 0, len(raw))
	var issues Issues
	for i, r := range raw {
		b, iss := UnmarshalBlock(r)
		if len(iss) > 0 {
			for _, e := range iss {
				e.Path = fmt.Sprintf("[%d]", i) + prefixDot(e.Path)
				issues = append(issues, e)
			}
			continue
		}
		out = append(out, b)
	}
	return out, issues
}

func prefixDot(p string) string {
	if p == "" || strings.HasPrefix(p, "[") {
		return p
	}
	return "." + p
}

// Validate runs the Zog schema and the cross-field check on an in-memory
// block, then recurses into a container's children (paths `blocks[i]...`).
// Every returned issue has Block set to the id of the block it belongs to.
func Validate(b Block, cc *CheckContext) Issues {
	entry := Get(b.BlockType())
	if entry == nil {
		return Issues{{Message: fmt.Sprintf("unknown block type %q", b.BlockType()), Block: b.BlockID()}}
	}
	var out Issues
	if list := entry.Schema.Validate(b); len(list) > 0 {
		for _, iss := range list {
			out = append(out, Issue{Path: pathFromZog(iss.Path), Message: iss.Message})
		}
		// Zog walks struct shapes in map order; sort for stable output.
		sort.SliceStable(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	}
	if entry.CheckFunc != nil {
		out = append(out, entry.CheckFunc(b, cc)...)
	}
	for i := range out {
		out[i].Block = b.BlockID()
	}
	if children := Children(b); children != nil {
		for i, child := range *children {
			for _, iss := range Validate(child, cc) {
				iss.Path = fmt.Sprintf("blocks[%d]", i) + prefixDot(iss.Path)
				out = append(out, iss)
			}
		}
	}
	return out
}

func pathFromZog(p []string) string {
	out := ""
	for _, seg := range p {
		if seg == "$" {
			continue
		}
		if strings.HasPrefix(seg, "[") {
			out += seg
			continue
		}
		if out != "" {
			out += "."
		}
		out += seg
	}
	return out
}
