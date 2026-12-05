package prs

import (
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
)

// compare goes by content alone: the diff hash of the two bases plays no
// part, so it can never disagree with the hunk ids renumber keeps.
func TestCompare(t *testing.T) {
	n := 1
	base := func() doc.Base {
		return doc.Base{
			Files: []git.File{
				{Path: "a.go", OldPath: "a.go", Status: "modified", Hunks: []string{"h1"}},
				{Path: "img.png", OldPath: "img.png", Status: "modified", Binary: true, Hunks: []string{}},
			},
			Hunks: []git.Hunk{{ID: "h1", Path: "a.go", Header: "@@ -1 +1 @@ func a()", Context: "func a()", Lines: []git.Line{{T: "+", N: &n, Text: "x"}}}},
		}
	}
	cases := []struct {
		name   string
		change func(*doc.Base)
		want   Diff
	}{
		{"same", func(*doc.Base) {}, DiffUnchanged},
		{"header text differs between GitHub and git", func(b *doc.Base) {
			b.Hunks[0].Header, b.Hunks[0].Context = "@@ -1 +1 @@", ""
		}, DiffUnchanged},
		{"hunk ids differ", func(b *doc.Base) { b.Hunks[0].ID, b.Files[0].Hunks[0] = "h7", "h7" }, DiffUnchanged},
		{"line changed", func(b *doc.Base) { b.Hunks[0].Lines[0].Text = "y" }, DiffChanged},
		{"hunkless file added", func(b *doc.Base) {
			b.Files = append(b.Files, git.File{Path: "new.bin", OldPath: "new.bin", Status: "added", Binary: true, Hunks: []string{}})
		}, DiffChanged},
		{"hunkless file renamed", func(b *doc.Base) { b.Files[1].OldPath, b.Files[1].Status = "old.png", "renamed" }, DiffChanged},
		{"binary flag", func(b *doc.Base) { b.Files[1].Binary = false }, DiffChanged},
		{"same hash, other lines", func(b *doc.Base) { b.Hunks[0].Lines[0].Text = "y"; b.Pr.DiffHash = "h" }, DiffChanged},
		{"other hash, same content", func(b *doc.Base) { b.Pr.DiffHash = "other" }, DiffUnchanged},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			prev, next := base(), base()
			prev.Pr.DiffHash = "h"
			c.change(&next)
			if got := compare(prev, next); got != c.want {
				t.Fatalf("compare = %s, want %s", got, c.want)
			}
		})
	}
}
