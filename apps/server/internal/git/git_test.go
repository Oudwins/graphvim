package git

import (
	"context"
	"errors"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// gitRepo spins up a temp repo with a first commit the tests can diff against.
type gitRepo struct {
	t    *testing.T
	dir  string
	base string
}

func newRepo(t *testing.T) *gitRepo {
	t.Helper()
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	run(t, dir, "config", "user.email", "test@example.com")
	run(t, dir, "config", "user.name", "test")
	g := &gitRepo{t: t, dir: dir}
	g.write("keep.txt", "unchanged\n")
	g.write("edit.txt", "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\nthirteen\nfourteen\nfifteen\nsixteen\nseventeen\neighteen\nnineteen\ntwenty\n")
	g.write("gone.txt", "will be deleted\n")
	g.write("old-name.txt", "renamed body\nline two\nline three\n")
	g.write("bin.dat", "\x00\x01\x02binary\x00\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-q", "-m", "base")
	g.base = strings.TrimSpace(string(mustOut(t, dir, "rev-parse", "HEAD")))
	return g
}

func (g *gitRepo) write(name, body string) {
	g.t.Helper()
	full := filepath.Join(g.dir, name)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		g.t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
		g.t.Fatal(err)
	}
}

func (g *gitRepo) rm(name string) {
	g.t.Helper()
	if err := os.Remove(filepath.Join(g.dir, name)); err != nil {
		g.t.Fatal(err)
	}
}

func (g *gitRepo) rename(from, to string) {
	g.t.Helper()
	if err := os.Rename(filepath.Join(g.dir, from), filepath.Join(g.dir, to)); err != nil {
		g.t.Fatal(err)
	}
}

func (g *gitRepo) commit(msg string) string {
	g.t.Helper()
	run(g.t, g.dir, "add", "-A")
	run(g.t, g.dir, "commit", "-q", "-m", msg)
	return strings.TrimSpace(string(mustOut(g.t, g.dir, "rev-parse", "HEAD")))
}

func run(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %s: %v: %s", strings.Join(args, " "), err, out)
	}
}

func mustOut(t *testing.T, dir string, args ...string) []byte {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("git %s: %v", strings.Join(args, " "), err)
	}
	return out
}

func TestDiffCoversStatusesAndLineNumbers(t *testing.T) {
	g := newRepo(t)
	// Modify (two hunks far apart), add, delete, rename-with-change, binary.
	g.write("edit.txt", "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\nthirteen\nfourteen\nfifteen\nsixteen\nseventeen\neighteen\nnineteen\nTWENTY\n")
	g.write("new.txt", "fresh\n")
	g.rm("gone.txt")
	g.rename("old-name.txt", "new-name.txt")
	g.write("new-name.txt", "renamed body\nupdated two\nline three\n")
	g.write("bin.dat", "\x00\xffdifferent\x00\n")
	head := g.commit("change")

	repo := Repo{Dir: g.dir}
	ctx := context.Background()
	base, err := repo.MergeBase(ctx, g.base, head)
	if err != nil {
		t.Fatal(err)
	}
	if base != g.base {
		t.Fatalf("merge base = %q, want %q", base, g.base)
	}
	if !repo.CommitExists(ctx, head) {
		t.Fatal("head should exist")
	}
	if repo.CommitExists(ctx, "deadbeef") {
		t.Fatal("deadbeef should not exist")
	}

	files, hunks, err := repo.Diff(ctx, g.base, head)
	if err != nil {
		t.Fatal(err)
	}

	byPath := map[string]*File{}
	for i := range files {
		byPath[files[i].Path] = &files[i]
	}
	byID := map[string]*Hunk{}
	for i := range hunks {
		byID[hunks[i].ID] = &hunks[i]
	}

	// Every hunk id is h1, h2, ... in diff order across the PR.
	for i, h := range hunks {
		want := "h" + itoa(i+1)
		if h.ID != want {
			t.Fatalf("hunk %d id = %q, want %q", i, h.ID, want)
		}
	}

	// edit.txt: modified, two hunks.
	ed := byPath["edit.txt"]
	if ed == nil || ed.Status != "modified" || ed.Binary {
		t.Fatalf("edit.txt = %+v", ed)
	}
	if len(ed.Hunks) != 2 {
		t.Fatalf("edit.txt hunks = %v, want 2", ed.Hunks)
	}
	first := byID[ed.Hunks[0]]
	if first.Lines[0].T != "-" || first.Lines[0].O == nil || *first.Lines[0].O != 1 {
		t.Fatalf("first removed line = %+v", first.Lines[0])
	}
	if first.Lines[1].T != "+" || first.Lines[1].N == nil || *first.Lines[1].N != 1 {
		t.Fatalf("first added line = %+v", first.Lines[1])
	}

	// new.txt: added.
	add := byPath["new.txt"]
	if add == nil || add.Status != "added" {
		t.Fatalf("new.txt = %+v", add)
	}

	// gone.txt: deleted.
	del := byPath["gone.txt"]
	if del == nil || del.Status != "deleted" {
		t.Fatalf("gone.txt = %+v", del)
	}

	// renamed: path = new-name, oldPath = old-name, status renamed.
	rn := byPath["new-name.txt"]
	if rn == nil || rn.Status != "renamed" || rn.OldPath != "old-name.txt" {
		t.Fatalf("new-name.txt = %+v", rn)
	}

	// bin.dat: binary.
	bin := byPath["bin.dat"]
	if bin == nil || !bin.Binary {
		t.Fatalf("bin.dat = %+v", bin)
	}
}

func TestShow(t *testing.T) {
	g := newRepo(t)
	repo := Repo{Dir: g.dir}
	text, lines, err := repo.Show(context.Background(), g.base, "keep.txt")
	if err != nil {
		t.Fatal(err)
	}
	if text != "unchanged\n" {
		t.Fatalf("text = %q", text)
	}
	if got := strings.Join(lines, "|"); got != "unchanged" {
		t.Fatalf("lines = %q", got)
	}
	// A path the commit lacks is ErrNoPath; a commit the repository lacks
	// is not.
	if _, _, err := repo.Show(context.Background(), g.base, "nope.go"); !errors.Is(err, ErrNoPath) || err.Error() != "nope.go does not exist at "+g.base[:7] {
		t.Fatalf("missing path: %v", err)
	}
	if _, _, err := repo.Show(context.Background(), strings.Repeat("0", 40), "keep.txt"); err == nil || errors.Is(err, ErrNoPath) {
		t.Fatalf("missing commit: %v", err)
	}
}

func TestParseEmpty(t *testing.T) {
	files, hunks := Parse("")
	if len(files) != 0 || len(hunks) != 0 {
		t.Fatalf("empty diff returned %d files, %d hunks", len(files), len(hunks))
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}

// describe lists each file as "oldPath>path:status:paths of its hunks".
func describe(files []File, hunks []Hunk) string {
	byID := map[string]string{}
	for _, h := range hunks {
		byID[h.ID] = h.Path
	}
	var out []string
	for _, f := range files {
		hp := []string{}
		for _, id := range f.Hunks {
			hp = append(hp, byID[id])
		}
		out = append(out, f.OldPath+">"+f.Path+":"+f.Status+":"+strings.Join(hp, ","))
	}
	return strings.Join(out, "\n")
}

func TestParseQuotedNames(t *testing.T) {
	hunk := "@@ -1 +1 @@\n-x\n+y\n"
	cases := []struct {
		name, diff, want string
	}{
		{
			"quote in name",
			"diff --git \"a/say \\\"hi\\\".txt\" \"b/say \\\"hi\\\".txt\"\nindex 1..2 100644\n--- \"a/say \\\"hi\\\".txt\"\n+++ \"b/say \\\"hi\\\".txt\"\n" + hunk,
			`say "hi".txt>say "hi".txt:modified:say "hi".txt`,
		},
		{
			"non-ASCII as GitHub quotes it",
			"diff --git \"a/caf\\303\\251.txt\" \"b/caf\\303\\251.txt\"\nindex 1..2 100644\n--- \"a/caf\\303\\251.txt\"\n+++ \"b/caf\\303\\251.txt\"\n" + hunk,
			"café.txt>café.txt:modified:café.txt",
		},
		{
			"tab in name",
			"diff --git \"a/x\\ty\" \"b/x\\ty\"\nnew file mode 100644\n--- /dev/null\n+++ \"b/x\\ty\"\n@@ -0,0 +1 @@\n+y\n",
			"x\ty>x\ty:added:x\ty",
		},
		{
			"name holding b/",
			"diff --git a/x b/y.txt b/x b/y.txt\nindex 1..2 100644\n--- a/x b/y.txt\t\n+++ b/x b/y.txt\t\n" + hunk,
			"x b/y.txt>x b/y.txt:modified:x b/y.txt",
		},
		{
			"quoted file first, then a normal one",
			"diff --git \"a/q\\\"\" \"b/q\\\"\"\n--- \"a/q\\\"\"\n+++ \"b/q\\\"\"\n" + hunk +
				"diff --git a/n.txt b/n.txt\n--- a/n.txt\n+++ b/n.txt\n" + hunk,
			"q\">q\":modified:q\"\nn.txt>n.txt:modified:n.txt",
		},
		{
			"quoted file after a normal one",
			"diff --git a/n.txt b/n.txt\n--- a/n.txt\n+++ b/n.txt\n" + hunk +
				"diff --git \"a/q\\\"\" \"b/q\\\"\"\n--- \"a/q\\\"\"\n+++ \"b/q\\\"\"\n" + hunk,
			"n.txt>n.txt:modified:n.txt\nq\">q\":modified:q\"",
		},
		{
			"quoted rename",
			"diff --git \"a/old \\\"q\\\"\" b/new.txt\nsimilarity index 100%\nrename from \"old \\\"q\\\"\"\nrename to new.txt\n",
			`old "q">new.txt:renamed:`,
		},
		{
			"rename with b/ in both names",
			"diff --git a/p b/1 b/p b/2\nsimilarity index 100%\nrename from p b/1\nrename to p b/2\n",
			"p b/1>p b/2:renamed:",
		},
		{
			"header that cannot be split keeps nothing of the previous file",
			"diff --git a/n.txt b/n.txt\n--- a/n.txt\n+++ b/n.txt\n" + hunk +
				"diff --git a/garbled\n--- a/m.txt\n+++ b/m.txt\n" + hunk,
			"n.txt>n.txt:modified:n.txt\nm.txt>m.txt:modified:m.txt",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := describe(Parse(c.diff)); got != c.want {
				t.Fatalf("got\n%s\nwant\n%s", got, c.want)
			}
		})
	}
}

func TestDiffQuotedNames(t *testing.T) {
	g := newRepo(t)
	g.write(`say "hi".txt`, "x\n")
	g.write("café.txt", "x\n")
	g.write("x b/y.txt", "x\n")
	base := g.commit("names")
	g.write(`say "hi".txt`, "y\n")
	g.write("café.txt", "y\n")
	g.write("x b/y.txt", "y\n")
	head := g.commit("edit")
	files, hunks, err := Repo{Dir: g.dir}.Diff(context.Background(), base, head)
	if err != nil {
		t.Fatal(err)
	}
	want := "café.txt>café.txt:modified:café.txt\nsay \"hi\".txt>say \"hi\".txt:modified:say \"hi\".txt\nx b/y.txt>x b/y.txt:modified:x b/y.txt"
	if got := describe(files, hunks); got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
}

// The user's git config, attributes and environment must not change what
// Diff parses: which files come out, their hunks and lines.
func TestDiffIgnoresUserConfig(t *testing.T) {
	g := newRepo(t)
	// A committed attribute naming a diff driver, a nested repo as a
	// submodule, a non-ASCII name, a subdirectory, and two files to rename.
	g.write(".gitattributes", "*.txt diff=drv\n")
	g.write("dir/x.txt", "in a subdirectory\n")
	g.write("café.txt", "x\n")
	g.write("second.txt", "alpha\nbeta\ngamma\n")
	sub := filepath.Join(g.dir, "sub")
	os.MkdirAll(sub, 0o755)
	run(t, sub, "init", "-q")
	run(t, sub, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "1")
	base := g.commit("setup")

	g.write("edit.txt", "ONE\n\nthree\nfour\nfive\nsix\nseven\n\nnine\nten\neleven\ntwelve\nthirteen\nfourteen\nfifteen\nsixteen\nseventeen\neighteen\nnineteen\nTWENTY\n")
	g.write("dir/x.txt", "changed\n")
	g.write("café.txt", "y\n")
	g.write("bin.dat", "\x00\xffdifferent\x00\n")
	g.rename("old-name.txt", "new-name.txt")
	g.write("new-name.txt", "renamed body\nupdated two\nline three\n")
	g.rename("second.txt", "moved.txt")
	g.write("moved.txt", "alpha\nBETA\ngamma\n")
	run(t, sub, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "2")
	head := g.commit("change")

	repo := Repo{Dir: g.dir}
	ctx := context.Background()
	want, wantHunks, err := repo.Diff(ctx, base, head)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(describe(want, wantHunks), "sub>sub:modified:sub") || !strings.Contains(describe(want, wantHunks), "second.txt>moved.txt:renamed") {
		t.Fatalf("fixture lacks a submodule or rename:\n%s", describe(want, wantHunks))
	}

	write := func(name, body string) string {
		p := filepath.Join(t.TempDir(), name)
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	allBinary := write("attributes", "* -diff\n")
	order := write("order", "sub\nmoved.txt\nedit.txt\n")
	for _, kv := range [][2]string{
		{"diff.noprefix", "true"},
		{"diff.mnemonicPrefix", "true"},
		{"diff.srcPrefix", "x/"},
		{"diff.dstPrefix", "y/"},
		{"diff.relative", "true"},
		{"diff.external", "echo"},
		{"diff.suppressBlankEmpty", "true"},
		{"diff.algorithm", "patience"},
		{"diff.indentHeuristic", "false"},
		{"diff.context", "0"},
		{"diff.interHunkContext", "10"},
		{"diff.orderFile", order},
		{"diff.renames", "false"},
		{"diff.renameLimit", "1"},
		{"diff.ignoreSubmodules", "all"},
		{"diff.submodule", "log"},
		{"diff.drv.textconv", "tr a-z A-Z <"},
		{"diff.drv.command", "echo"},
		{"diff.drv.algorithm", "patience"},
		{"submodule.sub.ignore", "all"},
		{"color.diff", "always"},
		{"color.ui", "always"},
		{"core.quotePath", "true"},
		{"core.abbrev", "4"},
		{"core.bigFileThreshold", "1"},
		{"core.attributesFile", allBinary},
	} {
		run(t, g.dir, "config", kv[0], kv[1])
	}
	// The working tree's attributes are not the PR's.
	g.write(".gitattributes", "* -diff\n")
	// A replace ref swaps edit.txt's new content for another blob.
	blob := strings.TrimSpace(string(mustOut(t, g.dir, "rev-parse", head+":edit.txt")))
	other := strings.TrimSpace(string(mustOut(t, g.dir, "rev-parse", base+":keep.txt")))
	run(t, g.dir, "replace", blob, other)
	// The daemon's environment: a global config, diff options and an
	// external diff.
	t.Setenv("GIT_CONFIG_GLOBAL", write("gitconfig", "[diff]\n\tnoprefix = true\n\tcontext = 1\n[core]\n\tbigFileThreshold = 1\n"))
	t.Setenv("GIT_DIFF_OPTS", "--unified=0")
	t.Setenv("GIT_EXTERNAL_DIFF", "echo")
	t.Setenv("GIT_CONFIG_PARAMETERS", "'diff.noprefix'='true'")
	t.Setenv("GIT_DIR", t.TempDir())

	// Run from a subdirectory: paths stay relative to the repo root.
	files, hunks, err := Repo{Dir: filepath.Join(g.dir, "dir")}.Diff(ctx, base, head)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(files, want) || !reflect.DeepEqual(hunks, wantHunks) {
		t.Fatalf("with config\n%s\nwithout\n%s", describe(files, hunks), describe(want, wantHunks))
	}
	for _, f := range files {
		if f.Path == "bin.dat" && len(f.NewBlob) != 40 {
			t.Fatalf("bin.dat blob = %q, want a full id", f.NewBlob)
		}
	}
	// Show reads the blob as stored: no textconv, no replace ref.
	text, _, err := Repo{Dir: g.dir}.Show(ctx, head, "edit.txt")
	if err != nil || !strings.HasPrefix(text, "ONE\n") {
		t.Fatalf("show = %q, %v", text, err)
	}
}

// A path whose type changes is one file carrying both blocks' hunks.
func TestDiffTypeChange(t *testing.T) {
	g := newRepo(t)
	g.write("empty.txt", "")
	g.write("was-link-target", "x\n")
	if err := os.Symlink("was-link-target", filepath.Join(g.dir, "link")); err != nil {
		t.Fatal(err)
	}
	base := g.commit("types")
	// file to symlink, symlink to file, empty file to symlink, binary file
	// to symlink.
	for _, name := range []string{"keep.txt", "empty.txt", "bin.dat"} {
		g.rm(name)
		if err := os.Symlink("target-of-"+name, filepath.Join(g.dir, name)); err != nil {
			t.Fatal(err)
		}
	}
	g.rm("link")
	g.write("link", "now a file\n")
	head := g.commit("change types")
	files, hunks, err := Repo{Dir: g.dir}.Diff(context.Background(), base, head)
	if err != nil {
		t.Fatal(err)
	}
	want := strings.Join([]string{
		"bin.dat>bin.dat:typechanged:bin.dat",
		"empty.txt>empty.txt:typechanged:empty.txt",
		"keep.txt>keep.txt:typechanged:keep.txt,keep.txt",
		"link>link:typechanged:link,link",
	}, "\n")
	if got := describe(files, hunks); got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
	for _, f := range files {
		if f.Binary != (f.Path == "bin.dat") {
			t.Fatalf("%s binary = %v", f.Path, f.Binary)
		}
		if f.Path == "bin.dat" && (len(f.OldBlob) != 40 || strings.Trim(f.NewBlob, "0") != "") {
			t.Fatalf("bin.dat blobs = %q %q", f.OldBlob, f.NewBlob)
		}
	}
}

// A binary file carries its blob ids, so two versions of it differ.
func TestParseBinaryBlobs(t *testing.T) {
	files, _ := Parse("diff --git a/i.png b/i.png\nindex 1111111..2222222 100644\nBinary files a/i.png and b/i.png differ\n" +
		"diff --git a/t.txt b/t.txt\nindex 3333333..4444444 100644\n--- a/t.txt\n+++ b/t.txt\n@@ -1 +1 @@\n-x\n+y\n")
	if files[0].OldBlob != "1111111" || files[0].NewBlob != "2222222" || !files[0].Binary {
		t.Fatalf("binary = %+v", files[0])
	}
	if files[1].OldBlob != "" || files[1].NewBlob != "" {
		t.Fatalf("text file keeps no blobs: %+v", files[1])
	}
}

// Parse takes untrusted text (GitHub's diff of anyone's PR): no input may
// make it panic. Mutates and truncates real diffs with a fixed seed.
func TestParseNeverPanics(t *testing.T) {
	g := newRepo(t)
	g.write("edit.txt", "ONE\ntwo\n")
	g.write(`q "x".txt`, "q\n")
	g.rename("old-name.txt", "new name.txt")
	g.write("bin.dat", "\x00\xff\n")
	head := g.commit("change")
	real := string(mustOut(t, g.dir, "-c", "core.quotePath=true", "diff", "--full-index", g.base, head))
	seeds := []string{
		real,
		"diff --git a/x \"b/y\"\n",
		"diff --git a/x b/y\"\n",
		"diff --git \"a/x\n",
		"diff --git \"a/x\" \"b/x\"\nrename from \"bad\nrename to \"\\777\"\n--- \"a\n+++ \"b\n@@ -99999999999999999999 +1 @@\n+x\n",
		"diff --git a/x b/x\nindex ..\nindex \nBinary files \nGIT binary patch\n@@ -1 +1 @@\n",
	}
	pieces := []string{"diff --git ", "\"", "\\", " \"", "a/", "b/", "\n", "@@ -1,2 +3,4 @@", "+", "-", " ", "\t", "rename from ", "rename to ", "--- ", "+++ ", "index ", "..", "Binary files ", "/dev/null", "\\303"}
	rng := rand.New(rand.NewSource(1))
	parse := func(in string) {
		defer func() {
			if r := recover(); r != nil {
				t.Fatalf("Parse panicked on %q: %v", in, r)
			}
		}()
		Parse(in)
	}
	for _, s := range seeds {
		for i := 0; i <= len(s); i++ {
			parse(s[:i])
		}
	}
	for range 20000 {
		b := []byte(seeds[rng.Intn(len(seeds))])
		for range 1 + rng.Intn(8) {
			at := 0
			if len(b) > 0 {
				at = rng.Intn(len(b))
			}
			switch rng.Intn(4) {
			case 0:
				b = append(b[:at:at], append([]byte(pieces[rng.Intn(len(pieces))]), b[at:]...)...)
			case 1:
				b = append(b[:at:at], b[min(len(b), at+1+rng.Intn(8)):]...)
			case 2:
				if len(b) > 0 {
					b[at] = byte(rng.Intn(256))
				}
			case 3:
				b = b[:at]
			}
		}
		parse(string(b))
	}
}

func TestFetchDoesNotRecurseIntoSubmodules(t *testing.T) {
	// The user's config asks fetch to recurse into submodules.
	global := filepath.Join(t.TempDir(), "gitconfig")
	if err := os.WriteFile(global, []byte("[fetch]\n\trecurseSubmodules = yes\n[protocol \"file\"]\n\tallow = always\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_GLOBAL", global)

	lib := newRepo(t)
	src := newRepo(t)
	run(t, src.dir, "submodule", "add", "-q", lib.dir, "lib")
	src.commit("add lib")
	clone := filepath.Join(t.TempDir(), "clone")
	run(t, src.dir, "clone", "-q", src.dir, clone)
	run(t, clone, "submodule", "update", "-q", "--init")
	// A fetch inside the submodule now fails.
	run(t, filepath.Join(clone, "lib"), "remote", "set-url", "origin", filepath.Join(t.TempDir(), "missing"))

	run(t, filepath.Join(src.dir, "lib"), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "2")
	head := src.commit("move lib")

	repo := Repo{Dir: clone}
	if err := repo.Fetch(context.Background(), "origin", head); err != nil {
		t.Fatal(err)
	}
	if !repo.CommitExists(context.Background(), head) {
		t.Fatal("head not fetched")
	}
}

// Parse keeps everything the diff states about a file and a line: modes from
// every header that gives them, copies, the missing final newline on the
// side it belongs to, and bytes that are not UTF-8.
func TestParseKeepsModesNewlinesAndBytes(t *testing.T) {
	files, hunks := Parse(strings.Join([]string{
		"diff --git a/same b/same",
		"index 1111111..2222222 100755",
		"--- a/same",
		"+++ b/same",
		"@@ -1 +1 @@",
		"-old",
		"\\ No newline at end of file",
		"+new",
		"diff --git a/flip b/flip",
		"old mode 100644",
		"new mode 100755",
		"diff --git a/added b/added",
		"new file mode 120000",
		"index 0000000..3333333",
		"--- /dev/null",
		"+++ b/added",
		"@@ -0,0 +1 @@",
		"+target",
		"\\ No newline at end of file",
		"diff --git a/gone b/gone",
		"deleted file mode 160000",
		"index 4444444..0000000",
		"--- a/gone",
		"+++ /dev/null",
		"@@ -1 +0,0 @@",
		"-Subproject commit 4444444444444444444444444444444444444444",
		"diff --git a/src b/copy",
		"similarity index 100%",
		"copy from src",
		"copy to copy",
		"diff --git a/latin b/latin",
		"index 5555555..6666666 100644",
		"--- a/latin",
		"+++ b/latin",
		"@@ -1 +1 @@",
		"-caf\xe9",
		"+caf\xe8\r",
		"",
	}, "\n"))
	type got struct{ Path, OldPath, Status, OldMode, NewMode string }
	var gotFiles []got
	for _, f := range files {
		gotFiles = append(gotFiles, got{f.Path, f.OldPath, f.Status, f.OldMode, f.NewMode})
	}
	wantFiles := []got{
		{"same", "same", "modified", "100755", "100755"},
		{"flip", "flip", "modified", "100644", "100755"},
		{"added", "added", "added", "", "120000"},
		{"gone", "gone", "deleted", "160000", ""},
		{"copy", "src", "copied", "", ""},
		{"latin", "latin", "modified", "100644", "100644"},
	}
	if !reflect.DeepEqual(gotFiles, wantFiles) {
		t.Fatalf("files\n%+v\nwant\n%+v", gotFiles, wantFiles)
	}
	same := hunks[0].Lines
	if !same[0].NoNewline || same[1].NoNewline {
		t.Fatalf("same: the old side has no final newline, the new one has: %+v", same)
	}
	if added := hunks[1].Lines; len(added) != 1 || !added[0].NoNewline {
		t.Fatalf("added = %+v", added)
	}
	latin := hunks[3].Lines
	if latin[0].Text != "caf�" || string(latin[0].Raw) != "caf\xe9" || string(latin[1].Raw) != "caf\xe8\r" {
		t.Fatalf("latin = %+v", latin)
	}
	if same[0].Raw != nil {
		t.Fatal("a UTF-8 line keeps no raw bytes")
	}
}

// Paths that are not valid UTF-8 get a form of their own: two of them that
// differ only in such a byte stay apart, and so does a valid name that reads
// like an escaped one. Show finds each by that form.
func TestDiffPathsThatAreNotUTF8(t *testing.T) {
	g := newRepo(t)
	// The macOS file system takes only UTF-8 names, so the files go
	// straight into the index.
	names := map[string]string{"a\xff.txt": "ff\n", "a\xfe.txt": "fe\n", `a\xff.txt`: "literal\n", "b\\\xff.txt": "backslash\n"}
	for name, body := range names {
		cmd := exec.Command("git", "hash-object", "-w", "--stdin")
		cmd.Dir = g.dir
		cmd.Stdin = strings.NewReader(body)
		blob, err := cmd.Output()
		if err != nil {
			t.Fatal(err)
		}
		run(t, g.dir, "update-index", "--add", "--cacheinfo", "100644,"+strings.TrimSpace(string(blob))+","+name)
	}
	run(t, g.dir, "commit", "-q", "-m", "names")
	head := strings.TrimSpace(string(mustOut(t, g.dir, "rev-parse", "HEAD")))
	repo := Repo{Dir: g.dir}
	files, hunks, err := repo.Diff(context.Background(), g.base, head)
	if err != nil {
		t.Fatal(err)
	}
	want := `a\\xff.txt>a\\xff.txt:added:a\\xff.txt` + "\n" +
		`a\xfe.txt>a\xfe.txt:added:a\xfe.txt` + "\n" +
		`a\xff.txt>a\xff.txt:added:a\xff.txt` + "\n" +
		`b\\\xff.txt>b\\\xff.txt:added:b\\\xff.txt`
	if got := describe(files, hunks); got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
	for _, f := range files {
		real := RealPath(f.Path)
		if EscapePath(real) != f.Path {
			t.Fatalf("%q does not round-trip", f.Path)
		}
		text, _, err := repo.Show(context.Background(), head, f.Path)
		if err != nil || text != names[real] {
			t.Fatalf("Show(%q) = %q, %v; want %q", f.Path, text, err, names[real])
		}
	}
}

func TestEscapePath(t *testing.T) {
	for in, want := range map[string]string{
		"plain/café.txt": "plain/café.txt",
		`win\dir`:        `win\dir`,
		"a\xff":          `a\xff`,
		`a\xff`:          `a\\xff`,
		`a\\b`:           `a\\\b`,
		"a\\\xff":        `a\\\xff`,
		`end\`:           `end\`,
		"\xe2\x82":       `\xe2\x82`,
	} {
		if got := EscapePath(in); got != want {
			t.Errorf("EscapePath(%q) = %q, want %q", in, got, want)
		}
		if got := RealPath(want); got != in {
			t.Errorf("RealPath(%q) = %q, want %q", want, got, in)
		}
	}
	// Any bytes round-trip, and distinct paths keep distinct forms.
	r := rand.New(rand.NewSource(1))
	seen := map[string]string{}
	alphabet := []byte{'\\', 'x', 'f', '0', 'a', 0xff, 0xc3, 0xa9, '/'}
	for range 20000 {
		b := make([]byte, r.Intn(6))
		for i := range b {
			b[i] = alphabet[r.Intn(len(alphabet))]
		}
		p := string(b)
		e := EscapePath(p)
		if RealPath(e) != p {
			t.Fatalf("RealPath(EscapePath(%q)) = %q", p, RealPath(e))
		}
		if other, ok := seen[e]; ok && other != p {
			t.Fatalf("%q and %q share %q", p, other, e)
		}
		seen[e] = p
	}
}
