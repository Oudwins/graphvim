// Package recipes embeds the per-tab authoring recipes. A recipe is the
// suggested title for a tab, which block types to put in it, and how to
// write it, for the agent to follow.
package recipes

import (
	"embed"
	"sort"
	"strings"
)

//go:embed *.md
var fs embed.FS

// Default is the five recipes a review doc starts with unless the user
// asks otherwise.
var Default = []string{"at-a-glance", "quick-view", "review", "code-smells", "risks"}

// List returns every recipe name, sorted.
func List() []string {
	entries, err := fs.ReadDir(".")
	if err != nil {
		return nil
	}
	out := make([]string, 0, len(entries))
	for _, e := range entries {
		name := e.Name()
		if strings.HasSuffix(name, ".md") {
			out = append(out, strings.TrimSuffix(name, ".md"))
		}
	}
	sort.Strings(out)
	return out
}

// Get returns the raw markdown for a recipe, or an empty string when the
// name is unknown.
func Get(name string) string {
	data, err := fs.ReadFile(name + ".md")
	if err != nil {
		return ""
	}
	return string(data)
}

// IsDefault reports whether name is one of the five required recipes.
func IsDefault(name string) bool {
	for _, d := range Default {
		if d == name {
			return true
		}
	}
	return false
}
