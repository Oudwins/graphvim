// Package html is the "html" block: markup and scripts the author writes
// for a view no typed block can give, shown in a sandboxed frame.
package html

import (
	_ "embed"
	"fmt"
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

//go:embed guide.md
var guide string

// MaxBytes is the most markup one block may hold.
const MaxBytes = 256 * 1024

// The height a block may ask for, in CSS pixels.
const (
	MinHeight = 80
	MaxHeight = 2000
)

// Block is a custom view. Height, when set, fixes the frame's height;
// otherwise the frame follows its content.
type Block struct {
	catalog.BlockMeta
	Title  string `json:"title,omitempty"`
	Html   string `json:"html"`
	Height int    `json:"height,omitempty"`
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "html"}}
}

var Schema = z.Struct(z.Shape{
	"title":  catalog.OptionalMarkdown(),
	"html":   z.String().Required().Min(1).Max(MaxBytes),
	"height": z.Int(),
})

func check(b catalog.Block, _ *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	if block.Height != 0 && (block.Height < MinHeight || block.Height > MaxHeight) {
		return catalog.Issues{{
			Path:    "height",
			Message: fmt.Sprintf("height %d is not between %d and %d", block.Height, MinHeight, MaxHeight),
		}}
	}
	return nil
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "html",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
