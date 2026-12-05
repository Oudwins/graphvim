// Package skill embeds the agent skill stub. SKILL.md here is the single
// source of truth: `graphvim skill install` writes it into an agent's
// skills directory, and `go run ./internal/gen/cmd` copies it to
// skill/skills/pr-review-doc/SKILL.md at the repo root for the plugin
// marketplace (a test fails when that copy is stale).
package skill

import (
	_ "embed"
	"os"
	"path/filepath"
)

// Name is the skill's directory name.
const Name = "pr-review-doc"

//go:embed SKILL.md
var Markdown string

// Install writes <dir>/pr-review-doc/SKILL.md and returns its path.
func Install(dir string) (string, error) {
	path := filepath.Join(dir, Name, "SKILL.md")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return "", err
	}
	return path, os.WriteFile(path, []byte(Markdown), 0o644)
}
