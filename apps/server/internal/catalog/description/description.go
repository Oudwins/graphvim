// Package description is the "description" block: the PR's description as
// GitHub renders it. It has no fields; the text lives on the pr.
package description

import (
	_ "embed"
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

//go:embed guide.md
var guide string

type Block struct {
	catalog.BlockMeta
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "description"}}
}

var Schema = z.Struct(z.Shape{})

func init() {
	catalog.Register(&catalog.Entry{
		Type:    "description",
		Guide:   guide,
		Schema:  Schema,
		GoType:  reflect.TypeOf(Block{}),
		NewFunc: New,
	})
}
