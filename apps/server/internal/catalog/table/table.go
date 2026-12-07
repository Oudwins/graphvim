// Package table is the "table" block: a simple grid of markdown cells.
package table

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
	Columns []string   `json:"columns"`
	Rows    [][]string `json:"rows"`
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "table"}, Columns: []string{}, Rows: [][]string{}}
}

var Schema = z.Struct(z.Shape{
	"columns": z.Slice(z.String().Required().Min(1)).Required().Min(1),
	"rows":    z.Slice(z.Slice(z.String())).Required().Min(1),
})

func check(b catalog.Block, _ *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	var issues catalog.Issues
	n := len(block.Columns)
	for i, row := range block.Rows {
		if len(row) != n {
			issues = append(issues, catalog.Issue{
				Path:    fmt.Sprintf("rows[%d]", i),
				Message: fmt.Sprintf("row has %d cells; columns has %d", len(row), n),
			})
		}
	}
	return issues
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "table",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
