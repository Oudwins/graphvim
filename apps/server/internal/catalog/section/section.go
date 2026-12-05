// Package section is the "section" block: a titled container of other
// blocks. Sections may not nest.
package section

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

//go:embed guide.md
var guide string

type Block struct {
	catalog.BlockMeta
	Title  string          `json:"title"`
	Blocks []catalog.Block `json:"blocks"`
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "section"}, Blocks: []catalog.Block{}}
}

// ChildBlocks makes section a catalog.Container.
func (b *Block) ChildBlocks() *[]catalog.Block { return &b.Blocks }

// UnmarshalJSON dispatches each inner block through the catalog. Decode
// issues come back as catalog.Issues with `blocks[i]...` paths.
func (b *Block) UnmarshalJSON(data []byte) error {
	var raw struct {
		catalog.BlockMeta
		Title  string            `json:"title"`
		Blocks []json.RawMessage `json:"blocks"`
	}
	if err := catalog.DecodeStrict(data, &raw); err != nil {
		return err
	}
	b.BlockMeta = raw.BlockMeta
	b.Title = raw.Title
	blocks, issues := catalog.UnmarshalBlocks(raw.Blocks)
	if len(issues) > 0 {
		for i := range issues {
			issues[i].Path = "blocks" + issues[i].Path
		}
		return issues
	}
	b.Blocks = blocks
	if b.Blocks == nil {
		b.Blocks = []catalog.Block{}
	}
	return nil
}

// Schema has no "blocks" key: catalog.Validate recurses into every
// catalog.Container, and z.EXPERIMENTAL_ANY only accepts *any, so
// z.Slice(z.EXPERIMENTAL_ANY()) rejects every []catalog.Block element. The
// check below requires at least one block instead, and Entry.JSONSchema
// says so.
var Schema = z.Struct(z.Shape{
	"title": catalog.TextSchema(),
})

func check(b catalog.Block, _ *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	var issues catalog.Issues
	if len(block.Blocks) == 0 {
		issues = append(issues, catalog.Issue{Path: "blocks", Message: "a section holds at least one block"})
	}
	for i, inner := range block.Blocks {
		if inner.BlockType() == "section" {
			issues = append(issues, catalog.Issue{
				Path:    fmt.Sprintf("blocks[%d]", i),
				Message: "a section cannot contain another section",
			})
		}
	}
	return issues
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "section",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
