package arch_test

import (
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/all"
)

// catalogDir holds one folder per block type, next to the registry's own
// files and the all/ package that registers every type.
const catalogDir = "../catalog"

// TestBlockTypeFolders checks that every block type registered through
// catalog/all is the folder catalog/<type>/ holding only <type>.go, guide.md
// and tests, and that every folder there is a registered type.
func TestBlockTypeFolders(t *testing.T) {
	types := catalog.Types()
	entries, err := os.ReadDir(catalogDir)
	if err != nil {
		t.Fatal(err)
	}
	var folders []string
	for _, e := range entries {
		if e.IsDir() && e.Name() != "all" {
			folders = append(folders, e.Name())
		}
	}
	for _, f := range folders {
		if !slices.Contains(types, f) {
			t.Errorf("catalog/%s/ is not a registered block type (import it in catalog/all/all.go)", f)
		}
	}
	for _, typ := range types {
		if !slices.Contains(folders, typ) {
			t.Errorf("block type %q has no folder catalog/%s/", typ, typ)
			continue
		}
		if got, want := catalog.Get(typ).GoType.PkgPath(), module+"catalog/"+typ; got != want {
			t.Errorf("block type %q is registered from %s, not %s", typ, got, want)
		}
		files, err := os.ReadDir(catalogDir + "/" + typ)
		if err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, f := range files {
			if !strings.HasSuffix(f.Name(), "_test.go") {
				names = append(names, f.Name())
			}
		}
		if want := slices.Sorted(slices.Values([]string{"guide.md", typ + ".go"})); !slices.Equal(names, want) {
			t.Errorf("catalog/%s/ holds %v, want %v plus tests", typ, names, want)
		}
	}
}
