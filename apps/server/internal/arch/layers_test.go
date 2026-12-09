// Package arch_test checks the import directions between the server's
// internal packages. It holds only tests.
package arch_test

import (
	"go/build"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
)

const module = "github.com/Oudwins/graphvim/apps/server/internal/"

// frontDoors are the CLI and HTTP entry points over the domain code.
var frontDoors = []string{"api", "cli", "httpd"}

// leaf is what a package that needs no other internal package must never
// import.
var leaf = append([]string{"atomicfile", "catalog", "doc", "git", "github", "inbox", "outbox", "paths", "prs", "watch"}, frontDoors...)

// mustNotReach is the one statement of the import directions: each package
// (with its subpackages) never imports the listed packages (or their
// subpackages), directly or through another package. Every package under
// internal/ has an entry, even an empty one.
var mustNotReach = map[string][]string{
	"agents":      append([]string{"github", "prs", "watch"}, frontDoors...),
	"agents/acp":  {"doc", "prs"},
	"agents/fake": {"doc", "prs"},
	"api":         {"cli"},
	"arch":        nil, // tests only
	"assets":      {"api", "cli"},
	"atomicfile":  leaf,
	"catalog":     append([]string{"doc", "prs", "github", "watch"}, frontDoors...),
	"cli":         nil, // the top: wires everything together
	"doc":         frontDoors,
	"gen":         {"cli"},
	"git":         append([]string{"github", "doc"}, frontDoors...),
	"github":      append([]string{"git", "doc"}, frontDoors...),
	"httpd":       {"api", "cli"},
	"inbox":       frontDoors,
	"outbox":      append([]string{"agents", "doc", "git", "inbox", "prs", "watch"}, frontDoors...),
	"paths":       leaf,
	"prs":         frontDoors,
	"recipes":     leaf,
	"skill":       leaf,
	"watch":       frontDoors,
}

// Every package needs a rule, so a new one cannot be left out silently.
func TestEveryPackageHasARule(t *testing.T) {
	for pkg := range internalImports(t) {
		top, _, _ := strings.Cut(pkg, "/")
		if _, ok := mustNotReach[top]; !ok {
			t.Errorf("internal/%s has no entry in mustNotReach", top)
		}
	}
}

func TestImportDirections(t *testing.T) {
	imports := internalImports(t)
	for from, banned := range mustNotReach {
		for _, name := range append([]string{from}, banned...) {
			if _, ok := imports[name]; !ok {
				t.Errorf("mustNotReach names %q, which is not a package under internal/", name)
			}
		}
		for pkg := range imports {
			if !within(pkg, from) {
				continue
			}
			for dep, path := range reach(imports, pkg) {
				for _, b := range banned {
					if within(dep, b) {
						t.Errorf("%s must not import %s: %s", pkg, b, strings.Join(path, " -> "))
					}
				}
			}
		}
	}
}

// internalImports maps every package under internal/ (as a path relative to
// it) to the internal packages its non-test files import.
func internalImports(t *testing.T) map[string][]string {
	t.Helper()
	out := map[string][]string{}
	err := filepath.WalkDir("..", func(dir string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return err
		}
		p, err := build.ImportDir(dir, 0)
		if _, none := err.(*build.NoGoError); none {
			return nil
		}
		if err != nil {
			return err
		}
		rel := filepath.ToSlash(filepath.Clean(dir))
		rel = strings.TrimPrefix(strings.TrimPrefix(rel, ".."), "/")
		for _, imp := range p.Imports {
			if dep, ok := strings.CutPrefix(imp, module); ok {
				out[rel] = append(out[rel], dep)
			}
		}
		if _, ok := out[rel]; !ok {
			out[rel] = nil
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// reach returns every package pkg imports transitively, each with the import
// chain that leads to it.
func reach(imports map[string][]string, pkg string) map[string][]string {
	seen := map[string][]string{}
	var walk func(p string, path []string)
	walk = func(p string, path []string) {
		for _, dep := range imports[p] {
			if _, ok := seen[dep]; ok {
				continue
			}
			chain := append(append([]string{}, path...), dep)
			seen[dep] = chain
			walk(dep, chain)
		}
	}
	walk(pkg, []string{pkg})
	return seen
}

// within reports whether pkg is root or one of its subpackages.
func within(pkg, root string) bool {
	return pkg == root || strings.HasPrefix(pkg, root+"/")
}
