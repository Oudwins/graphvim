// Package interfaces is the "interfaces" block: a graph of the PR's
// contracts (stored shapes, wire shapes, cross-feature APIs). Extends the
// graph shape with tier, previousSignature and resolved type definitions.
package interfaces

import (
	_ "embed"
	"fmt"
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog/graph"
)

//go:embed guide.md
var guide string

var Tiers = []string{"stored-or-wire", "cross-feature"}

type TypeRef struct {
	ID       string   `json:"id" zog:"id"`
	Expanded []string `json:"expanded"`
}

// Node is a graph.Node plus interfaces-only fields.
type Node struct {
	ID                string        `json:"id" zog:"id"`
	Label             string        `json:"label"`
	Kind              string        `json:"kind,omitempty"`
	Group             string        `json:"group,omitempty"`
	Changed           string        `json:"changed"`
	Description       string        `json:"description"`
	Signature         string        `json:"signature,omitempty"`
	PreviousSignature string        `json:"previousSignature,omitempty"`
	Pseudocode        []string      `json:"pseudocode"`
	Refs              []catalog.Ref `json:"refs"`
	Tier              string        `json:"tier"`
	Types             []TypeRef     `json:"types"`
}

type TypeSource struct {
	Path string       `json:"path"`
	Line int          `json:"line"`
	Side catalog.Side `json:"side"`
}

type Field struct {
	Name string `json:"name"`
	Type string `json:"type"`
	Ref  string `json:"ref,omitempty"`
}

type TypeShape struct {
	Type   string  `json:"type,omitempty"`
	Fields []Field `json:"fields"`
}

type TypeDefinition struct {
	ID       string     `json:"id" zog:"id"`
	Name     string     `json:"name"`
	Source   TypeSource `json:"source"`
	Inline   bool       `json:"inline"`
	Type     string     `json:"type,omitempty"`
	Fields   []Field    `json:"fields"`
	Previous *TypeShape `json:"previous,omitempty"`
}

// UnmarshalJSON defaults Inline to true when the field is absent.
func (t *TypeDefinition) UnmarshalJSON(data []byte) error {
	type plain TypeDefinition
	v := plain{Inline: true}
	if err := catalog.DecodeStrict(data, &v); err != nil {
		return err
	}
	*t = TypeDefinition(v)
	return nil
}

type Block struct {
	catalog.BlockMeta
	Summary string           `json:"summary,omitempty"`
	Nodes   []Node           `json:"nodes"`
	Edges   []graph.Edge     `json:"edges"`
	Types   []TypeDefinition `json:"types"`
}

func New() catalog.Block {
	return &Block{
		BlockMeta: catalog.BlockMeta{Type: "interfaces"},
		Nodes:     []Node{},
		Edges:     []graph.Edge{},
		Types:     []TypeDefinition{},
	}
}

// nodeShape is graph's node shape plus the interfaces-only fields.
var nodeShape = func() z.Shape {
	s := graph.NodeShape()
	s["previousSignature"] = z.String()
	s["tier"] = z.String().OneOf(Tiers).Required()
	s["types"] = z.Slice(z.Struct(z.Shape{
		"ID":       catalog.TextSchema(), // Zog maps keys to fields by upper-casing the first letter only; see zog:"id"
		"expanded": z.Slice(z.String().Required().Min(1)),
	}))
	return s
}()

var fieldShape = z.Shape{
	"name": catalog.TextSchema(),
	"type": catalog.TextSchema(),
	"ref":  z.String(),
}

var typeShapeShape = z.Shape{
	"type":   z.String(),
	"fields": z.Slice(z.Struct(fieldShape)),
}

var typeDefinitionSchema = z.Struct(z.Shape{
	"ID":   catalog.TextSchema(), // Zog maps keys to fields by upper-casing the first letter only; see zog:"id"
	"name": catalog.TextSchema(),
	"source": z.Struct(z.Shape{
		"path": catalog.TextSchema(),
		"line": z.Int().Required().GT(0),
		"side": catalog.SideSchema(),
	}),
	// No Zog Default(true): on Validate it would overwrite an explicit
	// false (Go zero value). UnmarshalJSON defaults Inline to true instead.
	"inline":   z.Bool(),
	"type":     z.String(),
	"fields":   z.Slice(z.Struct(fieldShape)),
	"previous": z.Ptr(z.Struct(typeShapeShape)),
})

var Schema = z.Struct(z.Shape{
	"summary": catalog.OptionalMarkdown(),
	"nodes":   z.Slice(z.Struct(nodeShape)).Required().Min(1),
	"edges":   z.Slice(graph.EdgeSchema),
	"types":   z.Slice(typeDefinitionSchema),
})

func check(b catalog.Block, cc *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	var issues catalog.Issues

	nodes := make([]graph.Node, len(block.Nodes))
	for i, n := range block.Nodes {
		nodes[i] = graph.Node{
			ID:          n.ID,
			Label:       n.Label,
			Kind:        n.Kind,
			Group:       n.Group,
			Changed:     n.Changed,
			Description: n.Description,
			Signature:   n.Signature,
			Pseudocode:  n.Pseudocode,
			Refs:        n.Refs,
		}
	}
	issues = append(issues, graph.CheckNodesEdges(nodes, block.Edges, cc)...)

	typeIDs := map[string]bool{}
	for i, t := range block.Types {
		if typeIDs[t.ID] {
			issues = append(issues, catalog.Issue{Path: fmt.Sprintf("types[%d].id", i), Message: fmt.Sprintf("duplicate type id %s", t.ID)})
		}
		typeIDs[t.ID] = true
		shapes := []struct {
			path   string
			ty     string
			fields []Field
		}{
			{fmt.Sprintf("types[%d]", i), t.Type, t.Fields},
		}
		if t.Previous != nil {
			shapes = append(shapes, struct {
				path   string
				ty     string
				fields []Field
			}{fmt.Sprintf("types[%d].previous", i), t.Previous.Type, t.Previous.Fields})
		}
		for _, s := range shapes {
			if (s.ty != "") == (len(s.fields) > 0) {
				issues = append(issues, catalog.Issue{Path: s.path, Message: fmt.Sprintf("%s: provide either a resolved type or object fields", t.ID)})
			}
		}
		if iss := catalog.CheckTypeSource(cc, fmt.Sprintf("types[%d].source", i), t.Source.Side, t.Source.Path, t.Source.Line); iss != nil {
			issues = append(issues, *iss)
		}
	}
	for i, t := range block.Types {
		for j, f := range t.Fields {
			if f.Ref != "" && !typeIDs[f.Ref] {
				issues = append(issues, catalog.Issue{Path: fmt.Sprintf("types[%d].fields[%d].ref", i, j), Message: fmt.Sprintf("%s.%s: unknown type %s", t.ID, f.Name, f.Ref)})
			}
		}
		if t.Previous != nil {
			for j, f := range t.Previous.Fields {
				if f.Ref != "" && !typeIDs[f.Ref] {
					issues = append(issues, catalog.Issue{Path: fmt.Sprintf("types[%d].previous.fields[%d].ref", i, j), Message: fmt.Sprintf("%s.%s: unknown type %s", t.ID, f.Name, f.Ref)})
				}
			}
		}
	}
	for i, n := range block.Nodes {
		for j, r := range n.Types {
			if !typeIDs[r.ID] {
				issues = append(issues, catalog.Issue{Path: fmt.Sprintf("nodes[%d].types[%d].id", i, j), Message: fmt.Sprintf("%s: unknown type %s", n.ID, r.ID)})
			}
		}
	}
	return issues
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "interfaces",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
