package skill_test

import (
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/skill"
)

// TestRepoCopyUpToDate fails when the plugin copy at the repo root is
// stale. Fix with `go run ./internal/gen/cmd` from apps/server.
func TestRepoCopyUpToDate(t *testing.T) {
	got, err := os.ReadFile("../../../../skill/skills/pr-review-doc/SKILL.md")
	if err != nil {
		t.Fatalf("%v (run go run ./internal/gen/cmd)", err)
	}
	if string(got) != skill.Markdown {
		t.Fatal("skill/skills/pr-review-doc/SKILL.md is stale; run `go run ./internal/gen/cmd` from apps/server")
	}
	// skill/skills holds the generated copy only.
	var files []string
	err = filepath.WalkDir("../../../../skill/skills", func(path string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			files = append(files, path)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"../../../../skill/skills/" + skill.Name + "/SKILL.md"}; !slices.Equal(files, want) {
		t.Fatalf("skill/skills holds %v, want only %v", files, want)
	}
}

func TestInstall(t *testing.T) {
	dir := t.TempDir()
	path, err := skill.Install(dir)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != skill.Markdown {
		t.Fatalf("installed %q: %v", path, err)
	}
}
