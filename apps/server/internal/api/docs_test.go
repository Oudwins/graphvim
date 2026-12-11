package api_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/api"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/all"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/httpd"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/prs/prstest"
	"github.com/Oudwins/graphvim/apps/server/internal/watch"
)

const pr = "/api/pr/acme/widgets/7"

type env struct {
	srv    *httptest.Server
	fix    *prstest.Fixture
	watch  *watch.Manager
	stores *prs.Stores
	deps   api.Deps
	inbox  *fakeInbox
}

func newEnv(t *testing.T) *env {
	t.Helper()
	return newEnvIn(t, t.TempDir())
}

// newEnvIn is newEnv keeping the inbox's files and the snapshots in cache,
// so a second env on it is the daemon started again.
func newEnvIn(t *testing.T, cache string) *env {
	t.Helper()
	fix := prstest.NewFixture(t)
	stores := prs.New(t.TempDir(), fix.GitHub.Reader())
	w := watch.New(func(p github.PR) string { return filepath.Join(cache, strconv.Itoa(p.Number)+".json") })
	w.FetchSnapshot = func(context.Context, github.PR) (github.Snapshot, error) {
		return github.Snapshot{}, errors.New("offline")
	}
	w.DiffHash = func(context.Context, github.PR) (string, error) { return "", nil }
	mux := http.NewServeMux()
	gh := &fakeInbox{err: errors.New("offline")}
	in := inbox.New(t.Context(), filepath.Join(cache, "inbox.json"), filepath.Join(cache, "inbox-read.json"), filepath.Join(cache, "config.json"), gh.fetch, stores)
	deps := api.Deps{Watch: w, Registry: stores, PRs: stores, Inbox: in, Outbox: api.OpenTestOutbox(t, cache), Version: "test"}
	api.Register(mux, deps)
	api.StartOutbox(deps)
	stores.Announce = api.Announce(deps)
	srv := httptest.NewUnstartedServer(nil)
	srv.Start()
	u, _ := url.Parse(srv.URL)
	srv.Config.Handler = httpd.Guard(httpd.AllowedHostsForPort(u.Port()), mux)
	t.Cleanup(srv.Close)
	return &env{srv: srv, fix: fix, watch: w, stores: stores, deps: deps, inbox: gh}
}

func (e *env) do(t *testing.T, method, path, body string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest(method, e.srv.URL+path, strings.NewReader(body))
	if method != "GET" {
		req.Header.Set("Origin", e.srv.URL)
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var sb strings.Builder
	bufio.NewReader(res.Body).WriteTo(&sb)
	return res.StatusCode, sb.String()
}

func (e *env) prepare(t *testing.T) api.PrepareResult {
	t.Helper()
	code, body := e.do(t, "POST", pr+"/prepare", `{"repoDir":"`+e.fix.Repo.Dir+`"}`)
	if code != 200 {
		t.Fatalf("prepare: %d %s", code, body)
	}
	var res api.PrepareResult
	if err := json.Unmarshal([]byte(body), &res); err != nil {
		t.Fatal(err)
	}
	return res
}

func TestHealthAndList(t *testing.T) {
	e := newEnv(t)
	code, body := e.do(t, "GET", "/api/health", "")
	if code != 200 || body != `{"name":"graphvim","version":"test"}`+"\n" {
		t.Fatalf("health: %d %s", code, body)
	}
	if code, body := e.do(t, "GET", "/api/prs", ""); code != 200 || body != "[]\n" {
		t.Fatalf("empty list: %d %s", code, body)
	}
	e.prepare(t)
	code, body = e.do(t, "GET", "/api/prs", "")
	var list []api.PRSummary
	json.Unmarshal([]byte(body), &list)
	if code != 200 || len(list) != 1 || list[0].Number != 7 || list[0].Title != "Spell three" || list[0].PreparedAt == "" || !list[0].FromCheckout {
		t.Fatalf("list: %d %s", code, body)
	}
	// A PR only opened in the page has a base from GitHub alone.
	opened := newEnv(t)
	if code, body := opened.do(t, "GET", pr+"/doc", ""); code != 200 {
		t.Fatalf("doc: %d %s", code, body)
	}
	if code, body := opened.do(t, "GET", "/api/prs", ""); code != 200 || !strings.Contains(body, `"number":7`) || strings.Contains(body, "fromCheckout") {
		t.Fatalf("opened list: %d %s", code, body)
	}
}

func TestPrepareRoute(t *testing.T) {
	e := newEnv(t)
	// A repository of something else: it lacks the PR's commits, has no
	// remote for acme/widgets, and the public URL leads to an empty one.
	other := prstest.NewRepo(t)
	other.Commit(map[string]string{"x": "x\n"})
	other.Git("config", "url."+prstest.NewRepo(t).Dir+".insteadOf", "https://github.com/acme/widgets.git")
	dirBody := func(dir string) string {
		b, _ := json.Marshal(api.PrepareInput{RepoDir: dir})
		return string(b)
	}
	cases := []struct {
		name, body string
		want       int
		contains   string
	}{
		{"relative repo", `{"repoDir":"rel"}`, 400, "absolute"},
		{"unknown field", `{"repo":"/x"}`, 400, "unknown field"},
		{"missing dir", `{"repoDir":"/nonexistent-graphvim-dir"}`, 400, "not a usable checkout: /nonexistent-graphvim-dir is not a directory"},
		{"not a repository", dirBody(t.TempDir()), 400, "is not a git repository"},
		{"not a checkout of the repository", dirBody(other.Dir), 400, "no remote for github.com/acme/widgets"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if code, body := e.do(t, "POST", pr+"/prepare", c.body); code != c.want || !strings.Contains(body, c.contains) {
				t.Fatalf("%d %s, want %d containing %q", code, body, c.want, c.contains)
			}
		})
	}
	res := e.prepare(t)
	if res.Diff != "new" || len(res.Hunks) != 1 || res.Pr.MergeBaseOid != e.fix.Base {
		t.Fatalf("prepare = %+v", res)
	}
	if res := e.prepare(t); res.Diff != "unchanged" {
		t.Fatalf("second prepare diff = %q", res.Diff)
	}
}

func TestDocWrites(t *testing.T) {
	e := newEnv(t)
	e.prepare(t)

	steps := []struct {
		name, method, path, body string
		want                     int
		contains                 string
	}{
		{"put review", "PUT", pr + "/tabs/review", tabFile+`"title":"Review","blocks":[{"type":"diff","hunks":["h1"]}]}`, 200, `"id":"review"`},
		{"put tab", "PUT", pr + "/tabs/risks", tabFile+`"title":"Risks","blocks":[{"type":"prose","markdown":"x"},{"type":"findings","items":[{"title":"t","severity":"high","note":"n","refs":[{"hunk":"h1","lines":[3,3]}]}]}]}`, 200, `"id":"risks"`},
		{"put tab with matching id", "PUT", pr + "/tabs/risks", tabFile+`"id":"risks","title":"Risks","blocks":[{"id":"p1","type":"prose","markdown":"x"}]}`, 200, `"id":"p1"`},
		{"put tab with stale", "PUT", pr + "/tabs/risks", tabFile+`"id":"risks","title":"Risks","stale":true,"blocks":[{"id":"p1","type":"prose","markdown":"x"}]}`, 200, `"id":"risks","title":"Risks","blocks":[{"id":"p1","type":"prose","markdown":"x"}]}`},
		{"put tab with other id", "PUT", pr + "/tabs/risks", tabFile+`"id":"other","title":"Risks","blocks":[]}`, 400, "does not match"},
		{"invalid ref", "PUT", pr + "/tabs/bad", tabFile+`"title":"Bad","blocks":[{"type":"findings","items":[{"title":"t","severity":"high","note":"n","refs":[{"hunk":"h9"}]}]}]}`, 422, `"path":"tabs[3].blocks[0].items[0].refs[0]","message":"unknown hunk h9"`},
		{"excerpt of a missing file", "PUT", pr + "/tabs/bad", tabFile+`"title":"Bad","blocks":[{"type":"excerpt","code":[{"path":"a.go","lines":[1,1]},{"path":"nope.go","lines":[1,1]}]}]}`, 422, `"path":"tabs[3].blocks[0].code[1]","message":"head nope.go does not exist at ` + e.fix.Head[:7] + `"`},
		{"unknown block type", "PUT", pr + "/tabs/bad", tabFile+`"title":"Bad","blocks":[{"type":"nope"}]}`, 422, `"path":"blocks[0]"`},
		{"tab without $schema", "PUT", pr + "/tabs/bad", `{"title":"Bad","blocks":[]}`, 422, `{"issues":[{"path":"$schema","message":"missing; set it to \"` + api.TabSchema.ID + `\"","block":""}]}`},
		{"tab with the block $schema", "PUT", pr + "/tabs/bad", blockFile + `"title":"Bad","blocks":[]}`, 422, `a tab file needs \"` + api.TabSchema.ID},
		{"block without $schema", "POST", pr + "/tabs/risks/blocks", `{"type":"prose","markdown":"x"}`, 422, `{"issues":[{"path":"$schema","message":"missing; set it to \"` + api.BlockSchema.ID + `\"","block":""}]}`},
		{"block with the tab $schema", "POST", pr + "/tabs/risks/blocks", tabFile + `"type":"prose","markdown":"x"}`, 422, `a block file needs \"` + api.BlockSchema.ID},
		{"block with a $schema that is not a string", "POST", pr + "/tabs/risks/blocks", `{"$schema":1,"type":"prose","markdown":"x"}`, 422, `"path":"$schema","message":"must be a string"`},
		{"put block", "POST", pr + "/tabs/risks/blocks?position=0", blockFile+`"id":"p0","type":"prose","markdown":"first"}`, 200, `"id":"p0"`},
		{"put invalid block", "POST", pr + "/tabs/risks/blocks", blockFile+`"type":"prose","markdown":""}`, 422, `"path":"tabs[2].blocks[2].markdown"`},
		{"put block bad position", "POST", pr + "/tabs/risks/blocks?position=x", blockFile+`"type":"prose","markdown":"x"}`, 400, "position"},
		{"put block unknown tab", "POST", pr + "/tabs/nope/blocks", blockFile+`"type":"prose","markdown":"x"}`, 400, "unknown tab"},
		{"move block", "POST", pr + "/tabs/risks/blocks/p0/move", `{"toTab":"review","position":0}`, 200, `"id":"p0"`},
		{"move unknown block", "POST", pr + "/tabs/risks/blocks/zz/move", `{"toTab":"review"}`, 400, "unknown block"},
		{"remove block", "DELETE", pr + "/tabs/review/blocks/p0", ``, 200, `"tabs"`},
		{"remove tab", "DELETE", pr + "/tabs/risks", ``, 200, `"tabs"`},
		{"remove unknown tab", "DELETE", pr + "/tabs/risks", ``, 400, "unknown tab"},
		{"unprepared pr", "PUT", "/api/pr/acme/widgets/8/tabs/x", tabFile+`"title":"x","blocks":[]}`, 404, ""},
	}
	for _, s := range steps {
		t.Run(s.name, func(t *testing.T) {
			code, body := e.do(t, s.method, s.path, s.body)
			if code != s.want || !strings.Contains(body, s.contains) {
				t.Fatalf("%d %s, want %d containing %s", code, body, s.want, s.contains)
			}
		})
	}

	code, body := e.do(t, "GET", pr+"/doc", "")
	var snap doc.Snapshot
	if code != 200 || json.Unmarshal([]byte(body), &snap) != nil || len(snap.Tabs) != 2 || snap.Tabs[0].ID != "description" || snap.Tabs[1].ID != "review" {
		t.Fatalf("doc: %d %s", code, body)
	}
}

func TestDocEventOnWrite(t *testing.T) {
	e := newEnv(t)
	e.prepare(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", e.srv.URL+pr+"/events", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	sc := bufio.NewScanner(res.Body)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	sc.Scan() // ": connected"

	go func() {
		req, _ := http.NewRequest("PUT", e.srv.URL+pr+"/tabs/notes", strings.NewReader(tabFile+`"title":"Notes","blocks":[{"type":"prose","markdown":"hello"}]}`))
		req.Header.Set("Origin", e.srv.URL)
		req.Header.Set("Content-Type", "application/json")
		if res, err := http.DefaultClient.Do(req); err == nil {
			res.Body.Close()
		}
	}()
	for sc.Scan() {
		if sc.Text() != "event: doc" {
			continue
		}
		sc.Scan()
		var ev api.DocEvent
		if err := json.Unmarshal([]byte(strings.TrimPrefix(sc.Text(), "data: ")), &ev); err != nil {
			t.Fatal(err)
		}
		if len(ev.Tabs) != 3 || ev.Tabs[2].ID != "notes" || ev.Issues == nil || ev.Sources == nil {
			t.Fatalf("doc event = %+v", ev)
		}
		return
	}
	t.Fatalf("no doc event: %v", sc.Err())
}

func TestDocWithoutPrepare(t *testing.T) {
	e := newEnv(t)
	// The PR's stack comes with its first document, before any live snapshot.
	e.fix.GitHub.Meta.Stack = &github.Stack{Number: 3, BaseRefName: "main", Size: 2, Entries: []github.StackEntry{{Position: 1, Number: 6, State: "MERGED"}, {Position: 2, Number: 7, State: "OPEN"}}}
	code, body := e.do(t, "GET", pr+"/doc", "")
	var snap doc.Snapshot
	if code != 200 || json.Unmarshal([]byte(body), &snap) != nil {
		t.Fatalf("doc: %d %s", code, body)
	}
	if len(snap.Tabs) != 2 || snap.Tabs[0].ID != "description" || snap.Tabs[1].ID != "review" || len(snap.Hunks) != 1 || snap.Pr.HeadOid != e.fix.Head || snap.Stale {
		t.Fatalf("snapshot = %s", body)
	}
	if s := snap.Pr.Stack; s == nil || s.Number != 3 || len(s.Entries) != 2 || s.Entries[1].Number != 7 {
		t.Fatalf("stack = %+v", s)
	}
	if strings.Contains(body, "repoDir") {
		t.Fatalf("repoDir leaked: %s", body)
	}
	// The base now exists, so the other routes answer.
	if code, body := e.do(t, "PUT", pr+"/tabs/code", tabFile+`"title":"Code","blocks":[{"type":"excerpt","code":[{"path":"a.go","lines":[1,1]}]}]}`); code != 422 || !strings.Contains(body, "no checkout") {
		t.Fatalf("excerpt without checkout: %d %s", code, body)
	}
	if code, body := e.do(t, "PUT", pr+"/tabs/notes", tabFile+`"title":"Notes","blocks":[{"type":"prose","markdown":"x"}]}`); code != 200 {
		t.Fatalf("put tab: %d %s", code, body)
	}
	// A PR GitHub does not know is a 404 with gh's message, and stays
	// without a base.
	if code, body := e.do(t, "GET", "/api/pr/acme/widgets/8/doc", ""); code != 404 || !strings.Contains(body, "GitHub says there is no such pull request or repository: GraphQL: Could not resolve") {
		t.Fatalf("unknown PR doc: %d %s", code, body)
	}
	if code, body := e.do(t, "POST", "/api/pr/acme/widgets/8/prepare", `{"repoDir":"`+e.fix.Repo.Dir+`"}`); code != 404 || !strings.Contains(body, "no such pull request") {
		t.Fatalf("unknown PR prepare: %d %s", code, body)
	}
	// GitHub out of reach is a 502 that says so.
	down := newEnv(t)
	down.fix.GitHub.DiffErr = fmt.Errorf("%w: error connecting to api.github.com", github.ErrUnavailable)
	if code, body := down.do(t, "GET", pr+"/doc", ""); code != 502 || !strings.Contains(body, "GitHub could not be reached or refused: error connecting") {
		t.Fatalf("GitHub down: %d %s", code, body)
	}
	if code, _ := e.do(t, "PUT", "/api/pr/acme/widgets/8/tabs/x", tabFile+`"title":"x","blocks":[]}`); code != 404 {
		t.Fatalf("unknown PR write: %d, want 404", code)
	}
}

// queue reads a subscription one event at a time.
type queue struct {
	sub    *watch.Subscription
	events []watch.Event
}

func (q *queue) next(t *testing.T) watch.Event {
	t.Helper()
	for len(q.events) == 0 {
		select {
		case <-q.sub.Ready():
			q.events = append(q.events, q.sub.Take()...)
		case <-time.After(5 * time.Second):
			t.Fatal("no event")
		}
	}
	ev := q.events[0]
	q.events = q.events[1:]
	return ev
}

func (q *queue) none(t *testing.T) {
	t.Helper()
	if evs := append(q.events, q.sub.Take()...); len(evs) > 0 {
		t.Fatalf("unexpected %s event", evs[0].Name)
	}
}

func TestRefreshBaseHook(t *testing.T) {
	e := newEnv(t)
	e.prepare(t)
	if code, body := e.do(t, "PUT", pr+"/tabs/notes", tabFile+`"title":"Notes","blocks":[{"type":"findings","items":[{"title":"t","severity":"low","note":"n","refs":[{"hunk":"h1"}]}]}]}`); code != 200 {
		t.Fatalf("put tab: %d %s", code, body)
	}
	live := github.Snapshot{HeadOid: e.fix.Head, BaseRefName: "main", BaseRefOid: e.fix.Base, Threads: []github.Thread{}, Info: prstest.Info}
	e.watch.FetchSnapshot = func(context.Context, github.PR) (github.Snapshot, error) { return live, nil }
	e.watch.AfterRefresh = api.RefreshBase(e.deps)
	ghPR := github.PR{Owner: "acme", Repo: "widgets", Number: 7}
	sub, cancel := e.watch.Subscribe(ghPR)
	defer cancel()
	ch := &queue{sub: sub}
	ctx := context.Background()

	// Same head: only the snapshot event.
	e.watch.Refresh(ctx, ghPR)
	if ev := ch.next(t); ev.Name != "snapshot" {
		t.Fatalf("event = %s", ev.Name)
	}
	ch.none(t)

	// The description edited on GitHub, no commit: a doc event with it.
	live.Info.Title, live.Info.BodyHTML = "Spell it", "<p>edited</p>"
	e.fix.GitHub.Meta.Info = live.Info
	e.watch.Refresh(ctx, ghPR)
	var edited api.DocEvent
	if ev := ch.next(t); ev.Name != "doc" || json.Unmarshal(ev.Data, &edited) != nil || edited.Pr.Title != "Spell it" || edited.Pr.BodyHTML != "<p>edited</p>" || edited.Stale {
		t.Fatalf("event = %s %s", ev.Name, ev.Data)
	}
	ch.none(t)

	// New head, same diff: a doc event with the new head, nothing stale.
	e.fix.Repo.Git("commit", "-q", "--allow-empty", "-m", "rebased")
	e.fix.SetHead(e.fix.Repo.Git("rev-parse", "HEAD"))
	live.HeadOid = e.fix.GitHub.Meta.HeadRefOid
	e.watch.Refresh(ctx, ghPR)
	ch.next(t) // snapshot
	ev := ch.next(t)
	var de api.DocEvent
	if ev.Name != "doc" || json.Unmarshal(ev.Data, &de) != nil || de.Stale || de.Pr.HeadOid != live.HeadOid {
		t.Fatalf("event = %s %s", ev.Name, ev.Data)
	}

	// New head, changed diff: a base event and the tab is stale.
	e.fix.SetHead(e.fix.Repo.Commit(map[string]string{"b.go": "x\n"}))
	live.HeadOid = e.fix.GitHub.Meta.HeadRefOid
	e.watch.Refresh(ctx, ghPR)
	ch.next(t) // snapshot
	if ev := ch.next(t); ev.Name != "base" || string(ev.Data) != `{"diff":"changed"}` {
		t.Fatalf("event = %s %s", ev.Name, ev.Data)
	}
	_, body := e.do(t, "GET", pr+"/doc", "")
	var snap doc.Snapshot
	json.Unmarshal([]byte(body), &snap)
	if !snap.Stale || len(snap.Tabs) != 3 || !snap.Tabs[2].Stale || snap.Pr.HeadOid != live.HeadOid {
		t.Fatalf("snapshot = %s", body)
	}

	// GitHub refuses the diff and the checkout is gone: a failure event.
	e.fix.GitHub.DiffErr = errors.New("diff too large")
	e.fix.GitHub.Meta.HeadRefOid = "0123456789012345678901234567890123456789"
	live.HeadOid = e.fix.GitHub.Meta.HeadRefOid
	if err := os.RemoveAll(e.fix.Repo.Dir); err != nil {
		t.Fatal(err)
	}
	e.watch.Refresh(ctx, ghPR)
	ch.next(t) // snapshot
	if ev := ch.next(t); ev.Name != "failure" || !strings.Contains(string(ev.Data), "diff too large") {
		t.Fatalf("event = %s %s", ev.Name, ev.Data)
	}
}

// Two writes at once: the events leave in the order the doc changed, even
// when the first writer's announcement is slow, so pages end on the newest
// doc.
func TestWriteEventsInOrder(t *testing.T) {
	e := newEnv(t)
	e.prepare(t)
	sub, cancel := e.watch.Subscribe(prstest.PR)
	defer cancel()
	announce := e.stores.Announce
	entered := make(chan struct{})
	var once sync.Once
	e.stores.Announce = func(p github.PR, snap doc.Snapshot, diff prs.Diff, err error) {
		first := false
		once.Do(func() { first = true })
		if first {
			close(entered)
			time.Sleep(100 * time.Millisecond)
		}
		announce(p, snap, diff, err)
	}
	put := func(title string, done chan struct{}) {
		e.do(t, "PUT", pr+"/tabs/notes", tabFile+`"title":"`+title+`","blocks":[{"type":"prose","markdown":"x"}]}`)
		close(done)
	}
	a, b := make(chan struct{}), make(chan struct{})
	go put("A", a)
	<-entered
	go put("B", b)
	<-a
	<-b
	var last api.DocEvent
	for _, ev := range sub.Take() {
		if ev.Name == "doc" {
			json.Unmarshal(ev.Data, &last)
		}
	}
	if n := len(last.Tabs); n != 3 || last.Tabs[2].Title != "B" {
		t.Fatalf("last doc event = %+v, want the tab titled B", last.Tabs)
	}
}

// A base stored when the snapshot after it cannot be read still reaches
// open pages, as a failure.
func TestBaseWithoutSnapshotIsAFailure(t *testing.T) {
	e := newEnv(t)
	e.prepare(t)
	sub, cancel := e.watch.Subscribe(prstest.PR)
	defer cancel()
	ch := &queue{sub: sub}
	if err := os.WriteFile(filepath.Join(paths.PRDir(e.stores.Root, prstest.PR), "doc.json"), []byte("{"), 0o644); err != nil {
		t.Fatal(err)
	}
	// A new head with the same diff: a new base, so pages must hear of it.
	e.fix.Repo.Git("commit", "-q", "--allow-empty", "-m", "same diff")
	e.fix.GitHub.Meta.HeadRefOid = e.fix.Repo.Git("rev-parse", "HEAD")
	if code, body := e.do(t, "POST", pr+"/prepare", `{"repoDir":"`+e.fix.Repo.Dir+`"}`); code != 502 {
		t.Fatalf("prepare: %d %s", code, body)
	}
	if ev := ch.next(t); ev.Name != "failure" || !strings.Contains(string(ev.Data), "doc.json") {
		t.Fatalf("event = %s %s", ev.Name, ev.Data)
	}
}

// A PR has one identity whatever the letter case in the URL: one store,
// one set of subscribers, one cache folder.
func TestLetterCase(t *testing.T) {
	e := newEnv(t)
	if code, body := e.do(t, "POST", "/api/pr/ACME/Widgets/7/prepare", `{"repoDir":"`+e.fix.Repo.Dir+`"}`); code != 200 {
		t.Fatalf("prepare: %d %s", code, body)
	}
	sub, cancel := e.watch.Subscribe(prstest.PR)
	defer cancel()
	ch := &queue{sub: sub}
	if code, body := e.do(t, "PUT", "/api/pr/acme/WIDGETS/7/tabs/notes", tabFile+`"title":"Notes","blocks":[{"type":"prose","markdown":"x"}]}`); code != 200 {
		t.Fatalf("put: %d %s", code, body)
	}
	if ev := ch.next(t); ev.Name != "doc" {
		t.Fatalf("event = %s", ev.Name)
	}
	_, body := e.do(t, "GET", "/api/pr/Acme/widgets/7/doc", "")
	var snap doc.Snapshot
	json.Unmarshal([]byte(body), &snap)
	if len(snap.Tabs) != 3 || snap.Tabs[2].ID != "notes" {
		t.Fatalf("doc = %s", body)
	}
	entries, _ := os.ReadDir(e.stores.Root)
	if len(entries) != 1 || entries[0].Name() != "acme" {
		t.Fatalf("cache root holds %v", entries)
	}
}

// A repository renamed or transferred: GitHub answers for acme/widgets with
// another owner and name. The document, the events route, a write and the
// index all address the one PR by the key it is stored under, and carry
// GitHub's spelling for display.
func TestRenamedRepository(t *testing.T) {
	e := newEnv(t)
	e.fix.GitHub.Meta.Owner, e.fix.GitHub.Meta.Repo = "NewCo", "gadgets"
	code, body := e.do(t, "GET", "/api/pr/Acme/widgets/7/doc", "")
	var snap doc.Snapshot
	if code != 200 || json.Unmarshal([]byte(body), &snap) != nil {
		t.Fatalf("doc: %d %s", code, body)
	}
	if snap.Pr.Key != prstest.PR || snap.Pr.Owner != "NewCo" || snap.Pr.Repo != "gadgets" {
		t.Fatalf("pr = %+v", snap.Pr)
	}
	route := fmt.Sprintf("/api/pr/%s/%s/%d", snap.Pr.Key.Owner, snap.Pr.Key.Repo, snap.Pr.Key.Number)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", e.srv.URL+route+"/events", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("events: %d", res.StatusCode)
	}
	if code, body := e.do(t, "PUT", route+"/tabs/notes", tabFile+`"title":"Notes","blocks":[{"type":"prose","markdown":"x"}]}`); code != 200 {
		t.Fatalf("put tab: %d %s", code, body)
	}
	_, body = e.do(t, "GET", route+"/doc", "")
	json.Unmarshal([]byte(body), &snap)
	if len(snap.Tabs) != 3 || snap.Tabs[2].ID != "notes" {
		t.Fatalf("doc after the write = %s", body)
	}
	var list []api.PRSummary
	_, body = e.do(t, "GET", "/api/prs", "")
	if json.Unmarshal([]byte(body), &list) != nil || len(list) != 1 || list[0].Key != prstest.PR || list[0].Owner != "NewCo" || list[0].Repo != "gadgets" {
		t.Fatalf("index = %s", body)
	}
	owners, _ := os.ReadDir(e.stores.Root)
	if len(owners) != 1 || owners[0].Name() != "acme" {
		t.Fatalf("cache root holds %v", owners)
	}
}

// GitHub's diff with other context than the checkout's: building the base
// through the checkout after GitHub's changes the hunks, so it is a changed
// diff, announced as a base event, with the written tab stale.
func TestOtherRenderingIsABaseEvent(t *testing.T) {
	e := newEnv(t)
	e.fix.GitHub.Diff = e.fix.Repo.Git("diff", "-U5", e.fix.Base, e.fix.Head) + "\n"
	if code, body := e.do(t, "GET", pr+"/doc", ""); code != 200 {
		t.Fatalf("doc: %d %s", code, body)
	}
	if code, body := e.do(t, "PUT", pr+"/tabs/notes", tabFile+`"title":"Notes","blocks":[{"type":"findings","items":[{"title":"t","severity":"low","note":"n","refs":[{"hunk":"h1"}]}]}]}`); code != 200 {
		t.Fatalf("put tab: %d %s", code, body)
	}
	sub, cancel := e.watch.Subscribe(prstest.PR)
	defer cancel()
	ch := &queue{sub: sub}
	if res := e.prepare(t); res.Diff != "changed" {
		t.Fatalf("prepare diff = %q", res.Diff)
	}
	if ev := ch.next(t); ev.Name != "base" || string(ev.Data) != `{"diff":"changed"}` {
		t.Fatalf("event = %s %s", ev.Name, ev.Data)
	}
	_, body := e.do(t, "GET", pr+"/doc", "")
	var snap doc.Snapshot
	json.Unmarshal([]byte(body), &snap)
	if !snap.Stale || snap.Hunks[0].ID != "h2" {
		t.Fatalf("snapshot = %s", body)
	}
}

// A client that sends a write's headers and then stalls does not hold the
// PR: other writes go through meanwhile.
func TestStalledBodyHoldsNothing(t *testing.T) {
	e := newEnv(t)
	e.prepare(t)
	for _, c := range []struct{ method, path string }{
		{"PUT", pr + "/tabs/slow"},
		{"POST", pr + "/tabs/review/blocks"},
		{"POST", pr + "/tabs/review/blocks/x/move"},
	} {
		body, stall := io.Pipe()
		// Before the server closes, which waits for the stalled request.
		t.Cleanup(func() { stall.Close() })
		req, _ := http.NewRequest(c.method, e.srv.URL+c.path, body)
		req.Header.Set("Origin", e.srv.URL)
		req.Header.Set("Content-Type", "application/json")
		req.ContentLength = 100
		go func() {
			if res, err := http.DefaultClient.Do(req); err == nil {
				res.Body.Close()
			}
		}()
		stall.Write([]byte("{"))
		done := make(chan int)
		go func() {
			code, _ := e.do(t, "PUT", pr+"/tabs/notes", tabFile+`"title":"Notes","blocks":[{"type":"prose","markdown":"x"}]}`)
			done <- code
		}()
		select {
		case code := <-done:
			if code != 200 {
				t.Fatalf("%s %s: other write %d", c.method, c.path, code)
			}
		case <-time.After(3 * time.Second):
			t.Fatalf("%s %s: a stalled body blocked another write", c.method, c.path)
		}
	}
}

// A prepare that fails to fetch into a checkout holding one of the PR's
// commits is a 502 (the fetch failed), not a 400 (a wrong checkout).
func TestPrepareFetchFailureIs502(t *testing.T) {
	e := newEnv(t)
	e.fix.GitHub.Meta.HeadRefOid = strings.Repeat("e", 40)
	e.fix.Repo.Git("config", "url."+prstest.NewRepo(t).Dir+".insteadOf", "https://github.com/acme/widgets.git")
	if code, body := e.do(t, "POST", pr+"/prepare", `{"repoDir":"`+e.fix.Repo.Dir+`"}`); code != 502 || !strings.Contains(body, "fetching the PR's commits") {
		t.Fatalf("prepare: %d %s", code, body)
	}
}

// With another client holding the PR's stream, deleting its files takes it
// away from every route at once, and the next document request builds it
// again: the stream then opens and the index lists it.
func TestDeletedFilesRebuild(t *testing.T) {
	e := newEnv(t)
	if code, body := e.do(t, "GET", pr+"/doc", ""); code != 200 {
		t.Fatalf("doc: %d %s", code, body)
	}
	if code, body := e.do(t, "PUT", pr+"/tabs/notes", tabFile+`"title":"Notes","blocks":[{"type":"prose","markdown":"x"}]}`); code != 200 {
		t.Fatalf("put tab: %d %s", code, body)
	}
	events := func() *http.Response {
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		req, _ := http.NewRequestWithContext(ctx, "GET", e.srv.URL+pr+"/events", nil)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { res.Body.Close() })
		return res
	}
	other := events()
	if other.StatusCode != 200 {
		t.Fatalf("events: %d", other.StatusCode)
	}
	bufio.NewReader(other.Body).ReadString('\n') // ": connected", sent once the stream holds the PR
	_, body := e.do(t, "GET", pr+"/doc", "")
	var first doc.Snapshot
	if json.Unmarshal([]byte(body), &first) != nil || first.Pr.Generation == "" {
		t.Fatalf("doc: %s", body)
	}
	dir := paths.PRDir(e.stores.Root, prstest.PR)
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	if code, body := e.do(t, "PUT", pr+"/tabs/notes", tabFile+`"title":"Notes","blocks":[{"type":"prose","markdown":"y"}]}`); code != 404 {
		t.Fatalf("write before the rebuild: %d %s, want 404", code, body)
	}
	if _, err := os.Stat(filepath.Join(dir, "doc.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the write stored a document: %v", err)
	}
	if res := events(); res.StatusCode != 404 {
		t.Fatalf("events before the rebuild: %d, want 404", res.StatusCode)
	}
	code, body := e.do(t, "GET", pr+"/doc", "")
	var snap doc.Snapshot
	if code != 200 || json.Unmarshal([]byte(body), &snap) != nil || len(snap.Hunks) != 1 || len(snap.Tabs) != 2 {
		t.Fatalf("doc after deletion: %d %s", code, body)
	}
	// Built from nothing, it is a new generation: its hunk ids start again.
	if snap.Pr.Generation == "" || snap.Pr.Generation == first.Pr.Generation {
		t.Fatalf("generation %q after the rebuild, was %q", snap.Pr.Generation, first.Pr.Generation)
	}
	if _, err := os.Stat(filepath.Join(dir, "base.json")); err != nil {
		t.Fatalf("base not stored again: %v", err)
	}
	if res := events(); res.StatusCode != 200 {
		t.Fatalf("events after the rebuild: %d, want 200", res.StatusCode)
	}
	if code, body := e.do(t, "GET", "/api/prs", ""); code != 200 || !strings.Contains(body, `"number":7`) {
		t.Fatalf("index after the rebuild: %d %s", code, body)
	}
}

// A refresh of a PR whose files were deleted builds it again from GitHub
// only while a page subscribes to it: the page then hears of a new base and
// every route answers for the PR again.
func TestRefreshRebuildsDeletedFiles(t *testing.T) {
	e := newEnv(t)
	if code, body := e.do(t, "GET", pr+"/doc", ""); code != 200 {
		t.Fatalf("doc: %d %s", code, body)
	}
	live := github.Snapshot{HeadOid: e.fix.Head, BaseRefName: "main", BaseRefOid: e.fix.Base, Threads: []github.Thread{}, Info: prstest.Info}
	e.watch.FetchSnapshot = func(context.Context, github.PR) (github.Snapshot, error) { return live, nil }
	e.watch.AfterRefresh = api.RefreshBase(e.deps)
	dir := paths.PRDir(e.stores.Root, prstest.PR)
	ctx := context.Background()

	// Nobody subscribes: the refresh builds nothing.
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	e.watch.Refresh(ctx, prstest.PR)
	if _, err := os.Stat(filepath.Join(dir, "base.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a refresh with no subscriber stored a base: %v", err)
	}
	if code, body := e.do(t, "GET", "/api/prs", ""); code != 200 || body != "[]\n" {
		t.Fatalf("index without a subscriber: %d %s", code, body)
	}

	// A page subscribes: one refresh makes the PR whole again.
	sub, cancel := e.watch.Subscribe(prstest.PR)
	defer cancel()
	ch := &queue{sub: sub}
	e.watch.Refresh(ctx, prstest.PR)
	ev := ch.next(t)
	for ev.Name == "snapshot" {
		ev = ch.next(t)
	}
	if ev.Name != "base" || string(ev.Data) != `{"diff":"new"}` {
		t.Fatalf("event = %s %s", ev.Name, ev.Data)
	}
	ch.none(t)
	if _, err := os.Stat(filepath.Join(dir, "base.json")); err != nil {
		t.Fatalf("base not stored again: %v", err)
	}
	if code, body := e.do(t, "GET", "/api/prs", ""); code != 200 || !strings.Contains(body, `"number":7`) {
		t.Fatalf("index after the rebuild: %d %s", code, body)
	}
	if code, body := e.do(t, "PUT", pr+"/tabs/notes", tabFile+`"title":"Notes","blocks":[{"type":"prose","markdown":"x"}]}`); code != 200 {
		t.Fatalf("write after the rebuild: %d %s", code, body)
	}
}

// lockedBuffer is a log output read while handlers may still write to it.
type lockedBuffer struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// A document request the client cancels while the base is read from
// GitHub is no GitHub failure: nothing is logged and no page hears of it.
func TestCancelledDocIsNoFailure(t *testing.T) {
	e := newEnv(t)
	started := make(chan struct{})
	e.stores.GitHub.Metadata = func(ctx context.Context, _ paths.PR) (github.Metadata, error) {
		close(started)
		<-ctx.Done()
		return github.Metadata{}, fmt.Errorf("%w: %v", github.ErrUnavailable, ctx.Err())
	}
	sub, cancelSub := e.watch.Subscribe(prstest.PR)
	defer cancelSub()
	var logs lockedBuffer
	log.SetOutput(&logs)
	defer log.SetOutput(os.Stderr)

	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "GET", e.srv.URL+pr+"/doc", nil)
	done := make(chan struct{})
	go func() {
		defer close(done)
		if res, err := http.DefaultClient.Do(req); err == nil {
			res.Body.Close()
		}
	}()
	<-started
	cancel()
	<-done
	e.srv.Close() // waits for the handler to return
	if got := logs.String(); got != "" {
		t.Fatalf("logged %q", got)
	}
	(&queue{sub: sub}).none(t)
}

// The document route answers 404, as the write routes do, when the PR's
// files go away between building its base and reading it.
func TestDocOfVanishedFilesIs404(t *testing.T) {
	e := newEnv(t)
	e.stores.Announce = func(p paths.PR, _ doc.Snapshot, _ prs.Diff, _ error) {
		os.RemoveAll(paths.PRDir(e.stores.Root, p))
	}
	if code, body := e.do(t, "GET", pr+"/doc", ""); code != 404 || !strings.Contains(body, "unknown pull request") {
		t.Fatalf("doc: %d %s, want 404", code, body)
	}
}

// A PR whose base is stored answers its document from the store, without
// waiting on GitHub: what is newer comes through its events stream.
func TestStoredDocAnswersWithoutGitHub(t *testing.T) {
	e := newEnv(t)
	if code, body := e.do(t, "GET", pr+"/doc", ""); code != 200 {
		t.Fatalf("first doc: %d %s", code, body)
	}
	var reads atomic.Int32
	blocked := func(ctx context.Context) error {
		reads.Add(1)
		<-ctx.Done()
		return ctx.Err()
	}
	e.stores.GitHub.Metadata = func(ctx context.Context, _ paths.PR) (github.Metadata, error) {
		return github.Metadata{}, blocked(ctx)
	}
	e.stores.GitHub.Diff = func(ctx context.Context, _ paths.PR) (string, error) {
		return "", blocked(ctx)
	}
	e.watch.FetchSnapshot = func(ctx context.Context, _ github.PR) (github.Snapshot, error) {
		return github.Snapshot{}, blocked(ctx)
	}
	start := time.Now()
	code, body := e.do(t, "GET", pr+"/doc", "")
	var snap doc.Snapshot
	if code != 200 || json.Unmarshal([]byte(body), &snap) != nil || snap.Pr.HeadOid != e.fix.Head {
		t.Fatalf("stored doc: %d %s", code, body)
	}
	if took := time.Since(start); took > time.Second || reads.Load() != 0 {
		t.Fatalf("stored doc took %v and read GitHub %d times", took, reads.Load())
	}
}

// Warming a PR from the inbox is a document request: it builds the PR's
// base and changes nothing the inbox shows (the doc column, new, woke).
func TestDocRequestLeavesTheInboxAlone(t *testing.T) {
	e := newEnv(t)
	p := widgets()
	p.Owner, p.Repo = "acme", "widgets"
	p.Timeline = []github.Event{{Kind: github.EventComment, By: github.Person{Login: "kai"}, At: time.Now().Add(time.Hour)}}
	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{p}}, nil)
	before := e.readInbox(t, "?fresh=1")
	if code, body := e.do(t, "GET", pr+"/doc", ""); code != 200 {
		t.Fatalf("doc: %d %s", code, body)
	}
	after := e.readInbox(t, "")
	b, a := requested(t, before), requested(t, after)
	if a.Doc != inbox.DocNone || a.New != b.New || !a.New || a.Woke != nil {
		t.Fatalf("before %+v, after %+v", b, a)
	}
}

// tabFile and blockFile open a tab or block body with its "$schema".
var (
	tabFile   = `{"$schema":"` + api.TabSchema.ID + `",`
	blockFile = `{"$schema":"` + api.BlockSchema.ID + `",`
)
