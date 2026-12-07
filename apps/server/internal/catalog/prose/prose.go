// Package prose is the "prose" block: a single markdown field.
package prose

import (
	_ "embed"
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

//go:embed guide.md
var guide string

// Block is a markdown prose section.
type Block struct {
	catalog.BlockMeta
	Markdown string `json:"markdown"`
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "prose"}}
}

var Schema = z.Struct(z.Shape{
	"markdown": catalog.MarkdownSchema(),
})

func init() {
	catalog.Register(&catalog.Entry{
		Type:    "prose",
		Guide:   guide,
		Schema:  Schema,
		GoType:  reflect.TypeOf(Block{}),
		NewFunc: New,
	})
}
