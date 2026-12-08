package cli

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"flag"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/api"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/prs/prstest"
	"github.com/Oudwins/graphvim/apps/server/internal/watch"
)

func TestParsePR(t *testing.T) {
	cases := []struct {
		in   string
		want paths.PR
		bad  bool
	}{
		{"https://github.com/acme/widgets/pull/7", paths.PR{Owner: "acme", Repo: "widgets", Number: 7}, false},
		{"https://github.com/acme/widgets/pull/7/files", paths.PR{Owner: "acme", Repo: "widgets", Number: 7}, false},
		{"acme/widgets#7", paths.PR{Owner: "acme", Repo: "widgets", Number: 7}, false},
		{"7", paths.PR{Number: 7}, false},
		// One PR, one key, as the API keys it (api.parsePR).
		{"https://github.com/Acme/Widgets/pull/7", prstest.PR, false},
		{"ACME/widgets#7", prstest.PR, false},
		{"0", paths.PR{}, true},
		{"https://github.com/acme/widgets/issues/7", paths.PR{}, true},
		{"acme/widgets/7", paths.PR{}, true},
		{"../x#1", paths.PR{}, true},
	}
	for _, c := range cases {
		t.Run(c.in, func(t *testing.T) {
			got, err := parsePR(c.in)
			if c.bad != (err != nil) || got != c.want {
				t.Fatalf("parsePR(%q) = %+v, %v", c.in, got, err)
			}
		})
	}
}

type testCLI struct {
	t     *testing.T
	addr  string
	fix   *prstest.Fixture
	stdin string
	// repo is how gh names the fixture's checkout.
	repo [2]string
}

func newTestCLI(t *testing.T) *testCLI {
	t.Helper()
	fix := prstest.NewFixture(t)
	stores := prs.New(t.TempDir(), fix.GitHub.Reader())
	cache := t.TempDir()
	w := watch.New(func(p github.PR) string { return filepath.Join(cache, p.Repo+".json") })
	w.FetchSnapshot = func(context.Context, github.PR) (github.Snapshot, error) {
		return github.Snapshot{}, errors.New("offline")
	}
	srv := httptest.NewUnstartedServer(nil)
	srv.Start()
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	in := inbox.New(t.Context(), filepath.Join(cache, "inbox.json"), filepath.Join(cache, "inbox-read.json"), filepath.Join(cache, "config.json"), func(context.Context) (github.Inbox, error) {
		return github.Inbox{}, errors.New("offline")
	}, stores)
	srv.Config.Handler = newHandler(u.Port(), w, stores, in, newAgents(stores.Root, u.Host, stores), testOutbox(t, cache))
	return &testCLI{t: t, addr: u.Host, fix: fix, repo: [2]string{"Acme", "Widgets"}}
}

func (c *testCLI) run(args ...string) (int, string, string) {
	c.t.Helper()
	var stdout, stderr bytes.Buffer
	a := &app{
		stdin: strings.NewReader(c.stdin), stdout: &stdout, stderr: &stderr,
		startDaemon: func(string) error { return errors.New("must not start a daemon") },
		repoOf: func(_ context.Context, dir string) (string, string, error) {
			if dir != c.fix.Repo.Dir {
				return "", "", errors.New("unexpected dir " + dir)
			}
			return c.repo[0], c.repo[1], nil
		},
		getwd: func() (string, error) { return c.fix.Repo.Dir, nil },
	}
	code := a.run(append([]string{"--addr", c.addr}, args...))
	return code, stdout.String(), stderr.String()
}

func TestCommands(t *testing.T) {
	c := newTestCLI(t)
	dir := t.TempDir()
	write := func(name, content string) string {
		p := filepath.Join(dir, name)
		os.WriteFile(p, []byte(content), 0o644)
		return p
	}
	good := write("good.json", tabFile+`"id":"risks","title":"Risks","blocks":[{"type":"prose","markdown":"x"},{"type":"findings","items":[{"title":"t","severity":"high","note":"n","refs":[{"hunk":"h1","lines":[3,3]}]}]}]}`)
	bad := write("bad.json", tabFile+`"id":"bad","title":"Bad","blocks":[{"type":"findings","items":[{"title":"t","severity":"urgent","note":"n","refs":[{"hunk":"h9"}]}]}]}`)
	noID := write("noid.json", tabFile+`"title":"x","blocks":[]}`)
	review := write("review.json", tabFile+`"id":"review","title":"Review","blocks":[{"type":"diff","hunks":["h1"]}]}`)

	steps := []struct {
		name   string
		args   []string
		stdin  string
		code   int
		stdout string
		stderr string
	}{
		{"help", []string{"help"}, "", 0, "tab put", ""},
		{"unknown command", []string{"frobnicate"}, "", 2, "", "unknown command"},
		{"show before prepare", []string{"show", "7"}, "", 1, "", "no PR #7 has a base yet"},
		{"show a PR GitHub does not have", []string{"show", "acme/widgets#8"}, "", 1, "", "graphvim show: 404 Not Found: read PR: GitHub says there is no such pull request or repository: GraphQL: Could not resolve to a PullRequest"},
		{"prepare a PR GitHub does not have", []string{"prepare", "acme/widgets#8"}, "", 1, "", "GitHub says there is no such pull request or repository"},
		{"prepare missing arg", []string{"prepare"}, "", 2, "", "usage: graphvim prepare"},
		{"prepare from a directory that is no repository", []string{"prepare", "acme/widgets#7", "--repo", dir}, "", 1, "", "graphvim prepare: 400 Bad Request: not a usable checkout: " + dir + " is not a git repository"},
		{"prepare by number", []string{"prepare", "7"}, "", 0, "  h1\t7 lines\t@@ -1,6 +1,6 @@", ""},
		{"prepare flag after arg", []string{"prepare", "acme/widgets#7", "--repo", "."}, "", 0, "diff: unchanged", ""},
		{"url", []string{"url", "7"}, "", 0, "/pr/acme/widgets/7", ""},
		{"diff one hunk", []string{"diff", "7", "h1"}, "", 0, "     3        -3\n            3 +three", ""},
		{"diff unknown hunk", []string{"diff", "7", "h9"}, "", 1, "", "unknown hunk"},
		{"show defaults", []string{"show", "7"}, "", 0, "tabs[0] description \"Description\"\n  default-description description\ntabs[1] review \"Review\"\n  default-review diff", ""},
		{"tab put review", []string{"tab", "put", "7", review}, "", 0, "tabs[1] review \"Review\"\n  b1 diff", ""},
		{"tab put", []string{"tab", "put", "7", good}, "", 0, "risks \"Risks\"\n  b2 prose\n  b3 findings", ""},
		{"tab put invalid", []string{"tab", "put", "7", bad}, "", 1, "", "tabs[3].blocks[0].items[0].severity: string must be one of [high medium low]\ntabs[3].blocks[0].items[0].refs[0]: unknown hunk h9"},
		{"tab put no id", []string{"tab", "put", "7", noID}, "", 1, "", `needs an "id"`},
		{"block put stdin", []string{"block", "put", "7", "risks", "-", "--position", "0"}, blockFile+`"id":"lead","type":"prose","markdown":"lead"}`, 0, "tabs[2] risks \"Risks\"\n  lead prose", ""},
		{"block mv", []string{"block", "mv", "7", "risks", "lead", "review"}, "", 0, "review \"Review\"\n  b1 diff\n  lead prose", ""},
		{"block rm", []string{"block", "rm", "7", "review", "lead"}, "", 0, "review", ""},
		{"block rm wrong args", []string{"block", "rm", "7", "review"}, "", 2, "", "want <pr> <tab> <block>"},
		{"show", []string{"show", "acme/widgets#7"}, "", 0, "tabs[0] description \"Description\"\n  default-description description\ntabs[1] review \"Review\"\n  b1 diff\ntabs[2] risks \"Risks\"", ""},
		{"show tab json", []string{"show", "7", "--tab", "risks"}, "", 0, `"type": "findings"`, ""},
		{"show tab json has its $schema", []string{"show", "7", "--tab", "risks"}, "", 0, "{\n  \"$schema\": \"" + api.TabSchema.ID + "\",\n  \"id\": \"risks\"", ""},
		{"tab put without $schema", []string{"tab", "put", "7", "-"}, `{"id":"x","title":"X","blocks":[]}`, 1, "", "$schema: missing; set it to \"" + api.TabSchema.ID + "\""},
		{"block put without $schema", []string{"block", "put", "7", "risks", "-"}, `{"type":"prose","markdown":"x"}`, 1, "", "$schema: missing; set it to \"" + api.BlockSchema.ID + "\""},
		{"tab rm", []string{"tab", "rm", "7", "risks"}, "", 0, "review", ""},
		{"guide list", []string{"guide"}, "", 0, "  findings\n", ""},
		{"guide type", []string{"guide", "graph"}, "", 0, `"id": {`, ""},
		{"schema list", []string{"schema"}, "", 0, "  tab    " + api.TabSchema.ID + "\n  block  " + api.BlockSchema.ID + "\n", ""},
		{"schema tab", []string{"schema", "tab"}, "", 0, `"$id": "` + api.TabSchema.ID + `"`, ""},
		{"schema unknown", []string{"schema", "nope"}, "", 1, "", "no file schema"},
		{"recipe list", []string{"recipe"}, "", 0, "review  (default)", ""},
		{"recipe unknown", []string{"recipe", "nope"}, "", 1, "", "no recipe"},
		{"version", []string{"version"}, "", 0, "dev\n", ""},
	}
	for _, s := range steps {
		t.Run(s.name, func(t *testing.T) {
			c.stdin = s.stdin
			code, stdout, stderr := c.run(s.args...)
			if code != s.code || !strings.Contains(stdout, s.stdout) || !strings.Contains(stderr, s.stderr) {
				t.Fatalf("exit %d\nstdout:\n%s\nstderr:\n%s", code, stdout, stderr)
			}
		})
	}
}

func TestEnsureRejectsOtherServer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	var stderr bytes.Buffer
	a := &app{stdout: &bytes.Buffer{}, stderr: &stderr, startDaemon: func(string) error { t.Fatal("started"); return nil }}
	if code := a.run([]string{"--addr", u.Host, "show", "acme/widgets#1"}); code != 1 || !strings.Contains(stderr.String(), "not a graphvim daemon") {
		t.Fatalf("exit %d: %s", code, stderr.String())
	}
}

func TestSkillInstall(t *testing.T) {
	dir := t.TempDir()
	var stdout bytes.Buffer
	a := &app{stdout: &stdout, stderr: &bytes.Buffer{}}
	if code := a.run([]string{"skill", "install", "--dir", dir}); code != 0 {
		t.Fatalf("exit %d", code)
	}
	if _, err := os.Stat(filepath.Join(dir, "pr-review-doc", "SKILL.md")); err != nil {
		t.Fatal(err)
	}
}

func TestServeRejectsNonLoopback(t *testing.T) {
	var stderr bytes.Buffer
	a := &app{stdout: &bytes.Buffer{}, stderr: &stderr}
	if code := a.run([]string{"serve", "--addr", "0.0.0.0:4222"}); code != 2 || !strings.Contains(stderr.String(), "loopback") {
		t.Fatalf("exit %d: %s", code, stderr.String())
	}
}

func TestHandlerRoutes(t *testing.T) {
	c := newTestCLI(t)
	cases := []struct {
		path string
		html bool
	}{
		{"/", true},
		{"/pr/acme/widgets/7", true},
		{"/api/nope", false},
	}
	for _, tc := range cases {
		t.Run(tc.path, func(t *testing.T) {
			res, err := http.Get("http://" + c.addr + tc.path)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
			isHTML := strings.HasPrefix(res.Header.Get("Content-Type"), "text/html")
			if isHTML != tc.html || !tc.html && res.StatusCode != 404 {
				t.Fatalf("status %d, content-type %q", res.StatusCode, res.Header.Get("Content-Type"))
			}
		})
	}
}

func TestStaleOutput(t *testing.T) {
	c := newTestCLI(t)
	if code, out, errOut := c.run("prepare", "7"); code != 0 || !strings.Contains(out, "Description tab and a Review tab") {
		t.Fatalf("exit %d\n%s\n%s", code, out, errOut)
	}
	c.stdin = tabFile+`"id":"notes","title":"Notes","blocks":[{"type":"findings","items":[{"title":"t","severity":"low","note":"n","refs":[{"hunk":"h1"}]}]}]}`
	if code, _, errOut := c.run("tab", "put", "7", "-"); code != 0 {
		t.Fatal(errOut)
	}
	c.fix.SetHead(c.fix.Repo.Commit(map[string]string{"a.go": prstest.Lines("1", "2", "3!", "4", "5", "6", "7", "8", "9", "10")}))
	if code, out, errOut := c.run("prepare", "7"); code != 0 || !strings.Contains(out, "marked stale") || !strings.Contains(out, "  h2\t") {
		t.Fatalf("exit %d\n%s\n%s", code, out, errOut)
	}
	code, out, errOut := c.run("show", "7")
	if code != 0 || !strings.Contains(out, "the doc is stale") || !strings.Contains(out, `tabs[2] notes "Notes" (stale)`) || !strings.Contains(out, "unknown hunk h1") {
		t.Fatalf("exit %d\n%s\n%s", code, out, errOut)
	}
	// The JSON printed by show --tab goes back through tab put as is; the
	// put clears the mark (and is rejected here, since h1 is gone).
	_, tab, _ := c.run("show", "7", "--tab", "notes")
	if !strings.Contains(tab, `"stale": true`) {
		t.Fatalf("tab json = %s", tab)
	}
	c.stdin = tab
	if code, _, errOut := c.run("tab", "put", "7", "-"); code != 1 || !strings.Contains(errOut, "unknown hunk h1") || strings.Contains(errOut, "unknown field") {
		t.Fatalf("exit %d\n%s", code, errOut)
	}
}

func TestParseInterspersed(t *testing.T) {
	cases := []struct {
		args     []string
		pos      string
		position int
	}{
		{[]string{"a", "--position", "2", "b"}, "a,b", 2},
		{[]string{"a", "--", "--position", "2"}, "a,--position,2", -1},
		{[]string{"--position", "1", "--", "-x", "b"}, "-x,b", 1},
	}
	for _, c := range cases {
		fs := flag.NewFlagSet("t", flag.ContinueOnError)
		position := fs.Int("position", -1, "")
		pos, err := parseInterspersed(fs, c.args)
		if err != nil || strings.Join(pos, ",") != c.pos || *position != c.position {
			t.Errorf("%v: pos %v position %d err %v, want %s and %d", c.args, pos, *position, err, c.pos, c.position)
		}
	}
}

// Help goes to stdout with exit 0; a usage error to stderr with exit 2.
func TestHelp(t *testing.T) {
	c := newTestCLI(t)
	for _, args := range [][]string{{"-h"}, {"--help"}, {"help"}, {}} {
		code, stdout, stderr := c.run(args...)
		if code != 0 || !strings.Contains(stdout, "commands:") || stderr != "" {
			t.Fatalf("%v: exit %d\nstdout:\n%s\nstderr:\n%s", args, code, stdout, stderr)
		}
	}
	for _, args := range [][]string{{"show", "-h"}, {"block", "put", "--help"}} {
		code, stdout, stderr := c.run(args...)
		if code != 0 || !strings.Contains(stdout, "usage: graphvim "+strings.Join(args[:len(args)-1], " ")) || !strings.Contains(stdout, "-addr") || stderr != "" {
			t.Fatalf("%v: exit %d\nstdout:\n%s\nstderr:\n%s", args, code, stdout, stderr)
		}
	}
	code, stdout, stderr := c.run("show", "--nope")
	if code != 2 || stdout != "" || !strings.Contains(stderr, "flag provided but not defined: -nope") || !strings.Contains(stderr, "usage: graphvim show") {
		t.Fatalf("bad flag: exit %d\nstdout:\n%s\nstderr:\n%s", code, stdout, stderr)
	}
	code, stdout, stderr = c.run("--nope")
	if code != 2 || stdout != "" || !strings.Contains(stderr, "usage: graphvim") {
		t.Fatalf("bad global flag: exit %d\nstdout:\n%s\nstderr:\n%s", code, stdout, stderr)
	}
}

// Text from a PR (a file name, its title, its code) cannot send control
// sequences to the terminal.
func TestPrintableEscapesControls(t *testing.T) {
	if got := printable("a\x1b[2Jb\tc\u009bd\x7fé"); got != `a\x1b[2Jb`+"\t"+`c\x9bd\x7fé` {
		t.Fatalf("printable = %q", got)
	}
	var out bytes.Buffer
	printPrepare(&out, "page", api.PrepareResult{
		Pr:    doc.SnapshotPr{Title: "evil\x1b]0;x\x07"},
		Files: []git.File{{Path: "f\x1b[31m.go", Status: "added", Hunks: []string{}}},
	})
	if strings.ContainsAny(out.String(), "\x1b\x07") {
		t.Fatalf("output holds control characters: %q", out.String())
	}
}

// serve on port 0 prints the port it bound and answers on it.
func TestServeOnPortZero(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	out, stdout := io.Pipe()
	a := &app{stdout: stdout, stderr: &bytes.Buffer{}}
	done := make(chan int, 1)
	go func() { done <- a.run([]string{"serve", "--addr", "127.0.0.1:0"}) }()
	line, err := bufio.NewReader(out).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	addr := strings.TrimSpace(line)
	if strings.HasSuffix(addr, ":0") || !strings.HasPrefix(addr, "http://127.0.0.1:") {
		t.Fatalf("printed %q", addr)
	}
	res, err := http.Get(addr + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("health: %d", res.StatusCode)
	}
	// serve stops on SIGINT, which it catches.
	syscall.Kill(os.Getpid(), syscall.SIGINT)
	if code := <-done; code != 0 {
		t.Fatalf("exit %d", code)
	}
}

// A base built from GitHub alone says so instead of leaving a blank, and a
// PR without hunks says it has none.
func TestShowWithoutCheckout(t *testing.T) {
	c := newTestCLI(t)
	code, stdout, stderr := c.run("show", "acme/widgets#7")
	if code != 0 || !strings.Contains(stdout, "no checkout (built from GitHub; excerpts cannot be read), 1 hunk\n") {
		t.Fatalf("exit %d\nstdout:\n%s\nstderr:\n%s", code, stdout, stderr)
	}
	c.run("prepare", "7")
	if _, stdout, _ := c.run("show", "7"); !strings.Contains(stdout, "merge base "+c.fix.Base[:12]+", 1 hunk\n") {
		t.Fatalf("stdout:\n%s", stdout)
	}
	c.fix.SetHead(c.fix.Base)
	if _, stdout, _ := c.run("prepare", "7"); !strings.Contains(stdout, "the PR changes no files") {
		t.Fatalf("prepare stdout:\n%s", stdout)
	}
	if _, stdout, _ := c.run("diff", "7"); stdout != "the PR has no hunks: it changes no lines of text\n" {
		t.Fatalf("diff stdout:\n%s", stdout)
	}
}

// A repository renamed or transferred: GitHub names acme/widgets NewCo/gadgets,
// and gh names the checkout so too. A bare number resolves to the PR stored
// under the name it was opened by, for every command, prepare included.
func TestRenamedRepository(t *testing.T) {
	c := newTestCLI(t)
	c.fix.GitHub.Meta.Owner, c.fix.GitHub.Meta.Repo = "NewCo", "gadgets"
	if code, stdout, stderr := c.run("show", "acme/widgets#7"); code != 0 {
		t.Fatalf("exit %d\nstdout:\n%s\nstderr:\n%s", code, stdout, stderr)
	}
	tab := filepath.Join(t.TempDir(), "notes.json")
	os.WriteFile(tab, []byte(tabFile+`"id":"notes","title":"Notes","blocks":[{"type":"prose","markdown":"x"}]}`), 0o644)
	c.repo = [2]string{"NewCo", "gadgets"}
	for _, s := range []struct {
		args   []string
		stdout string
	}{
		{[]string{"tab", "put", "7", tab}, "notes \"Notes\""},
		{[]string{"show", "7"}, "page: http://" + c.addr + "/pr/acme/widgets/7\n"},
		{[]string{"diff", "7", "h1"}, "+three"},
		{[]string{"prepare", "7"}, "page: http://" + c.addr + "/pr/acme/widgets/7\n"},
		{[]string{"show", "7"}, "tabs[2] notes \"Notes\""},
	} {
		if code, stdout, stderr := c.run(s.args...); code != 0 || !strings.Contains(stdout, s.stdout) {
			t.Fatalf("%v: exit %d\nstdout:\n%s\nstderr:\n%s", s.args, code, stdout, stderr)
		}
	}
}

func TestMatchNumberUsesKey(t *testing.T) {
	list := []api.PRSummary{{Key: paths.PR{Owner: "zeit", Repo: "next.js", Number: 1000}, Owner: "vercel", Repo: "next.js", Number: 1000}}
	if got, err := matchNumber(list, 1000); err != nil || got != list[0].Key {
		t.Fatalf("matchNumber = %+v, %v", got, err)
	}
	if got := storedKey(list, paths.PR{Owner: "vercel", Repo: "next.js", Number: 1000}); got != list[0].Key {
		t.Fatalf("storedKey = %+v", got)
	}
}

// tabFile and blockFile open a tab or block file with its "$schema".
var (
	tabFile   = `{"$schema":"` + api.TabSchema.ID + `",`
	blockFile = `{"$schema":"` + api.BlockSchema.ID + `",`
)
