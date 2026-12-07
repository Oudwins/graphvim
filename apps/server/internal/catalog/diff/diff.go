// Package diff is the "diff" block: a list of hunk ids in reading order, a
// subset that start folded, and the changed files that have no hunks. The
// default Review tab has one diff block listing every hunk and every
// hunkless file.
package diff

import (
	_ "embed"
	"fmt"
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

//go:embed guide.md
var guide string

type Block struct {
	catalog.BlockMeta
	Hunks  []string `json:"hunks"`
	Folded []string `json:"folded"`
	// Files are paths of changed files with no hunks (binary changes, pure
	// renames, mode changes, empty files), shown as one row each.
	Files []string `json:"files"`
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "diff"}, Hunks: []string{}, Folded: []string{}, Files: []string{}}
}

var Schema = z.Struct(z.Shape{
	"hunks":  z.Slice(catalog.HunkIDSchema()),
	"folded": z.Slice(catalog.HunkIDSchema()),
	"files":  z.Slice(catalog.TextSchema()),
})

func check(b catalog.Block, cc *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	var issues catalog.Issues
	if len(block.Hunks) == 0 && len(block.Files) == 0 {
		issues = append(issues, catalog.Issue{Path: "hunks", Message: "a diff block needs at least one hunk or file"})
	}
	seen := map[string]bool{}
	for i, id := range block.Hunks {
		if seen[id] {
			issues = append(issues, catalog.Issue{Path: fmt.Sprintf("hunks[%d]", i), Message: fmt.Sprintf("hunk %s is placed more than once", id)})
		}
		seen[id] = true
		if cc != nil && cc.Hunks != nil {
			if _, ok := cc.Hunks[id]; !ok {
				issues = append(issues, catalog.Issue{Path: fmt.Sprintf("hunks[%d]", i), Message: fmt.Sprintf("unknown hunk %s", id)})
			}
		}
	}
	placed := seen
	for i, id := range block.Folded {
		if cc != nil && cc.Hunks != nil {
			if _, ok := cc.Hunks[id]; !ok {
				issues = append(issues, catalog.Issue{Path: fmt.Sprintf("folded[%d]", i), Message: fmt.Sprintf("unknown hunk %s", id)})
			}
		}
		if !placed[id] {
			issues = append(issues, catalog.Issue{Path: fmt.Sprintf("folded[%d]", i), Message: fmt.Sprintf("hunk %s is folded but not placed", id)})
		}
	}
	listed := map[string]bool{}
	for i, path := range block.Files {
		if listed[path] {
			issues = append(issues, catalog.Issue{Path: fmt.Sprintf("files[%d]", i), Message: fmt.Sprintf("file %s is listed more than once", path)})
		}
		listed[path] = true
		if cc == nil || cc.Files == nil {
			continue
		}
		switch f, ok := cc.Files[path]; {
		case !ok:
			issues = append(issues, catalog.Issue{Path: fmt.Sprintf("files[%d]", i), Message: fmt.Sprintf("%s is not a changed file", path)})
		case len(f.Hunks) > 0:
			issues = append(issues, catalog.Issue{Path: fmt.Sprintf("files[%d]", i), Message: fmt.Sprintf("%s has hunks; place its hunks instead", path)})
		}
	}
	return issues
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "diff",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
