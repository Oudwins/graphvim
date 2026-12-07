// Package findings is the "findings" block: one list of concerns with
// severity, used for code smells, performance and risks.
package findings

import (
	_ "embed"
	"fmt"
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

//go:embed guide.md
var guide string

type Item struct {
	Title    string        `json:"title"`
	Kind     string        `json:"kind,omitempty"`
	Severity string        `json:"severity"`
	Note     string        `json:"note"`
	Refs     []catalog.Ref `json:"refs"`
}

type Block struct {
	catalog.BlockMeta
	Summary string `json:"summary,omitempty"`
	Items   []Item `json:"items"`
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "findings"}, Items: []Item{}}
}

var Schema = z.Struct(z.Shape{
	"summary": catalog.OptionalMarkdown(),
	"items": z.Slice(z.Struct(z.Shape{
		"title":    catalog.TextSchema(),
		"kind":     z.String(),
		"severity": catalog.SeveritySchema(),
		"note":     catalog.MarkdownSchema(),
		"refs":     z.Slice(catalog.RefSchema()),
	})).Required().Min(1),
})

func check(b catalog.Block, cc *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	var issues catalog.Issues
	for i, item := range block.Items {
		for j, r := range item.Refs {
			if iss := catalog.CheckHunkRef(cc, fmt.Sprintf("items[%d].refs[%d]", i, j), r.Hunk, r.Lines); iss != nil {
				issues = append(issues, *iss)
			}
		}
	}
	return issues
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "findings",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
