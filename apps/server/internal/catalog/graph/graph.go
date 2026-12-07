// Package graph is the "graph" block: a graph of the parts the PR touches
// and how they connect, so the reviewer sees where the change sits before
// reading code.
package graph

import (
	_ "embed"
	"fmt"
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

//go:embed guide.md
var guide string

type Node struct {
	ID          string        `json:"id" zog:"id"`
	Label       string        `json:"label"`
	Kind        string        `json:"kind,omitempty"`
	Group       string        `json:"group,omitempty"`
	Changed     string        `json:"changed"`
	Description string        `json:"description"`
	Signature   string        `json:"signature,omitempty"`
	Pseudocode  []string      `json:"pseudocode"`
	Refs        []catalog.Ref `json:"refs"`
}

type Edge struct {
	From  string `json:"from"`
	To    string `json:"to"`
	Label string `json:"label,omitempty"`
}

type Block struct {
	catalog.BlockMeta
	Summary string `json:"summary,omitempty"`
	Nodes   []Node `json:"nodes"`
	Edges   []Edge `json:"edges"`
}

func New() catalog.Block {
	return &Block{
		BlockMeta: catalog.BlockMeta{Type: "graph"},
		Nodes:     []Node{},
		Edges:     []Edge{},
	}
}

// NodeShape is the Zog shape of one graph node; reused by "interfaces".
func NodeShape() z.Shape {
	return z.Shape{
		"ID":          catalog.TextSchema(), // Zog maps keys to fields by upper-casing the first letter only; see zog:"id"
		"label":       catalog.TextSchema(),
		"kind":        z.String(),
		"group":       z.String(),
		"changed":     catalog.ChangedSchema(),
		"description": catalog.MarkdownSchema(),
		"signature":   z.String(),
		"pseudocode":  z.Slice(z.String().Required().Min(1)),
		"refs":        z.Slice(catalog.RefSchema()),
	}
}

var EdgeSchema = z.Struct(z.Shape{
	"from":  catalog.TextSchema(),
	"to":    catalog.TextSchema(),
	"label": z.String(),
})

var Schema = z.Struct(z.Shape{
	"summary": catalog.OptionalMarkdown(),
	"nodes":   z.Slice(z.Struct(NodeShape())).Required().Min(1),
	"edges":   z.Slice(EdgeSchema),
})

func check(b catalog.Block, cc *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	return CheckNodesEdges(block.Nodes, block.Edges, cc)
}

// CheckNodesEdges enforces: unique node ids, edges pointing at known nodes,
// and refs against known hunks. Shared with interfaces.
func CheckNodesEdges(nodes []Node, edges []Edge, cc *catalog.CheckContext) catalog.Issues {
	var issues catalog.Issues
	ids := map[string]bool{}
	for i, n := range nodes {
		if ids[n.ID] {
			issues = append(issues, catalog.Issue{Path: fmt.Sprintf("nodes[%d].id", i), Message: fmt.Sprintf("duplicate node id %s", n.ID)})
		}
		ids[n.ID] = true
		for j, r := range n.Refs {
			if iss := catalog.CheckHunkRef(cc, fmt.Sprintf("nodes[%d].refs[%d]", i, j), r.Hunk, r.Lines); iss != nil {
				issues = append(issues, *iss)
			}
		}
	}
	for i, e := range edges {
		if !ids[e.From] {
			issues = append(issues, catalog.Issue{Path: fmt.Sprintf("edges[%d].from", i), Message: fmt.Sprintf("edge refers to unknown node %s", e.From)})
		}
		if !ids[e.To] {
			issues = append(issues, catalog.Issue{Path: fmt.Sprintf("edges[%d].to", i), Message: fmt.Sprintf("edge refers to unknown node %s", e.To)})
		}
	}
	return issues
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "graph",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
