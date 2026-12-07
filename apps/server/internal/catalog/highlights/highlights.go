// Package highlights is the "highlights" block: the code a reviewer has to
// read when they don't read the whole PR. The quick-view recipe builds its
// tab from it.
package highlights

import (
	_ "embed"
	"fmt"
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

//go:embed guide.md
var guide string

var Concerns = []string{"outside", "endpoints", "data", "security", "performance"}

// Item is one highlight: a piece of code the reviewer should check, with
// context on why.
type Item struct {
	Concern string         `json:"concern"`
	Title   string         `json:"title"`
	Note    string         `json:"note"`
	Flag    string         `json:"flag,omitempty"`
	Code    []catalog.Code `json:"code"`
}

type Block struct {
	catalog.BlockMeta
	Summary string `json:"summary,omitempty"`
	Items   []Item `json:"items"`
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "highlights"}, Items: []Item{}}
}

var Schema = z.Struct(z.Shape{
	"summary": catalog.OptionalMarkdown(),
	"items": z.Slice(z.Struct(z.Shape{
		"concern": z.String().OneOf(Concerns).Required(),
		"title":   catalog.TextSchema(),
		"note":    catalog.MarkdownSchema(),
		"flag":    catalog.OptionalMarkdown(),
		"code":    z.Slice(catalog.CodeSchema()).Required().Min(1),
	})).Required().Min(1),
})

func check(b catalog.Block, cc *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	var issues catalog.Issues
	for i, item := range block.Items {
		for j, c := range item.Code {
			base := fmt.Sprintf("items[%d].code[%d]", i, j)
			issues = append(issues, catalog.CheckCode(cc, base, c)...)
		}
	}
	return issues
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "highlights",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
