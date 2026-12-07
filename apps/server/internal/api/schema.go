package api

import (
	"encoding/json"
	"fmt"
	"maps"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

// schemaURL is where the JSON Schemas of the files an agent writes are
// published: schemas/ at the repo root, written by `pnpm gen`. An editor
// reads a file's "$schema" key and fetches its schema from there.
const schemaURL = "https://raw.githubusercontent.com/Oudwins/graphvim/master/schemas/"

const draft = "https://json-schema.org/draft/2020-12/schema"

// FileSchema is the JSON Schema of one kind of file an agent writes. The
// file's "$schema" key must be ID: the server rejects the file otherwise.
type FileSchema struct {
	// Name is the CLI's name for it (`graphvim schema <name>`).
	Name string
	// File is its file name under schemas/.
	File  string
	ID    string
	build func(id string) (map[string]any, error)
}

// Schema builds the JSON Schema from the catalog's Zog schemas.
func (f FileSchema) Schema() (map[string]any, error) { return f.build(f.ID) }

var (
	TabSchema   = newFileSchema("tab", buildTabSchema)
	BlockSchema = newFileSchema("block", buildBlockSchema)
)

// FileSchemas lists every file schema, in the order the CLI prints them.
var FileSchemas = []FileSchema{TabSchema, BlockSchema}

func newFileSchema(name string, build func(id string) (map[string]any, error)) FileSchema {
	file := name + ".v1.json"
	return FileSchema{Name: name, File: file, ID: schemaURL + file, build: build}
}

// checkSchema rejects a body whose "$schema" is not the file schema's ID.
func checkSchema(got string, want FileSchema) error {
	switch got {
	case want.ID:
		return nil
	case "":
		return catalog.Issues{{Path: "$schema", Message: fmt.Sprintf("missing; set it to %q", want.ID)}}
	}
	return catalog.Issues{{Path: "$schema", Message: fmt.Sprintf("is %q; a %s file needs %q", got, want.Name, want.ID)}}
}

// blockDefs returns each block type's schema by type, without the draft
// key Zog puts on a root schema, and a oneOf of references to them.
func blockDefs() (map[string]any, map[string]any, error) {
	defs := map[string]any{}
	var refs []any
	for _, e := range catalog.All() {
		s, err := e.JSONSchema()
		if err != nil {
			return nil, nil, fmt.Errorf("%s: %w", e.Type, err)
		}
		delete(s, "$schema")
		defs[e.Type] = s
		refs = append(refs, map[string]any{"$ref": "#/$defs/" + e.Type})
	}
	return defs, map[string]any{"oneOf": refs}, nil
}

func buildTabSchema(id string) (map[string]any, error) {
	defs, block, err := blockDefs()
	if err != nil {
		return nil, err
	}
	defs["block"] = block
	return map[string]any{
		"$schema":              draft,
		"$id":                  id,
		"title":                "graphvim tab",
		"description":          "A tab, as `graphvim tab put <pr> <file>` takes it.",
		"type":                 "object",
		"additionalProperties": false,
		"required":             []any{"$schema", "id", "title", "blocks"},
		"properties": map[string]any{
			"$schema":  map[string]any{"const": id},
			"id":       map[string]any{"type": "string", "minLength": 1},
			"title":    map[string]any{"type": "string", "minLength": 1},
			"blocks":   map[string]any{"type": "array", "items": map[string]any{"$ref": "#/$defs/block"}},
			"position": map[string]any{"type": "integer", "description": "Index among the written tabs. Left out, a replaced tab stays put and a new one goes last."},
			"stale":    map[string]any{"type": "boolean", "description": "Printed by `graphvim show --tab`; ignored, since a put tab is never stale."},
		},
		"$defs": defs,
	}, nil
}

// buildBlockSchema is one block as `graphvim block put` takes it: any block
// type, with the "$schema" key. Block schemas forbid unknown keys, so each
// type's schema gets "$schema" added rather than referenced from a wrapper.
func buildBlockSchema(id string) (map[string]any, error) {
	defs, block, err := blockDefs()
	if err != nil {
		return nil, err
	}
	for typ, d := range defs {
		s := maps.Clone(d.(map[string]any))
		props := maps.Clone(s["properties"].(map[string]any))
		props["$schema"] = map[string]any{"const": id}
		s["properties"] = props
		s["required"] = append([]any{"$schema"}, s["required"].([]any)...)
		defs[typ] = s
	}
	out := map[string]any{
		"$schema":     draft,
		"$id":         id,
		"title":       "graphvim block",
		"description": "One block, as `graphvim block put <pr> <tab> <file>` takes it.",
		"$defs":       defs,
	}
	maps.Copy(out, block)
	return out, nil
}

// MarshalFileSchema is the schema as written under schemas/ and printed by
// the CLI: indented, keys sorted, with a trailing newline.
func MarshalFileSchema(f FileSchema) ([]byte, error) {
	s, err := f.Schema()
	if err != nil {
		return nil, err
	}
	out, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(out, '\n'), nil
}
