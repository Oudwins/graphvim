// Package pseudocode is the "pseudocode" block: backend logic as a short
// pseudocode script per section, with the hunks the section covers.
package pseudocode

import (
	_ "embed"
	"fmt"
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

//go:embed guide.md
var guide string

type Section struct {
	Title      string   `json:"title"`
	Why        string   `json:"why"`
	Pseudocode []string `json:"pseudocode"`
	Hunks      []string `json:"hunks"`
}

type Block struct {
	catalog.BlockMeta
	Sections []Section `json:"sections"`
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "pseudocode"}, Sections: []Section{}}
}

var Schema = z.Struct(z.Shape{
	"sections": z.Slice(z.Struct(z.Shape{
		"title":      catalog.TextSchema(),
		"why":        catalog.MarkdownSchema(),
		"pseudocode": z.Slice(z.String().Required().Min(1)).Required().Min(1),
		"hunks":      z.Slice(catalog.HunkIDSchema()).Required().Min(1),
	})).Required().Min(1),
})

func check(b catalog.Block, cc *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	var issues catalog.Issues
	if cc == nil || cc.Hunks == nil {
		return issues
	}
	for i, s := range block.Sections {
		for j, id := range s.Hunks {
			if _, ok := cc.Hunks[id]; !ok {
				issues = append(issues, catalog.Issue{
					Path:    fmt.Sprintf("sections[%d].hunks[%d]", i, j),
					Message: fmt.Sprintf("unknown hunk %s", id),
				})
			}
		}
	}
	return issues
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "pseudocode",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
