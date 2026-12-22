package cli

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/Oudwins/graphvim/apps/server/internal/api"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/all"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog/section"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/recipes"
	"github.com/Oudwins/graphvim/apps/server/internal/skill"
)

func setupPrepare(fs *flag.FlagSet) func(*app, []string) error {
	repo := fs.String("repo", ".", "local checkout of the PR's repository")
	return func(a *app, pos []string) error {
		if err := want(pos, 1, "<pr>"); err != nil {
			return err
		}
		pr, err := parsePR(pos[0])
		if err != nil {
			return err
		}
		dir := *repo
		if !filepath.IsAbs(dir) {
			wd, err := a.getwd()
			if err != nil {
				return err
			}
			dir = filepath.Join(wd, dir)
		}
		if pr.Owner == "" {
			owner, repo, err := a.repoOf(context.Background(), dir)
			if err != nil {
				return err
			}
			list, err := a.listPRs()
			if err != nil {
				return err
			}
			pr = storedKey(list, paths.NewPR(owner, repo, pr.Number))
		}
		c, err := a.ensure()
		if err != nil {
			return err
		}
		body, _ := json.Marshal(api.PrepareInput{RepoDir: dir})
		var res api.PrepareResult
		if err := c.do("POST", prPath(pr)+"/prepare", body, &res); err != nil {
			return err
		}
		printPrepare(a.stdout, pageURL(a.addr, pr), res)
		return nil
	}
}

func printPrepare(w io.Writer, page string, res api.PrepareResult) {
	fmt.Fprintf(w, "page: %s\n", page)
	fmt.Fprintf(w, "pr:   %s (%s) +%d -%d\n", printable(res.Pr.Title), res.Pr.URL, res.Pr.Additions, res.Pr.Deletions)
	switch res.Diff {
	case prs.DiffNew:
		fmt.Fprint(w, "diff: first prepare; the page shows a Description tab and a Review tab holding every hunk and every file without hunks, until you write a tab with the id description or review.\n\n")
	case prs.DiffUnchanged:
		fmt.Fprint(w, "diff: unchanged since the last prepare; the existing tabs still hold.\n\n")
	default:
		fmt.Fprint(w, "diff: changed since the last prepare. Unchanged hunks kept their ids; changed and new hunks got new ids.\n"+
			"Every written tab is now marked stale: the page hides the blocks in them that no longer validate\n"+
			"('graphvim show <pr>' lists them). Putting a tab again (or removing it) clears its mark; block put, mv and rm keep it.\n\n")
	}
	if len(res.Files) == 0 {
		fmt.Fprintln(w, "the PR changes no files")
	}
	hunks := map[string]git.Hunk{}
	for _, h := range res.Hunks {
		hunks[h.ID] = h
	}
	for _, f := range res.Files {
		added, removed := 0, 0
		for _, id := range f.Hunks {
			for _, l := range hunks[id].Lines {
				switch l.T {
				case "+":
					added++
				case "-":
					removed++
				}
			}
		}
		from, binary := "", ""
		if f.Status == "renamed" || f.Status == "copied" {
			from = " (from " + printable(f.OldPath) + ")"
		}
		if f.Binary {
			binary = ", binary"
		}
		fmt.Fprintf(w, "%s%s [%s%s] +%d -%d\n", printable(f.Path), from, f.Status, binary, added, removed)
		for _, id := range f.Hunks {
			h := hunks[id]
			fmt.Fprintf(w, "  %s\t%d lines\t%s\n", h.ID, len(h.Lines), printable(h.Header))
		}
	}
}

func (a *app) snapshot(prArg string) (paths.PR, doc.Snapshot, error) {
	pr, err := a.resolvePR(prArg)
	if err != nil {
		return pr, doc.Snapshot{}, err
	}
	c, err := a.ensure()
	if err != nil {
		return pr, doc.Snapshot{}, err
	}
	var raw json.RawMessage
	if err := c.do("GET", prPath(pr)+"/doc", nil, &raw); err != nil {
		return pr, doc.Snapshot{}, err
	}
	// The snapshot decodes through doc.Tab, so blocks come back typed.
	var snap doc.Snapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		return pr, doc.Snapshot{}, err
	}
	return pr, snap, nil
}

func setupShow(fs *flag.FlagSet) func(*app, []string) error {
	tab := fs.String("tab", "", "print this tab as JSON (the shape `tab put` takes) instead of the outline")
	return func(a *app, pos []string) error {
		if err := want(pos, 1, "<pr>"); err != nil {
			return err
		}
		pr, snap, err := a.snapshot(pos[0])
		if err != nil {
			return err
		}
		if *tab != "" {
			for _, t := range snap.Tabs {
				if t.ID == *tab {
					out, err := json.MarshalIndent(struct {
						Schema string `json:"$schema"`
						doc.Tab
					}{api.TabSchema.ID, t}, "", "  ")
					if err != nil {
						return err
					}
					fmt.Fprintln(a.stdout, string(out))
					return nil
				}
			}
			return fmt.Errorf("no tab %q", *tab)
		}
		// A base built from GitHub alone has no merge base.
		mergeBase := "no checkout (built from GitHub; excerpts cannot be read)"
		if snap.Pr.MergeBaseOid != "" {
			mergeBase = "merge base " + short(snap.Pr.MergeBaseOid)
		}
		fmt.Fprintf(a.stdout, "%s (%s)\npage: %s\nhead %s, %s, %s\n\n", printable(snap.Pr.Title), snap.Pr.URL, pageURL(a.addr, pr), short(snap.Pr.HeadOid), mergeBase, count(len(snap.Hunks), "hunk"))
		if snap.Stale {
			fmt.Fprint(a.stdout, "the doc is stale: the diff changed after tabs marked (stale) were written. Put them again with tab put, or remove them.\n\n")
		}
		printTabs(a.stdout, snap.Tabs)
		if len(snap.Issues) > 0 {
			fmt.Fprintln(a.stdout, "\nissues:")
			for _, iss := range snap.Issues {
				fmt.Fprintf(a.stdout, "  %s: %s\n", iss.Path, printable(iss.Message))
			}
		}
		return nil
	}
}

// printable escapes the control characters (but tab) in text that comes
// from a PR, its author's file names, title and code among it, so printing
// it cannot drive the terminal.
func printable(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r == '\t' || r >= 0x20 && r != 0x7f && (r < 0x80 || r >= 0xa0) {
			b.WriteRune(r)
		} else {
			fmt.Fprintf(&b, "\\x%02x", r)
		}
	}
	return b.String()
}

// count is "1 hunk", "2 hunks".
func count(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	return strconv.Itoa(n) + " " + noun + "s"
}

func short(oid string) string {
	if len(oid) > 12 {
		return oid[:12]
	}
	return oid
}

func printTabs(w io.Writer, tabs []doc.Tab) {
	for i, t := range tabs {
		printTab(w, i, t)
	}
}

func printTab(w io.Writer, i int, t doc.Tab) {
	mark := ""
	if t.Stale {
		mark = " (stale)"
	}
	fmt.Fprintf(w, "tabs[%d] %s %q%s\n", i, t.ID, t.Title, mark)
	printBlocks(w, t.Blocks, "  ")
}

func printBlocks(w io.Writer, blocks []catalog.Block, indent string) {
	for _, b := range blocks {
		if s, ok := b.(*section.Block); ok {
			fmt.Fprintf(w, "%s%s %s %q\n", indent, b.BlockID(), b.BlockType(), s.Title)
			printBlocks(w, s.Blocks, indent+"  ")
			continue
		}
		fmt.Fprintf(w, "%s%s %s\n", indent, b.BlockID(), b.BlockType())
	}
}

func setupDiff(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		if len(pos) < 1 {
			return usageError("want <pr> [hunk...]")
		}
		_, snap, err := a.snapshot(pos[0])
		if err != nil {
			return err
		}
		pick := map[string]bool{}
		for _, id := range pos[1:] {
			pick[id] = true
		}
		found := 0
		for _, h := range snap.Hunks {
			if len(pick) > 0 && !pick[h.ID] {
				continue
			}
			found++
			printHunk(a.stdout, h)
		}
		if found < len(pick) {
			return fmt.Errorf("unknown hunk in %s", strings.Join(pos[1:], " "))
		}
		if len(snap.Hunks) == 0 {
			fmt.Fprintln(a.stdout, "the PR has no hunks: it changes no lines of text")
		}
		return nil
	}
}

func printHunk(w io.Writer, h git.Hunk) {
	fmt.Fprintf(w, "%s %s %s\n", h.ID, printable(h.Path), printable(h.Header))
	num := func(n *int) string {
		if n == nil {
			return ""
		}
		return strconv.Itoa(*n)
	}
	for _, l := range h.Lines {
		fmt.Fprintf(w, "%6s %6s %s%s\n", num(l.O), num(l.N), l.T, printable(l.Text))
	}
	fmt.Fprintln(w)
}

// readInput reads a file argument, or stdin for "-".
func (a *app) readInput(name string) ([]byte, error) {
	if name == "-" {
		return io.ReadAll(a.stdin)
	}
	return os.ReadFile(name)
}

// writeDoc sends a doc write and prints the resulting outline of tab.
func (a *app) writeDoc(prArg, method, path string, body []byte, tab string) error {
	pr, err := a.resolvePR(prArg)
	if err != nil {
		return err
	}
	c, err := a.ensure()
	if err != nil {
		return err
	}
	var raw json.RawMessage
	if err := c.do(method, prPath(pr)+path, body, &raw); err != nil {
		return err
	}
	var d api.DocEvent
	if err := json.Unmarshal(raw, &d); err != nil {
		return err
	}
	for i, t := range d.Tabs {
		if t.ID == tab {
			printTab(a.stdout, i, t)
			return nil
		}
	}
	printTabs(a.stdout, d.Tabs)
	return nil
}

func setupTabPut(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		if err := want(pos, 2, "<pr> <file|->"); err != nil {
			return err
		}
		body, err := a.readInput(pos[1])
		if err != nil {
			return err
		}
		var tab struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(body, &tab); err != nil {
			return fmt.Errorf("%s: %w", pos[1], err)
		}
		if tab.ID == "" {
			return errors.New(`the tab JSON needs an "id"`)
		}
		return a.writeDoc(pos[0], "PUT", "/tabs/"+url.PathEscape(tab.ID), body, tab.ID)
	}
}

func setupTabRm(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		if err := want(pos, 2, "<pr> <tab>"); err != nil {
			return err
		}
		return a.writeDoc(pos[0], "DELETE", "/tabs/"+url.PathEscape(pos[1]), nil, "")
	}
}

func setupBlockPut(fs *flag.FlagSet) func(*app, []string) error {
	position := fs.Int("position", -1, "index among the tab's top-level blocks to put the block at, moving a replaced one there (default: a replaced block keeps its place, a new one is appended)")
	return func(a *app, pos []string) error {
		if err := want(pos, 3, "<pr> <tab> <file|->"); err != nil {
			return err
		}
		body, err := a.readInput(pos[2])
		if err != nil {
			return err
		}
		path := "/tabs/" + url.PathEscape(pos[1]) + "/blocks"
		if *position >= 0 {
			path += "?position=" + strconv.Itoa(*position)
		}
		return a.writeDoc(pos[0], "POST", path, body, pos[1])
	}
}

func setupBlockMv(fs *flag.FlagSet) func(*app, []string) error {
	position := fs.Int("position", -1, "index among the target tab's top-level blocks (default: append)")
	return func(a *app, pos []string) error {
		if err := want(pos, 4, "<pr> <tab> <block> <to-tab>"); err != nil {
			return err
		}
		in := api.MoveBlockInput{ToTab: pos[3]}
		if *position >= 0 {
			in.Position = position
		}
		body, _ := json.Marshal(in)
		return a.writeDoc(pos[0], "POST", "/tabs/"+url.PathEscape(pos[1])+"/blocks/"+url.PathEscape(pos[2])+"/move", body, pos[3])
	}
}

func setupBlockRm(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		if err := want(pos, 3, "<pr> <tab> <block>"); err != nil {
			return err
		}
		return a.writeDoc(pos[0], "DELETE", "/tabs/"+url.PathEscape(pos[1])+"/blocks/"+url.PathEscape(pos[2]), nil, pos[1])
	}
}

func setupMediaPut(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		if err := want(pos, 2, "<pr> <file>"); err != nil {
			return err
		}
		file := pos[1]
		if !filepath.IsAbs(file) {
			wd, err := a.getwd()
			if err != nil {
				return err
			}
			file = filepath.Join(wd, file)
		}
		pr, err := a.resolvePR(pos[0])
		if err != nil {
			return err
		}
		c, err := a.ensure()
		if err != nil {
			return err
		}
		body, _ := json.Marshal(api.MediaInput{Path: file})
		var res api.Media
		if err := c.do("POST", prPath(pr)+"/media", body, &res); err != nil {
			return err
		}
		alt := strings.NewReplacer("[", `\[`, "]", `\]`, `\`, `\\`).Replace(filepath.Base(file))
		fmt.Fprintf(a.stdout, "![%s](%s)\n", alt, res.URL)
		return nil
	}
}

func setupRecipe(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		switch len(pos) {
		case 0:
			fmt.Fprintln(a.stdout, "recipes (default: build these unless the user asks otherwise):")
			for _, name := range recipes.List() {
				mark := ""
				if recipes.IsDefault(name) {
					mark = "  (default)"
				}
				fmt.Fprintf(a.stdout, "  %s%s\n", name, mark)
			}
			fmt.Fprintln(a.stdout, "\nRun 'graphvim recipe <name>' to read one.")
			return nil
		case 1:
			md := recipes.Get(pos[0])
			if md == "" {
				return fmt.Errorf("no recipe %q; run 'graphvim recipe' for the list", pos[0])
			}
			fmt.Fprint(a.stdout, md)
			return nil
		}
		return usageError("want at most one recipe name")
	}
}

func setupGuide(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		switch len(pos) {
		case 0:
			fmt.Fprintln(a.stdout, "block types:")
			for _, t := range catalog.Types() {
				fmt.Fprintf(a.stdout, "  %s\n", t)
			}
			fmt.Fprintln(a.stdout, "\nRun 'graphvim guide <type>' for a block's guide and JSON Schema.")
			return nil
		case 1:
			e := catalog.Get(pos[0])
			if e == nil {
				return fmt.Errorf("no block type %q; run 'graphvim guide' for the list", pos[0])
			}
			schema, err := e.JSONSchema()
			if err != nil {
				return err
			}
			out, err := json.MarshalIndent(schema, "", "  ")
			if err != nil {
				return err
			}
			fmt.Fprintf(a.stdout, "%s\n## JSON Schema\n\n```json\n%s\n```\n", strings.TrimRight(e.Guide, "\n")+"\n", out)
			return nil
		}
		return usageError("want at most one block type")
	}
}

func setupSchema(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		switch len(pos) {
		case 0:
			fmt.Fprintln(a.stdout, "file schemas (a file's \"$schema\" key must be its URL):")
			for _, f := range api.FileSchemas {
				fmt.Fprintf(a.stdout, "  %-6s %s\n", f.Name, f.ID)
			}
			fmt.Fprintln(a.stdout, "\nRun 'graphvim schema <name>' to print one.")
			return nil
		case 1:
			for _, f := range api.FileSchemas {
				if f.Name == pos[0] {
					out, err := api.MarshalFileSchema(f)
					if err != nil {
						return err
					}
					_, err = a.stdout.Write(out)
					return err
				}
			}
			return fmt.Errorf("no file schema %q; run 'graphvim schema' for the list", pos[0])
		}
		return usageError("want at most one schema name")
	}
}

func setupURL(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		if err := want(pos, 1, "<pr>"); err != nil {
			return err
		}
		pr, err := a.resolvePR(pos[0])
		if err != nil {
			return err
		}
		fmt.Fprintln(a.stdout, pageURL(a.addr, pr))
		return nil
	}
}

func setupVersion(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		fmt.Fprintln(a.stdout, Version)
		return nil
	}
}

func setupSkillInstall(fs *flag.FlagSet) func(*app, []string) error {
	dir := fs.String("dir", "~/.claude/skills", "skills directory; the skill goes in <dir>/"+skill.Name)
	return func(a *app, pos []string) error {
		if err := want(pos, 0, "no arguments"); err != nil {
			return err
		}
		d := *dir
		if d == "~" || strings.HasPrefix(d, "~/") {
			home, err := os.UserHomeDir()
			if err != nil {
				return err
			}
			d = filepath.Join(home, strings.TrimPrefix(d, "~"))
		}
		path, err := skill.Install(d)
		if err != nil {
			return err
		}
		fmt.Fprintln(a.stdout, path)
		return nil
	}
}
