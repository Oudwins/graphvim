package cli

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/Oudwins/graphvim/apps/server/internal/api"
	"github.com/Oudwins/graphvim/apps/server/internal/skill"
)

// TestFileSchemasAgreeWithServer puts every file under testdata/files
// through `tab put` or `block put`, which validates with the Zog schemas,
// and through the generated JSON Schema an editor uses, and wants the same
// verdict from both. A file's name says the verdict: valid-, invalid-, or
// zogonly- for what only the server can reject (rules across fields and
// against the diff), which the JSON Schema accepts.
func TestFileSchemasAgreeWithServer(t *testing.T) {
	c := newTestCLI(t)
	if code, _, errOut := c.run("prepare", "7"); code != 0 {
		t.Fatal(errOut)
	}
	c.stdin = `{"$schema":"` + api.TabSchema.ID + `","id":"drift","title":"Drift","blocks":[]}`
	if code, _, errOut := c.run("tab", "put", "7", "-"); code != 0 {
		t.Fatal(errOut)
	}
	c.stdin = ""
	for _, f := range api.FileSchemas {
		schema := compileFileSchema(t, f)
		files, err := filepath.Glob(filepath.Join("testdata", "files", f.Name, "*.json"))
		if err != nil || len(files) == 0 {
			t.Fatalf("no %s files: %v", f.Name, err)
		}
		for _, file := range files {
			name := strings.TrimSuffix(filepath.Base(file), ".json")
			t.Run(f.Name+"/"+name, func(t *testing.T) {
				args := []string{"tab", "put", "7", file}
				if f.Name == "block" {
					args = []string{"block", "put", "7", "drift", file}
				}
				code, _, errOut := c.run(args...)
				serverOK := code == 0
				raw, err := os.ReadFile(file)
				if err != nil {
					t.Fatal(err)
				}
				inst, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
				if err != nil {
					t.Fatal(err)
				}
				schemaErr := schema.Validate(inst)
				wantServer, wantSchema := verdicts(t, name)
				if serverOK != wantServer {
					t.Errorf("server accepted = %v, want %v\n%s", serverOK, wantServer, errOut)
				}
				if (schemaErr == nil) != wantSchema {
					t.Errorf("JSON Schema accepted = %v, want %v\n%v", schemaErr == nil, wantSchema, schemaErr)
				}
			})
		}
	}
}

func verdicts(t *testing.T, name string) (server, schema bool) {
	switch {
	case strings.HasPrefix(name, "valid-"):
		return true, true
	case strings.HasPrefix(name, "invalid-"):
		return false, false
	case strings.HasPrefix(name, "zogonly-"):
		return false, true
	}
	t.Fatalf("%s: name must start with valid-, invalid- or zogonly-", name)
	return
}

func compileFileSchema(t *testing.T, f api.FileSchema) *jsonschema.Schema {
	t.Helper()
	b, err := api.MarshalFileSchema(f)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	comp := jsonschema.NewCompiler()
	if err := comp.AddResource(f.ID, doc); err != nil {
		t.Fatal(err)
	}
	s, err := comp.Compile(f.ID)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// TestSkillNamesFileSchemas checks that the skill gives the URL of each
// file schema, so an agent writes the "$schema" the server wants.
func TestSkillNamesFileSchemas(t *testing.T) {
	for _, f := range api.FileSchemas {
		if !strings.Contains(skill.Markdown, `"$schema": "`+f.ID+`"`) {
			t.Errorf("the skill does not give the %s schema %s", f.Name, f.ID)
		}
	}
}
