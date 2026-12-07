// Command gen writes the TS protocol types from the Zog schemas and Go
// reflect types, the JSON Schemas of the tab and block files to schemas/,
// and copies the embedded skill stub to the repo root's
// plugin directory. Invoked as:
//
//	go run ./internal/gen/cmd        from apps/server
//	pnpm gen                         from the repo root (forwards to the above)
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"

	"github.com/Oudwins/graphvim/apps/server/internal/gen"
	"github.com/Oudwins/graphvim/apps/server/internal/skill"
)

func main() {
	files := gen.Emit(gen.DefaultRegistry())
	names := make([]string, 0, len(files))
	for n := range files {
		names = append(names, n)
	}
	sort.Strings(names)

	outDir := protocolDir()
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		fail("mkdir %s: %v", outDir, err)
	}
	for _, name := range names {
		path := filepath.Join(outDir, name)
		if err := os.WriteFile(path, []byte(files[name]), 0o644); err != nil {
			fail("write %s: %v", path, err)
		}
	}
	fmt.Printf("gen: wrote %d files to %s\n", len(files), outDir)

	root := filepath.Dir(filepath.Dir(filepath.Dir(outDir)))
	schemas, err := gen.Schemas()
	if err != nil {
		fail("schemas: %v", err)
	}
	schemaDir := filepath.Join(root, "schemas")
	if err := os.MkdirAll(schemaDir, 0o755); err != nil {
		fail("mkdir %s: %v", schemaDir, err)
	}
	for name, content := range schemas {
		path := filepath.Join(schemaDir, name)
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			fail("write %s: %v", path, err)
		}
	}
	fmt.Printf("gen: wrote %d files to %s\n", len(schemas), schemaDir)

	skillPath, err := skill.Install(filepath.Join(root, "skill", "skills"))
	if err != nil {
		fail("write skill: %v", err)
	}
	fmt.Printf("gen: wrote %s\n", skillPath)
}

// protocolDir finds packages/protocol/src by walking up from the current
// working directory. Works whether invoked from apps/server (go run) or
// from the repo root (pnpm gen).
func protocolDir() string {
	cwd, err := os.Getwd()
	if err != nil {
		fail("getwd: %v", err)
	}
	dir := cwd
	for i := 0; i < 8; i++ {
		candidate := filepath.Join(dir, "packages", "protocol", "src")
		if st, err := os.Stat(candidate); err == nil && st.IsDir() {
			return candidate
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	fail("could not find packages/protocol/src from %s", cwd)
	return ""
}

func fail(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "gen: "+format+"\n", args...)
	os.Exit(1)
}
