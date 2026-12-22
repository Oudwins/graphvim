package catalog_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/all"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog/interfaces"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
)

func intPtr(n int) *int { return &n }

// checkContext has one hunk h1 of a.go covering lines 10-12 (old and new),
// a changed file img.png without hunks, and a 5-line source file for every
// path.
func checkContext() *catalog.CheckContext {
	h1 := &git.Hunk{ID: "h1", Path: "a.go", Header: "@@ -10,3 +10,3 @@", Lines: []git.Line{
		{T: " ", O: intPtr(10), N: intPtr(10), Text: "x"},
		{T: "-", O: intPtr(11), Text: "y"},
		{T: "+", N: intPtr(11), Text: "Y"},
		{T: " ", O: intPtr(12), N: intPtr(12), Text: "z"},
	}}
	return &catalog.CheckContext{
		Hunks: map[string]*git.Hunk{"h1": h1},
		Files: map[string]*git.File{
			"a.go":    {Path: "a.go", Status: "modified", Hunks: []string{"h1"}},
			"img.png": {Path: "img.png", Status: "modified", Binary: true, Hunks: []string{}},
		},
		Source: func(catalog.Side, string) ([]string, error) {
			return []string{"1", "2", "3", "4", "5"}, nil
		},
	}
}

type blockCase struct {
	name string
	json string
	// path and msg are empty for a valid block. Otherwise some issue must
	// have exactly path and a message containing msg.
	path string
	msg  string
}

var cases = map[string][]blockCase{
	"prose": {
		{name: "valid", json: `{"markdown":"hello"}`},
		{name: "missing markdown", json: `{}`, path: "markdown", msg: "is required"},
		{name: "unknown field", json: `{"markdown":"x","extra":1}`, path: "", msg: `unknown field "extra"`},
	},
	"diff": {
		{name: "valid", json: `{"hunks":["h1"],"folded":["h1"]}`},
		{name: "empty", json: `{}`, path: "hunks", msg: "at least one hunk or file"},
		{name: "only files", json: `{"files":["img.png"]}`},
		{name: "hunks and files", json: `{"hunks":["h1"],"files":["img.png"]}`},
		{name: "unknown file", json: `{"files":["nope.go"]}`, path: "files[0]", msg: "not a changed file"},
		{name: "file with hunks", json: `{"files":["a.go"]}`, path: "files[0]", msg: "has hunks"},
		{name: "file twice", json: `{"files":["img.png","img.png"]}`, path: "files[1]", msg: "more than once"},
		{name: "unknown hunk", json: `{"hunks":["h9"]}`, path: "hunks[0]", msg: "unknown hunk h9"},
		{name: "hunk twice", json: `{"hunks":["h1","h1"]}`, path: "hunks[1]", msg: "placed more than once"},
		{name: "folded not placed", json: `{"hunks":["h1"],"folded":["h9"]}`, path: "folded[0]", msg: "folded but not placed"},
	},
	"description": {
		{name: "valid", json: `{}`},
		{name: "unknown field", json: `{"markdown":"x"}`, path: "", msg: `unknown field "markdown"`},
		{name: "body field", json: `{"bodyHTML":"<p>x</p>"}`, path: "", msg: `unknown field "bodyHTML"`},
	},
	"entities": {
		{name: "valid", json: `{"entities":[{"name":"User","changed":"added","description":"d","fields":[{"name":"id","type":"string","change":"added"}],"refs":[{"hunk":"h1","lines":[11,11]}]}]}`},
		{name: "missing entities", json: `{}`, path: "entities", msg: "is required"},
		{name: "bad changed", json: `{"entities":[{"name":"U","changed":"gone","description":"d"}]}`, path: "entities[0].changed", msg: "must be one of"},
		{name: "bad field change", json: `{"entities":[{"name":"U","changed":"added","description":"d","fields":[{"name":"a","type":"t","change":"x"}]}]}`, path: "entities[0].fields[0].change", msg: "must be one of"},
		{name: "lines outside hunk", json: `{"entities":[{"name":"U","changed":"added","description":"d","refs":[{"hunk":"h1","lines":[99,100]}]}]}`, path: "entities[0].refs[0]", msg: "lines 99-100 are not in h1"},
	},
	"excerpt": {
		{name: "valid", json: `{"code":[{"path":"f.go","lines":[2,4]},{"hunk":"h1"}]}`},
		{name: "missing code", json: `{}`, path: "code", msg: "is required"},
		{name: "range outside file", json: `{"code":[{"path":"f.go","lines":[4,9]}]}`, path: "code[0]", msg: "f.go:4-9 does not exist (file has 5 lines)"},
		{name: "reversed range", json: `{"code":[{"path":"f.go","lines":[3,1]}]}`, path: "code[0]", msg: "want 1 <= start <= end"},
		{name: "hunk and path", json: `{"code":[{"hunk":"h1","path":"f.go","lines":[1,1]}]}`, path: "code[0]", msg: "set either hunk or path"},
		{name: "bad side", json: `{"code":[{"path":"f.go","lines":[1,1],"side":"left"}]}`, path: "code[0].side", msg: "must be one of [head base]"},
	},
	"findings": {
		{name: "valid", json: `{"items":[{"title":"t","severity":"low","note":"n","refs":[{"hunk":"h1"}]}]}`},
		{name: "missing title", json: `{"items":[{"severity":"low","note":"n"}]}`, path: "items[0].title", msg: "is required"},
		{name: "bad severity", json: `{"items":[{"title":"t","severity":"urgent","note":"n"}]}`, path: "items[0].severity", msg: "must be one of [high medium low]"},
		{name: "unknown hunk", json: `{"items":[{"title":"t","severity":"low","note":"n","refs":[{"hunk":"h9"}]}]}`, path: "items[0].refs[0]", msg: "unknown hunk h9"},
		{name: "lines not a pair", json: `{"items":[{"title":"t","severity":"low","note":"n","refs":[{"hunk":"h1","lines":[10]}]}]}`, path: "items[0].refs[0]", msg: "lines must be [start, end]"},
	},
	"suggestions": {
		{name: "valid", json: `{"items":[{"id":"a","kind":"error","severity":"high","title":"t","body":"b","path":"a.go","side":"RIGHT","lines":[10,12]},{"id":"b","kind":"flag","severity":"low","title":"t","body":"b"}]}`},
		{name: "old side", json: `{"inline":true,"items":[{"id":"a","kind":"error","severity":"low","title":"t","body":"b","path":"a.go","side":"LEFT","lines":[11,11]}]}`},
		{name: "bad kind", json: `{"items":[{"id":"a","kind":"nit","severity":"low","title":"t","body":"b"}]}`, path: "items[0].kind", msg: "must be one of"},
		{name: "missing body", json: `{"items":[{"id":"a","kind":"flag","severity":"low","title":"t"}]}`, path: "items[0].body", msg: "is required"},
		{name: "id twice", json: `{"items":[{"id":"a","kind":"flag","severity":"low","title":"t","body":"b"},{"id":"a","kind":"flag","severity":"low","title":"t","body":"b"}]}`, path: "items[1].id", msg: "more than once"},
		{name: "bad id", json: `{"items":[{"id":"a b","kind":"flag","severity":"low","title":"t","body":"b"}]}`, path: "items[0].id", msg: "letters, digits"},
		{name: "lines without path", json: `{"items":[{"id":"a","kind":"flag","severity":"low","title":"t","body":"b","lines":[10,10]}]}`, path: "items[0].path", msg: "need a path"},
		{name: "no side", json: `{"items":[{"id":"a","kind":"flag","severity":"low","title":"t","body":"b","path":"a.go","lines":[10,10]}]}`, path: "items[0].side", msg: `"RIGHT"`},
		{name: "unchanged file", json: `{"items":[{"id":"a","kind":"flag","severity":"low","title":"t","body":"b","path":"b.go","side":"RIGHT","lines":[1,1]}]}`, path: "items[0].path", msg: "not a file the PR changes"},
		{name: "outside the diff", json: `{"items":[{"id":"a","kind":"flag","severity":"low","title":"t","body":"b","path":"a.go","side":"RIGHT","lines":[10,13]}]}`, path: "items[0].lines", msg: "not in one hunk"},
		{name: "start after end", json: `{"items":[{"id":"a","kind":"flag","severity":"low","title":"t","body":"b","path":"a.go","side":"RIGHT","lines":[12,10]}]}`, path: "items[0].lines", msg: "[start, end]"},
	},
	"graph": {
		{name: "valid", json: `{"nodes":[{"id":"a","label":"A","changed":"added","description":"d"},{"id":"b","label":"B","changed":"unchanged","description":"d"}],"edges":[{"from":"a","to":"b"}]}`},
		{name: "missing node id", json: `{"nodes":[{"label":"A","changed":"added","description":"d"}]}`, path: "nodes[0].id", msg: "is required"},
		{name: "edge to unknown node", json: `{"nodes":[{"id":"a","label":"A","changed":"added","description":"d"}],"edges":[{"from":"a","to":"c"}]}`, path: "edges[0].to", msg: "edge refers to unknown node c"},
		{name: "duplicate node id", json: `{"nodes":[{"id":"a","label":"A","changed":"added","description":"d"},{"id":"a","label":"A2","changed":"added","description":"d"}]}`, path: "nodes[1].id", msg: "duplicate node id a"},
		{name: "bad changed", json: `{"nodes":[{"id":"a","label":"A","changed":"new","description":"d"}]}`, path: "nodes[0].changed", msg: "must be one of"},
	},
	"highlights": {
		{name: "valid", json: `{"items":[{"concern":"data","title":"t","note":"n","code":[{"hunk":"h1","lines":[10,12]}]}]}`},
		{name: "bad concern", json: `{"items":[{"concern":"style","title":"t","note":"n","code":[{"hunk":"h1"}]}]}`, path: "items[0].concern", msg: "must be one of"},
		{name: "missing code", json: `{"items":[{"concern":"data","title":"t","note":"n"}]}`, path: "items[0].code", msg: "is required"},
		{name: "excerpt outside file", json: `{"items":[{"concern":"data","title":"t","note":"n","code":[{"path":"f.go","lines":[1,6],"side":"base"}]}]}`, path: "items[0].code[0]", msg: "base f.go:1-6 does not exist"},
	},
	"interfaces": {
		{name: "valid", json: `{"nodes":[{"id":"n","label":"N","changed":"modified","description":"d","tier":"cross-feature","types":[{"id":"t1"}]}],"types":[{"id":"t1","name":"T","source":{"path":"f.go","line":2},"fields":[{"name":"a","type":"T2","ref":"t2"}],"previous":{"type":"string"}},{"id":"t2","name":"T2","source":{"path":"f.go","line":3},"type":"number"}]}`},
		{name: "bad tier", json: `{"nodes":[{"id":"n","label":"N","changed":"added","description":"d","tier":"internal"}]}`, path: "nodes[0].tier", msg: "must be one of"},
		{name: "type without type or fields", json: `{"nodes":[{"id":"n","label":"N","changed":"added","description":"d","tier":"cross-feature"}],"types":[{"id":"t1","name":"T","source":{"path":"f.go","line":1}}]}`, path: "types[0]", msg: "t1: provide either a resolved type or object fields"},
		{name: "type with both type and fields", json: `{"nodes":[{"id":"n","label":"N","changed":"added","description":"d","tier":"cross-feature"}],"types":[{"id":"t1","name":"T","source":{"path":"f.go","line":1},"type":"x","fields":[{"name":"a","type":"b"}]}]}`, path: "types[0]", msg: "provide either a resolved type or object fields"},
		{name: "previous without type or fields", json: `{"nodes":[{"id":"n","label":"N","changed":"added","description":"d","tier":"cross-feature"}],"types":[{"id":"t1","name":"T","source":{"path":"f.go","line":1},"type":"x","previous":{}}]}`, path: "types[0].previous", msg: "provide either a resolved type or object fields"},
		{name: "field ref to unknown type", json: `{"nodes":[{"id":"n","label":"N","changed":"added","description":"d","tier":"cross-feature"}],"types":[{"id":"t1","name":"T","source":{"path":"f.go","line":1},"fields":[{"name":"a","type":"X","ref":"t9"}]}]}`, path: "types[0].fields[0].ref", msg: "t1.a: unknown type t9"},
		{name: "node type ref to unknown type", json: `{"nodes":[{"id":"n","label":"N","changed":"added","description":"d","tier":"cross-feature","types":[{"id":"t9"}]}]}`, path: "nodes[0].types[0].id", msg: "n: unknown type t9"},
		{name: "duplicate type id", json: `{"nodes":[{"id":"n","label":"N","changed":"added","description":"d","tier":"cross-feature"}],"types":[{"id":"t1","name":"T","source":{"path":"f.go","line":1},"type":"x"},{"id":"t1","name":"T","source":{"path":"f.go","line":1},"type":"x"}]}`, path: "types[1].id", msg: "duplicate type id t1"},
		{name: "source line outside file", json: `{"nodes":[{"id":"n","label":"N","changed":"added","description":"d","tier":"cross-feature"}],"types":[{"id":"t1","name":"T","source":{"path":"f.go","line":6},"type":"x"}]}`, path: "types[0].source", msg: "head f.go:6 does not exist"},
		{name: "duplicate node id", json: `{"nodes":[{"id":"n","label":"N","changed":"added","description":"d","tier":"cross-feature"},{"id":"n","label":"N","changed":"added","description":"d","tier":"cross-feature"}]}`, path: "nodes[1].id", msg: "duplicate node id n"},
	},
	"pseudocode": {
		{name: "valid", json: `{"sections":[{"title":"t","why":"w","pseudocode":["do x"],"hunks":["h1"]}]}`},
		{name: "missing pseudocode", json: `{"sections":[{"title":"t","why":"w","hunks":["h1"]}]}`, path: "sections[0].pseudocode", msg: "is required"},
		{name: "unknown hunk", json: `{"sections":[{"title":"t","why":"w","pseudocode":["x"],"hunks":["h9"]}]}`, path: "sections[0].hunks[0]", msg: "unknown hunk h9"},
	},
	"section": {
		{name: "valid", json: `{"title":"S","blocks":[{"id":"p","type":"prose","markdown":"x"},{"id":"e","type":"excerpt","code":[{"path":"f.go","lines":[1,2]}]}]}`},
		{name: "no blocks", json: `{"title":"S","blocks":[]}`, path: "blocks", msg: "at least one block"},
		{name: "blocks left out", json: `{"title":"S"}`, path: "blocks", msg: "at least one block"},
		{name: "missing title", json: `{"blocks":[]}`, path: "title", msg: "is required"},
		{name: "nested section", json: `{"title":"S","blocks":[{"id":"s2","type":"section","title":"N","blocks":[]}]}`, path: "blocks[0]", msg: "a section cannot contain another section"},
		{name: "invalid child", json: `{"title":"S","blocks":[{"id":"p","type":"prose","markdown":"x"},{"id":"f","type":"findings","items":[{"title":"t","severity":"low","note":""}]}]}`, path: "blocks[1].items[0].note", msg: "is required"},
		{name: "child unknown type", json: `{"title":"S","blocks":[{"id":"x","type":"nope"}]}`, path: "blocks[0]", msg: `unknown block type "nope"`},
		{name: "child unknown field", json: `{"title":"S","blocks":[{"id":"p","type":"prose","markdown":"x","bogus":true}]}`, path: "blocks[0]", msg: `unknown field "bogus"`},
	},
	"html": {
		{name: "valid", json: `{"title":"Delays","html":"<p>x</p>","height":240}`},
		{name: "without height", json: `{"html":"<p>x</p>"}`},
		{name: "missing html", json: `{"title":"t"}`, path: "html", msg: "is required"},
		{name: "height too small", json: `{"html":"<p>x</p>","height":10}`, path: "height", msg: "not between 80 and 2000"},
		{name: "too long", json: `{"html":"` + strings.Repeat("x", 256*1024+1) + `"}`, path: "html", msg: "at most"},
	},
	"table": {
		{name: "valid", json: `{"columns":["a","b"],"rows":[["1","2"]]}`},
		{name: "missing columns", json: `{"rows":[["1"]]}`, path: "columns", msg: "is required"},
		{name: "row width", json: `{"columns":["a","b"],"rows":[["1"]]}`, path: "rows[0]", msg: "row has 1 cells; columns has 2"},
	},
}

// withEnvelope adds id and type to a case's body.
func withEnvelope(t *testing.T, typ, body string) json.RawMessage {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		t.Fatalf("bad case json: %v", err)
	}
	m["id"] = "blk"
	m["type"] = typ
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestBlocks(t *testing.T) {
	for _, typ := range catalog.Types() {
		list, ok := cases[typ]
		if !ok {
			t.Errorf("no test cases for block type %q", typ)
			continue
		}
		valid, invalid := 0, 0
		for _, c := range list {
			if c.msg == "" {
				valid++
			} else {
				invalid++
			}
			t.Run(typ+"/"+c.name, func(t *testing.T) {
				b, issues := catalog.UnmarshalBlock(withEnvelope(t, typ, c.json))
				if len(issues) == 0 {
					issues = catalog.Validate(b, checkContext())
				}
				if c.msg == "" {
					if len(issues) > 0 {
						t.Fatalf("want valid, got:\n%s", issues.Error())
					}
					return
				}
				for _, iss := range issues {
					if iss.Path == c.path && strings.Contains(iss.Message, c.msg) {
						return
					}
				}
				t.Fatalf("want issue at %q containing %q, got:\n%s", c.path, c.msg, issues.Error())
			})
		}
		if valid < 1 || invalid < 2 {
			t.Errorf("%s: want >=1 valid and >=2 invalid cases, have %d and %d", typ, valid, invalid)
		}
	}
	for typ := range cases {
		if catalog.Get(typ) == nil {
			t.Errorf("cases for unregistered block type %q", typ)
		}
	}
}

func TestIssueBlockIsInnermost(t *testing.T) {
	raw := json.RawMessage(`{"id":"s","type":"section","title":"S","blocks":[{"id":"inner","type":"prose","markdown":""}]}`)
	b, issues := catalog.UnmarshalBlock(raw)
	if len(issues) > 0 {
		t.Fatal(issues.Error())
	}
	issues = catalog.Validate(b, nil)
	if len(issues) != 1 || issues[0].Block != "inner" || issues[0].Path != "blocks[0].markdown" {
		t.Fatalf("want one issue on inner at blocks[0].markdown, got %#v", issues)
	}
}

func TestValidateIssueOrderIsStable(t *testing.T) {
	raw := json.RawMessage(`{"id":"g","type":"graph","nodes":[{"description":""}]}`)
	b, _ := catalog.UnmarshalBlock(raw)
	first := catalog.Validate(b, nil).Error()
	for range 20 {
		if got := catalog.Validate(b, nil).Error(); got != first {
			t.Fatalf("issue order changed:\n%s\nvs\n%s", first, got)
		}
	}
}

func TestInterfacesInlineDefault(t *testing.T) {
	for _, c := range []struct {
		json string
		want bool
	}{
		{`{"id":"t1","name":"T","source":{"path":"f.go","line":1},"type":"x"}`, true},
		{`{"id":"t1","name":"T","source":{"path":"f.go","line":1},"type":"x","inline":false}`, false},
	} {
		raw := json.RawMessage(`{"id":"i","type":"interfaces","nodes":[{"id":"n","label":"N","changed":"added","description":"d","tier":"cross-feature"}],"types":[` + c.json + `]}`)
		b, issues := catalog.UnmarshalBlock(raw)
		if len(issues) > 0 {
			t.Fatal(issues.Error())
		}
		if issues := catalog.Validate(b, nil); len(issues) > 0 {
			t.Fatal(issues.Error())
		}
		if got := b.(*interfaces.Block).Types[0].Inline; got != c.want {
			t.Fatalf("%s: inline = %v, want %v", c.json, got, c.want)
		}
	}
}

func TestUnmarshalNormalizesNil(t *testing.T) {
	raw := json.RawMessage(`{"id":"g","type":"graph","nodes":[{"id":"a","label":"A","changed":"added","description":"d"}]}`)
	b, issues := catalog.UnmarshalBlock(raw)
	if len(issues) > 0 {
		t.Fatal(issues.Error())
	}
	out, err := json.Marshal(b)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), "null") {
		t.Fatalf("want no null, got %s", out)
	}
	for _, want := range []string{`"edges":[]`, `"pseudocode":[]`, `"refs":[]`} {
		if !strings.Contains(string(out), want) {
			t.Fatalf("want %s in %s", want, out)
		}
	}
}

func TestCheckHunkRef(t *testing.T) {
	// h1 changes line 11 (see checkContext); h2 removes the last two
	// lines of b.go: context line 3, removed old lines 4 and 5.
	cc := checkContext()
	cc.Hunks["h2"] = &git.Hunk{ID: "h2", Path: "b.go", Header: "@@ -3,3 +3 @@", Lines: []git.Line{
		{T: " ", O: intPtr(3), N: intPtr(3), Text: "c"},
		{T: "-", O: intPtr(4), Text: "d"},
		{T: "-", O: intPtr(5), Text: "e"},
	}}
	cases := []struct {
		hunk  string
		lines []int
		ok    bool
	}{
		{"h1", nil, true},
		{"h1", []int{10, 12}, true},
		{"h1", []int{11, 11}, true},
		{"h1", []int{1, 99999}, false},
		{"h1", []int{9, 11}, false},
		{"h1", []int{12, 13}, false},
		{"h2", []int{4, 5}, true},
		{"h2", []int{3, 3}, true},
		{"h2", []int{3, 5}, false},
		{"h2", []int{4, 9}, false},
	}
	for _, c := range cases {
		iss := catalog.CheckHunkRef(cc, "ref", c.hunk, c.lines)
		if (iss == nil) != c.ok {
			t.Errorf("%s %v: issue %v, want ok %v", c.hunk, c.lines, iss, c.ok)
		}
	}
}
