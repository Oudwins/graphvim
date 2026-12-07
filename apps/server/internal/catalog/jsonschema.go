package catalog

import (
	"encoding/json"
	"reflect"
	"strings"

	z "github.com/Oudwins/zog"
	"github.com/Oudwins/zog/pkgs/zss/jsonschema/draft2020_12"
)

// JSONSchema returns the JSON Schema (draft 2020-12) of the block as an
// author writes it, envelope included. It starts from Zog's export and
// corrects it against the Go struct, because Zog's export (v0.23):
//   - names properties after shape keys, so a key like "ID" (needed for Zog
//     to find the field) leaks instead of the JSON name "id";
//   - emits "number" for Go ints;
//   - has no length for fixed-size arrays such as [2]int;
//   - does not say additionalProperties: false, though decoding is strict;
//   - cannot describe a block's child blocks (section has no "blocks" key
//     in its Zog schema; at least one is required) nor the id/type
//     envelope, which live outside it.
func (e *Entry) JSONSchema() (map[string]any, error) {
	out, err := draft2020_12.FromZSS(z.EXPERIMENTAL_TO_ZSS[any](e.Schema))
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	var s map[string]any
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, err
	}
	fixSchema(s, e.GoType)
	props, _ := s["properties"].(map[string]any)
	if props == nil {
		props = map[string]any{}
		s["properties"] = props
	}
	props["id"] = map[string]any{"type": "string", "description": "Block id, unique in the doc. Generated when left out."}
	props["type"] = map[string]any{"const": e.Type}
	req, _ := s["required"].([]any)
	s["required"] = append([]any{"type"}, req...)
	if f, ok := e.GoType.FieldByName("Blocks"); ok && f.Type == reflect.TypeOf([]Block(nil)) {
		props[jsonName(f)] = map[string]any{
			"type":     "array",
			"minItems": 1,
			"items":    map[string]any{"type": "object", "required": []any{"type"}, "description": "Any block other than this type; see `graphvim guide <type>`."},
		}
		s["required"] = append(s["required"].([]any), jsonName(f))
	}
	return s, nil
}

var blockType = reflect.TypeOf((*Block)(nil)).Elem()

func fixSchema(s map[string]any, t reflect.Type) {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	switch t.Kind() {
	case reflect.Struct:
		props, _ := s["properties"].(map[string]any)
		renamed := map[string]any{}
		names := map[string]string{}
		for key, prop := range props {
			name := key
			if f, ok := fieldForKey(t, key); ok {
				name = jsonName(f)
				if p, ok := prop.(map[string]any); ok {
					fixSchema(p, f.Type)
				}
			}
			names[key] = name
			renamed[name] = prop
		}
		if props != nil {
			s["properties"] = renamed
		}
		if req, ok := s["required"].([]any); ok {
			for i, r := range req {
				if n, ok := names[r.(string)]; ok {
					req[i] = n
				}
			}
		}
		s["additionalProperties"] = false
	case reflect.Slice, reflect.Array:
		if items, ok := s["items"].(map[string]any); ok && t.Elem() != blockType {
			fixSchema(items, t.Elem())
		}
		if t.Kind() == reflect.Array {
			s["minItems"] = t.Len()
			s["maxItems"] = t.Len()
		}
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		if s["type"] == "number" {
			s["type"] = "integer"
		}
	}
}

// fieldForKey finds the struct field a Zog shape key binds to, using Zog's
// rule: the key with its first letter upper-cased is the field name.
func fieldForKey(t reflect.Type, key string) (reflect.StructField, bool) {
	if key == "" {
		return reflect.StructField{}, false
	}
	return t.FieldByName(strings.ToUpper(key[:1]) + key[1:])
}

func jsonName(f reflect.StructField) string {
	name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
	if name == "" {
		return f.Name
	}
	return name
}
