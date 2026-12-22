// Package suggestions is the "suggestions" block: review comments an agent
// proposes for the reviewer to approve or deny before any is sent. Each sits
// under its lines in every diff on the page, as a draft comment.
package suggestions

import (
	_ "embed"
	"fmt"
	"reflect"
	"regexp"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
)

//go:embed guide.md
var guide string

// Item is one suggested comment. With Path empty it is a comment on the PR
// itself; otherwise it goes on Lines ([start, end]) of Path, on Side as
// GitHub names it: RIGHT the new file, LEFT the old one.
type Item struct {
	ID       string `json:"id" zog:"id"`
	Kind     string `json:"kind"`
	Severity string `json:"severity"`
	Title    string `json:"title"`
	Note     string `json:"note,omitempty"`
	Body     string `json:"body"`
	Path     string `json:"path,omitempty"`
	Side     string `json:"side,omitempty"`
	Lines    []int  `json:"lines,omitempty"`
}

// Block lists suggestions. Inline: the tab's own diff shows the code, so the
// block shows only its head and the comments on the PR.
type Block struct {
	catalog.BlockMeta
	Summary string `json:"summary,omitempty"`
	Inline  bool   `json:"inline,omitempty"`
	Items   []Item `json:"items"`
}

func New() catalog.Block {
	return &Block{BlockMeta: catalog.BlockMeta{Type: "suggestions"}, Items: []Item{}}
}

var Schema = z.Struct(z.Shape{
	"summary": catalog.OptionalMarkdown(),
	"inline":  z.Bool(),
	"items": z.Slice(z.Struct(z.Shape{
		"ID":       catalog.TextSchema(), // Zog maps keys to fields by upper-casing the first letter only; see zog:"id"
		"kind":     z.String().OneOf([]string{"error", "flag"}).Required(),
		"severity": catalog.SeveritySchema(),
		"title":    catalog.TextSchema(),
		"note":     catalog.OptionalMarkdown(),
		"body":     catalog.MarkdownSchema(),
		"path":     z.String(),
		"side":     z.String().OneOf([]string{"RIGHT", "LEFT"}),
		"lines":    z.Slice(z.Int()),
	})).Required().Min(1),
})

var idPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,100}$`)

func check(b catalog.Block, cc *catalog.CheckContext) catalog.Issues {
	block := b.(*Block)
	var issues catalog.Issues
	seen := map[string]bool{}
	for i, item := range block.Items {
		at := fmt.Sprintf("items[%d]", i)
		if !idPattern.MatchString(item.ID) {
			issues = append(issues, catalog.Issue{Path: at + ".id", Message: "1 to 100 letters, digits, '-' or '_'"})
		}
		if seen[item.ID] {
			issues = append(issues, catalog.Issue{Path: at + ".id", Message: fmt.Sprintf("id %s is used more than once", item.ID)})
		}
		seen[item.ID] = true
		if iss := checkPlace(cc, at, item); iss != nil {
			issues = append(issues, *iss)
		}
	}
	return issues
}

// checkPlace verifies that an item on lines can be a GitHub review comment:
// a real path the PR changes, and both ends of lines on Side within one hunk.
func checkPlace(cc *catalog.CheckContext, at string, item Item) *catalog.Issue {
	if item.Path == "" {
		if item.Side != "" || len(item.Lines) != 0 {
			return &catalog.Issue{Path: at + ".path", Message: "side and lines need a path; leave all three out for a comment on the PR"}
		}
		return nil
	}
	if item.Side == "" {
		return &catalog.Issue{Path: at + ".side", Message: `side is "RIGHT" (the new file) or "LEFT" (the old one)`}
	}
	if len(item.Lines) != 2 || item.Lines[0] < 1 || item.Lines[0] > item.Lines[1] {
		return &catalog.Issue{Path: at + ".lines", Message: "lines is [start, end], from 1"}
	}
	if git.RealPath(item.Path) != item.Path {
		return &catalog.Issue{Path: at + ".path", Message: "the name is shown escaped, and GitHub takes no comment on it"}
	}
	if cc == nil || cc.Files == nil || cc.Hunks == nil {
		return nil
	}
	file, ok := cc.Files[item.Path]
	if !ok {
		return &catalog.Issue{Path: at + ".path", Message: "not a file the PR changes: " + item.Path}
	}
	start, end := item.Lines[0], item.Lines[1]
	for _, id := range file.Hunks {
		h := cc.Hunks[id]
		if h != nil && onSide(h, item.Side, start) && onSide(h, item.Side, end) {
			return nil
		}
	}
	return &catalog.Issue{Path: at + ".lines", Message: fmt.Sprintf("%s lines %d-%d of %s are not in one hunk of the diff: GitHub takes comments only on lines the diff shows", item.Side, start, end, item.Path)}
}

// onSide reports whether the hunk shows line n of the side: a new-file line
// for RIGHT, an old-file line for LEFT.
func onSide(h *git.Hunk, side string, n int) bool {
	for _, l := range h.Lines {
		num := l.N
		if side == "LEFT" {
			num = l.O
		}
		if num != nil && *num == n {
			return true
		}
	}
	return false
}

func init() {
	catalog.Register(&catalog.Entry{
		Type:      "suggestions",
		Guide:     guide,
		Schema:    Schema,
		GoType:    reflect.TypeOf(Block{}),
		NewFunc:   New,
		CheckFunc: check,
	})
}
