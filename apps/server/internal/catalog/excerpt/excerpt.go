// Package excerpt is the "excerpt" block: a short caption around one or
// more code references (hunk refs or file excerpts).
package excerpt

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
	Caption string         `json:"caption,omitempty"`
	Code    []catalog.Code `json:"code"`
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "excerpt"}, Code: []catalog.Code{}}
}

var Schema = z.Struct(z.Shape{
	"caption": catalog.OptionalMarkdown(),
	"code":    z.Slice(catalog.CodeSchema()).Required().Min(1),
})

func check(b catalog.Block, cc *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	var issues catalog.Issues
	for j, c := range block.Code {
		issues = append(issues, catalog.CheckCode(cc, fmt.Sprintf("code[%d]", j), c)...)
	}
	return issues
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "excerpt",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
