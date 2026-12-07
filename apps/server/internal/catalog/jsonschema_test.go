package catalog_test

import (
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/all"
)

// TestJSONSchemaMatchesGoJSON checks that every object in every block's
// schema has exactly the JSON property names of the Go struct it describes.
func TestJSONSchemaMatchesGoJSON(t *testing.T) {
	for _, e := range catalog.All() {
		t.Run(e.Type, func(t *testing.T) {
			s, err := e.JSONSchema()
			if err != nil {
				t.Fatal(err)
			}
			if c := s["properties"].(map[string]any)["type"].(map[string]any)["const"]; c != e.Type {
				t.Fatalf("type const = %v", c)
			}
			checkProps(t, e.Type, s, e.GoType)
		})
	}
}

func checkProps(t *testing.T, path string, s map[string]any, typ reflect.Type) {
	t.Helper()
	for typ.Kind() == reflect.Pointer {
		typ = typ.Elem()
	}
	switch typ.Kind() {
	case reflect.Struct:
		props, _ := s["properties"].(map[string]any)
		want := map[string]reflect.Type{}
		for _, f := range reflect.VisibleFields(typ) {
			if f.Anonymous || !f.IsExported() {
				continue
			}
			name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
			want[name] = f.Type
		}
		for name := range props {
			if _, ok := want[name]; !ok {
				t.Errorf("%s: schema property %q is not a JSON field", path, name)
			}
		}
		for name, ft := range want {
			p, ok := props[name].(map[string]any)
			if !ok {
				t.Errorf("%s: JSON field %q missing from schema", path, name)
				continue
			}
			checkProps(t, path+"."+name, p, ft)
		}
	case reflect.Slice, reflect.Array:
		if items, ok := s["items"].(map[string]any); ok && typ.Elem().Kind() != reflect.Interface {
			checkProps(t, path+"[]", items, typ.Elem())
		}
	case reflect.Int:
		if s["type"] != "integer" {
			t.Errorf("%s: type = %v, want integer", path, s["type"])
		}
	}
}

func TestSectionSchemaNeedsABlock(t *testing.T) {
	s, err := catalog.Get("section").JSONSchema()
	if err != nil {
		t.Fatal(err)
	}
	blocks := s["properties"].(map[string]any)["blocks"].(map[string]any)
	if blocks["minItems"] != 1 || !slices.Contains(s["required"].([]any), any("blocks")) {
		t.Fatalf("blocks = %v, required = %v", blocks, s["required"])
	}
}

// TestGuideNamesRequiredFields checks that each block's guide names, in
// backticks or quotes, every property its schema requires and every value
// an enum allows, so an author learns them from the guide rather than from
// a rejected write. The envelope (type, id) is left out.
func TestGuideNamesRequiredFields(t *testing.T) {
	for _, e := range catalog.All() {
		t.Run(e.Type, func(t *testing.T) {
			s, err := e.JSONSchema()
			if err != nil {
				t.Fatal(err)
			}
			props := s["properties"].(map[string]any)
			delete(props, "type")
			delete(props, "id")
			guideNames(t, e.Guide, e.Type, s)
		})
	}
}

func guideNames(t *testing.T, guide, path string, s map[string]any) {
	t.Helper()
	props, _ := s["properties"].(map[string]any)
	required, _ := s["required"].([]any)
	for _, r := range required {
		if _, ok := props[r.(string)]; ok && !names(guide, r.(string)) {
			t.Errorf("%s: required %q is not named in the guide", path, r)
		}
	}
	enum, _ := s["enum"].([]any)
	for _, v := range enum {
		if !names(guide, v.(string)) {
			t.Errorf("%s: value %q is not named in the guide", path, v)
		}
	}
	for name, p := range props {
		guideNames(t, guide, path+"."+name, p.(map[string]any))
	}
	if items, ok := s["items"].(map[string]any); ok {
		guideNames(t, guide, path+"[]", items)
	}
}

func names(guide, word string) bool {
	return strings.Contains(guide, "`"+word+"`") || strings.Contains(guide, `"`+word+`"`)
}
