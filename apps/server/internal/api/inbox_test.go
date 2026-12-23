package api_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/outbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// fakeInbox is GitHub's side of the inbox: gh, or err when set.
type fakeInbox struct {
	mu  sync.Mutex
	gh  github.Inbox
	err error
}

func (f *fakeInbox) fetch(context.Context) (github.Inbox, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.gh, f.err
}

func (f *fakeInbox) set(gh github.Inbox, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.gh, f.err = gh, err
}

// widgets is the fixture's PR, by kai, asking the viewer rin for a review.
func widgets() github.InboxPR {
	return github.InboxPR{
		Owner: "Acme", Repo: "Widgets", Number: 7, Title: "Spell three", URL: "https://github.com/Acme/Widgets/pull/7",
		BaseRefName: "main", UpdatedAt: time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC),
		Author:          github.Person{Login: "kai"},
		ReviewRequested: true,
		Requests:        []github.ReviewRequest{{Login: "rin"}},
		Mergeable:       "MERGEABLE", MergeStateStatus: "CLEAN",
	}
}

func (e *env) readInbox(t *testing.T, query string) inbox.Inbox {
	t.Helper()
	code, body := e.do(t, "GET", "/api/inbox"+query, "")
	var in inbox.Inbox
	if code != 200 || json.Unmarshal([]byte(body), &in) != nil {
		t.Fatalf("inbox: %d %s", code, body)
	}
	return in
}

func requested(t *testing.T, in inbox.Inbox) inbox.PR {
	t.Helper()
	if len(in.Groups) != 4 || in.Groups[1].ID != "requested" || len(in.Groups[1].PRs) != 1 {
		t.Fatalf("groups %+v", in.Groups)
	}
	return in.Groups[1].PRs[0]
}

func TestInboxRoute(t *testing.T) {
	e := newEnv(t)
	// No good read of GitHub yet: the failure, as the other routes answer it.
	if code, body := e.do(t, "GET", "/api/inbox", ""); code != 502 || !strings.Contains(body, "offline") {
		t.Fatalf("offline: %d %s", code, body)
	}
	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{widgets()}}, nil)
	p := requested(t, e.readInbox(t, ""))
	if p.Key.Owner != "acme" || p.Key.Repo != "widgets" || p.Owner != "Acme" || p.Doc != inbox.DocNone || p.New || p.Snooze != nil {
		t.Fatalf("pr %+v", p)
	}

	// The review doc state follows the PR's store at every read.
	e.prepare(t)
	if code, body := e.do(t, "PUT", pr+"/tabs/notes", tabFile+`"title":"Notes","blocks":[{"type":"prose","markdown":"x"}]}`); code != 200 {
		t.Fatalf("put tab: %d %s", code, body)
	}
	if p := requested(t, e.readInbox(t, "")); p.Doc != inbox.DocWritten {
		t.Fatalf("written: %s", p.Doc)
	}
	e.fix.SetHead(e.fix.Repo.Commit(map[string]string{"b.go": "x\n"}))
	e.prepare(t)
	if p := requested(t, e.readInbox(t, "")); p.Doc != inbox.DocStale {
		t.Fatalf("stale: %s", p.Doc)
	}

	// A failed fresh read serves the last good one with the failure.
	e.inbox.set(github.Inbox{}, errGitHub)
	in := e.readInbox(t, "?fresh=1")
	if requested(t, in).Number != 7 || in.Failure != errGitHub.Error() {
		t.Fatalf("failure %q", in.Failure)
	}
}

var errGitHub = errors.New("gh: To get started with GitHub CLI, please run: gh auth login")

func TestSnoozeRoutes(t *testing.T) {
	e := newEnv(t)
	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{widgets()}}, nil)
	until := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	// Before any read the PR is not in the inbox.
	if code, _ := e.do(t, "PUT", pr+"/snooze", `{"kind":"activity"}`); code != 404 {
		t.Fatalf("snooze before a read: %d", code)
	}
	e.readInbox(t, "")
	for _, c := range []struct {
		path, body string
		code       int
	}{
		{pr + "/snooze", `{"kind":"soon"}`, 400},
		{pr + "/snooze", `{"kind":"time","until":"2020-01-01T00:00:00Z"}`, 400},
		{pr + "/snooze", `{"kind":"activity","extra":1}`, 400},
		{pr + "/snooze", `not json`, 400},
		{"/api/pr/acme/widgets/8/snooze", `{"kind":"activity"}`, 404},
	} {
		if code, body := e.do(t, "PUT", c.path, c.body); code != c.code {
			t.Fatalf("PUT %s %s: %d %s, want %d", c.path, c.body, code, body, c.code)
		}
	}
	// The write answers with the inbox, the PR moved, without a read of
	// GitHub; later reads agree.
	e.inbox.set(github.Inbox{}, errGitHub)
	code, body := e.do(t, "PUT", pr+"/snooze", `{"kind":"time","until":"`+until+`"}`)
	var in inbox.Inbox
	if code != 200 || json.Unmarshal([]byte(body), &in) != nil {
		t.Fatalf("snooze: %d %s", code, body)
	}
	for _, in := range []inbox.Inbox{in, e.readInbox(t, "")} {
		if len(in.Snoozed) != 1 || in.Snoozed[0].Snooze.Until != until || in.Snoozed[0].Group != "requested" || len(in.Groups[1].PRs) != 0 || in.Failure != "" {
			t.Fatalf("snoozed %+v", in)
		}
	}
	code, body = e.do(t, "DELETE", pr+"/snooze", "")
	if code != 200 || json.Unmarshal([]byte(body), &in) != nil {
		t.Fatalf("wake: %d %s", code, body)
	}
	for _, in := range []inbox.Inbox{in, e.readInbox(t, "")} {
		if p := requested(t, in); p.Snooze != nil || p.Woke != nil {
			t.Fatalf("woken by hand: %+v", p)
		}
	}
}

// Right after the daemon starts again, the inbox answers at once from the
// last read kept on disk, reading GitHub again in the background, and a
// snooze and a wake answer from it without reading GitHub.
func TestInboxAfterRestart(t *testing.T) {
	cache := t.TempDir()
	e := newEnvIn(t, cache)
	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{widgets()}}, nil)
	e.readInbox(t, "")
	e.srv.Close()

	again := newEnvIn(t, cache)
	again.inbox.set(github.Inbox{}, errGitHub)
	code, body := again.do(t, "PUT", pr+"/snooze", `{"kind":"activity"}`)
	var in inbox.Inbox
	if code != 200 || json.Unmarshal([]byte(body), &in) != nil || len(in.Snoozed) != 1 || in.Failure != "" {
		t.Fatalf("snooze after restart: %d %s", code, body)
	}
	code, body = again.do(t, "DELETE", pr+"/snooze", "")
	if code != 200 || json.Unmarshal([]byte(body), &in) != nil || requested(t, in).Snooze != nil || in.Failure != "" {
		t.Fatalf("wake after restart: %d %s", code, body)
	}
	// The read kept on disk is older than the reuse window only once the
	// window is over, so this read serves it without revalidating.
	if in := again.readInbox(t, ""); requested(t, in).Number != 7 || in.Failure != "" {
		t.Fatalf("read after restart: %+v", in)
	}
}

// Opening a PR's event stream (its page showing it) is looking at it.
func TestEventsAreALook(t *testing.T) {
	e := newEnv(t)
	gh := github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{}}
	e.inbox.set(gh, nil)
	e.readInbox(t, "") // the first load, with no PRs
	e.prepare(t)
	p := widgets()
	p.Timeline = []github.Event{{Kind: github.EventComment, By: github.Person{Login: "kai"}, At: time.Now().Add(-time.Minute)}}
	gh.PRs = []github.InboxPR{p}
	e.inbox.set(gh, nil)
	if p := requested(t, e.readInbox(t, "?fresh=1")); !p.New {
		t.Fatal("a PR never looked at is not new")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", e.srv.URL+pr+"/events", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if p := requested(t, e.readInbox(t, "")); p.New {
		t.Fatal("new after its page was open")
	}
}

// POST .../close and .../reopen queue a write to GitHub only past their
// checks, and answer with the inbox: the closed PR gone, the reopened one
// back. The outbox sends the writes after, in order.
func TestCloseRoutes(t *testing.T) {
	e := newEnv(t)
	var mu sync.Mutex
	var calls []string
	e.deps.Outbox.Run = func(_ context.Context, pr paths.PR, w outbox.Write) (outbox.Made, error) {
		mu.Lock()
		defer mu.Unlock()
		calls = append(calls, fmt.Sprintf("%s#%d %s %s", pr.Repo, pr.Number, w.Kind, w.Node))
		return outbox.Made{}, nil
	}
	sent := func() string {
		for range 500 {
			if len(e.deps.Outbox.View(paths.NewPR("acme", "widgets", 7)).Entries) == 0 {
				break
			}
			time.Sleep(5 * time.Millisecond)
		}
		mu.Lock()
		defer mu.Unlock()
		return fmt.Sprint(calls)
	}
	open := widgets()
	open.ID, open.ViewerCanClose = "PR_7", true
	locked := widgets()
	locked.Number, locked.URL, locked.ID = 8, "https://github.com/Acme/Widgets/pull/8", "PR_8"
	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{open, locked}}, nil)
	if code, _ := e.do(t, "POST", pr+"/close", `{}`); code != 404 {
		t.Fatalf("close before a read: %d", code)
	}
	if p := e.readInbox(t, "").Groups[1].PRs; len(p) != 2 || !p[0].ViewerCanClose || p[1].ViewerCanClose {
		t.Fatalf("viewerCanClose %+v", p)
	}
	for _, c := range []struct {
		path string
		code int
	}{
		{"/api/pr/acme/widgets/8/close", 403},
		{"/api/pr/acme/widgets/9/close", 404},
		{pr + "/reopen", 409},
	} {
		if code, body := e.do(t, "POST", c.path, `{}`); code != c.code {
			t.Fatalf("POST %s: %d %s, want %d", c.path, code, body, c.code)
		}
	}
	if code, body := e.do(t, "POST", pr+"/close", `{"id":"a b"}`); code != 400 || !strings.Contains(body, "is not 1 to 100") {
		t.Fatalf("bad id: %d %s", code, body)
	}
	if got := sent(); got != "[]" {
		t.Fatalf("refusals wrote to GitHub: %v", got)
	}
	code, body := e.do(t, "POST", pr+"/close", `{"id":"close-1"}`)
	var in inbox.Inbox
	if code != 200 || json.Unmarshal([]byte(body), &in) != nil {
		t.Fatalf("close: %d %s", code, body)
	}
	for _, in := range []inbox.Inbox{in, e.readInbox(t, "")} {
		if p := in.Groups[1].PRs; len(p) != 1 || p[0].Number != 8 {
			t.Fatalf("after close %+v", p)
		}
	}
	code, body = e.do(t, "POST", pr+"/reopen", ``)
	if code != 200 || json.Unmarshal([]byte(body), &in) != nil || len(in.Groups[1].PRs) != 2 {
		t.Fatalf("reopen: %d %s", code, body)
	}
	if got := sent(); got != "[widgets#7 close PR_7 widgets#7 reopen PR_7]" {
		t.Fatalf("GitHub calls %v", got)
	}
}
