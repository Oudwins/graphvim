// Package entities is the "entities" block: data this PR stores, passes
// around or reshapes, with field-level changes.
package entities

import (
	_ "embed"
	"fmt"
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

//go:embed guide.md
var guide string

type Field struct {
	Name         string `json:"name"`
	Type         string `json:"type"`
	PreviousType string `json:"previousType,omitempty"`
	Change       string `json:"change"`
	Note         string `json:"note,omitempty"`
}

type Entity struct {
	Name        string        `json:"name"`
	Kind        string        `json:"kind,omitempty"`
	Changed     string        `json:"changed"`
	Description string        `json:"description"`
	Fields      []Field       `json:"fields"`
	Usage       string        `json:"usage,omitempty"`
	Refs        []catalog.Ref `json:"refs"`
}

type Block struct {
	catalog.BlockMeta
	Summary  string   `json:"summary,omitempty"`
	Entities []Entity `json:"entities"`
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "entities"}, Entities: []Entity{}}
}

var Schema = z.Struct(z.Shape{
	"summary": catalog.OptionalMarkdown(),
	"entities": z.Slice(z.Struct(z.Shape{
		"name":        catalog.TextSchema(),
		"kind":        z.String(),
		"changed":     catalog.ChangedSchema(),
		"description": catalog.MarkdownSchema(),
		"fields": z.Slice(z.Struct(z.Shape{
			"name":         catalog.TextSchema(),
			"type":         catalog.TextSchema(),
			"previousType": z.String(),
			"change":       catalog.ChangedSchema(),
			"note":         z.String(),
		})),
		"usage": catalog.OptionalMarkdown(),
		"refs":  z.Slice(catalog.RefSchema()),
	})).Required().Min(1),
})

func check(b catalog.Block, cc *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	var issues catalog.Issues
	for i, e := range block.Entities {
		for j, r := range e.Refs {
			if iss := catalog.CheckHunkRef(cc, fmt.Sprintf("entities[%d].refs[%d]", i, j), r.Hunk, r.Lines); iss != nil {
				issues = append(issues, *iss)
			}
		}
	}
	return issues
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "entities",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
