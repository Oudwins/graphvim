package api

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/outbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/watch"
)

// OpenTestOutbox is an outbox in dir (a second one on it is the daemon
// started again) whose writes GitHub refuses until a test sets Run.
func OpenTestOutbox(t *testing.T, dir string) *outbox.Outbox {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	ob, err := outbox.Open(ctx, filepath.Join(dir, "outbox.json"))
	if err != nil {
		t.Fatal(err)
	}
	ob.Run = func(context.Context, paths.PR, outbox.Write) (outbox.Made, error) {
		return outbox.Made{}, fmt.Errorf("%w: %w: offline", github.ErrUnavailable, github.ErrRefused)
	}
	ob.Backoff = func(int) time.Duration { return time.Millisecond }
	t.Cleanup(func() {
		cancel()
		ob.Wait()
	})
	return ob
}

func testOutbox(t *testing.T, run func(context.Context, paths.PR, outbox.Write) (outbox.Made, error)) *outbox.Outbox {
	t.Helper()
	ob := OpenTestOutbox(t, t.TempDir())
	if run != nil {
		ob.Run = run
	}
	return ob
}

var widgets = github.PR{Owner: "acme", Repo: "widgets", Number: 42}

// fakeGitHub takes the writes the outbox sends: each waits for release
// (when set), is logged, and is answered with refuse (when set).
type fakeGitHub struct {
	mu      sync.Mutex
	release chan struct{}
	sent    []outbox.Write
	ctxErrs []error
	refuse  error
}

func (f *fakeGitHub) run(ctx context.Context, _ paths.PR, w outbox.Write) (outbox.Made, error) {
	if f.release != nil {
		<-f.release
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sent = append(f.sent, w)
	f.ctxErrs = append(f.ctxErrs, ctx.Err())
	if f.refuse != nil {
		return outbox.Made{}, f.refuse
	}
	return outbox.Made{Comment: "C_" + w.Kind}, nil
}

func (f *fakeGitHub) log() []outbox.Write {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.sent)
}

func outboxEnv(t *testing.T, gh *fakeGitHub) (*http.ServeMux, Deps) {
	t.Helper()
	m := watch.New(func(github.PR) string { return filepath.Join(t.TempDir(), "snap.json") })
	m.FetchSnapshot = func(context.Context, github.PR) (github.Snapshot, error) {
		return github.Snapshot{Viewer: "rin", Threads: []github.Thread{}}, nil
	}
	m.DiffHash = func(context.Context, github.PR) (string, error) { return "h", nil }
	d := Deps{Watch: m, Registry: fakeRegistry{ok: true}, Outbox: testOutbox(t, gh.run)}
	mux := http.NewServeMux()
	Register(mux, d)
	StartOutbox(d)
	return mux, d
}

func call(t *testing.T, mux *http.ServeMux, method, path, body string) (int, outbox.View, string) {
	t.Helper()
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader(body)))
	var v outbox.View
	if w.Code < 300 {
		if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
			t.Fatalf("%s %s: %d %q: %v", method, path, w.Code, w.Body.String(), err)
		}
	}
	return w.Code, v, w.Body.String()
}

// idle waits until the PR's outbox has no entry that is not failed.
func idle(t *testing.T, ob *outbox.Outbox) outbox.View {
	t.Helper()
	for range 500 {
		v := ob.View(widgets)
		if !slices.ContainsFunc(v.Entries, func(e outbox.Entry) bool { return e.State != outbox.StateFailed }) {
			return v
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("outbox did not settle: %+v", ob.View(widgets))
	return outbox.View{}
}

// The write routes answer 202 with the PR's outbox once the write is kept,
// before GitHub has it; the same id twice is one write; GitHub gets them in
// order on a context no request ends; the open pages hear of every change,
// and of the snapshot read again before the writes leave.
func TestWritesQueue(t *testing.T) {
	gh := &fakeGitHub{release: make(chan struct{})}
	mux, d := outboxEnv(t, gh)
	sub, cancel := d.Watch.Subscribe(widgets)
	defer cancel()
	base := "/api/pr/acme/widgets/42"

	code, v, body := call(t, mux, "POST", base+"/threads", `{"id":"w1","commitOid":"c","path":"a.go","line":3,"side":"RIGHT","startLine":1,"startSide":"RIGHT","body":"hi"}`)
	if code != 202 || len(v.Entries) != 1 {
		t.Fatalf("thread: %d %s", code, body)
	}
	if e := v.Entries[0]; e.ID != "w1" || e.State != outbox.StatePending || e.Kind != outbox.KindThread || e.Path != "a.go" || e.Line != 3 || *e.StartLine != 1 || e.Body != "hi" || e.PR != widgets {
		t.Fatalf("entry %+v", e)
	}
	if code, v, body = call(t, mux, "POST", base+"/threads", `{"id":"w1","commitOid":"c","path":"a.go","line":3,"side":"RIGHT","body":"again"}`); code != 202 || len(v.Entries) != 1 || v.Entries[0].Body != "hi" {
		t.Fatalf("same id: %d %s", code, body)
	}
	for _, c := range []struct{ path, body, want string }{
		{"/threads", `{"id":"w9","commitOid":"c","path":"a\\xff.go","line":1,"side":"RIGHT","body":"b"}`, "shown escaped"},
		{"/comments", `{"id":"","body":"b"}`, "is not 1 to 100"},
		{"/comments", `{"id":"a b","body":"b"}`, "is not 1 to 100"},
		{"/review", `not json`, "invalid"},
	} {
		if code, _, body := call(t, mux, "POST", base+c.path, c.body); code != 400 || !strings.Contains(body, c.want) {
			t.Errorf("POST %s %s: %d %s", c.path, c.body, code, body)
		}
	}
	for _, c := range []struct{ method, path, body string }{
		{"POST", "/threads/T1/replies", `{"id":"w2","commitOid":"c","body":"yes"}`},
		{"POST", "/threads/T1/resolve", `{"id":"w3","resolved":true}`},
		{"DELETE", "/comments/C1", `{"id":"w4"}`},
		{"POST", "/comments", `{"id":"w5","body":"thanks"}`},
		{"POST", "/review", `{"id":"w6","commitOid":"c","event":"APPROVE","body":"ok"}`},
		{"PUT", "/closed", `{"id":"w7"}`},
	} {
		if code, _, body := call(t, mux, c.method, base+c.path, c.body); code != 202 {
			t.Fatalf("%s %s: %d %s", c.method, c.path, code, body)
		}
	}
	close(gh.release)
	idle(t, d.Outbox)

	var got []string
	for _, w := range gh.log() {
		got = append(got, fmt.Sprintf("%s %s%s%s%v%s", w.Kind, w.Thread, w.Comment, w.Body, w.Resolved, w.Event))
	}
	if want := "[thread hifalse reply T1yesfalse resolve T1true delete C1false comment thanksfalse review okfalseAPPROVE close false]"; fmt.Sprint(got) != want {
		t.Fatalf("sent %v\nwant %s", got, want)
	}
	for _, err := range gh.ctxErrs {
		if err != nil {
			t.Fatalf("sent on an ended context: %v", err)
		}
	}

	var names []string
	var last outbox.View
	for range 100 {
		for _, e := range sub.Take() {
			names = append(names, e.Name)
			if e.Name == "outbox" {
				json.Unmarshal(e.Data, &last)
			}
		}
		if len(last.Entries) == 0 && slices.Contains(names, "snapshot") {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if len(last.Entries) != 0 || slices.Index(names, "snapshot") < 0 || names[len(names)-1] != "outbox" {
		t.Fatalf("events %v, last outbox %+v", names, last)
	}
}

// A refused write stays failed with GitHub's message until it is dismissed
// or sent again; only a failed write can be either.
func TestFailedWriteRoutes(t *testing.T) {
	gh := &fakeGitHub{refuse: fmt.Errorf("%w: %w: Pull request review thread line must be part of the diff", github.ErrUnavailable, github.ErrRefused)}
	mux, d := outboxEnv(t, gh)
	base := "/api/pr/acme/widgets/42"
	for _, id := range []string{"w1", "w2"} {
		if code, _, body := call(t, mux, "POST", base+"/comments", `{"id":"`+id+`","body":"b"}`); code != 202 {
			t.Fatalf("%d %s", code, body)
		}
	}
	v := idle(t, d.Outbox)
	if len(v.Entries) != 2 || v.Entries[0].State != outbox.StateFailed || !strings.Contains(v.Entries[0].Error, "must be part of the diff") {
		t.Fatalf("after the refusal %+v", v)
	}
	if code, _, _ := call(t, mux, "DELETE", base+"/outbox/nope", `{}`); code != 404 {
		t.Fatalf("dismiss of no write: %d", code)
	}
	if code, _, _ := call(t, mux, "POST", "/api/pr/acme/gadgets/1/outbox/w1/retry", `{}`); code != 404 {
		t.Fatalf("retry on another PR: %d", code)
	}
	if code, v, body := call(t, mux, "DELETE", base+"/outbox/w1", `{}`); code != 200 || len(v.Entries) != 1 || v.Entries[0].ID != "w2" {
		t.Fatalf("dismiss: %d %s", code, body)
	}
	gh.mu.Lock()
	gh.refuse = nil
	gh.release = make(chan struct{})
	gh.mu.Unlock()
	if code, v, body := call(t, mux, "POST", base+"/outbox/w2/retry", `{}`); code != 200 || v.Entries[0].State != outbox.StatePending {
		t.Fatalf("retry: %d %s", code, body)
	}
	if code, _, body := call(t, mux, "DELETE", base+"/outbox/w2", `{}`); code != 409 {
		t.Fatalf("dismiss of a write being sent: %d %s", code, body)
	}
	close(gh.release)
	if v := idle(t, d.Outbox); len(v.Entries) != 0 {
		t.Fatalf("after the retry %+v", v)
	}
}

// The events stream starts with the PR's outbox, so a page loaded again
// shows the writes still being sent, or failed.
func TestEventsStartWithOutbox(t *testing.T) {
	gh := &fakeGitHub{release: make(chan struct{})}
	defer close(gh.release)
	m := watch.New(func(github.PR) string { return filepath.Join(t.TempDir(), "snap.json") })
	m.FetchSnapshot = func(context.Context, github.PR) (github.Snapshot, error) {
		return github.Snapshot{}, errors.New("offline")
	}
	stores := prs.New(t.TempDir(), prs.GitHub{})
	dir := t.TempDir()
	in := inbox.New(t.Context(), filepath.Join(dir, "inbox.json"), filepath.Join(dir, "inbox-read.json"), filepath.Join(dir, "config.json"), nil, stores)
	d := Deps{Watch: m, Registry: fakeRegistry{ok: true}, PRs: stores, Inbox: in, Outbox: testOutbox(t, gh.run)}
	mux := http.NewServeMux()
	Register(mux, d)
	StartOutbox(d)
	if _, err := d.Outbox.Add("w1", widgets, outbox.Write{Kind: outbox.KindComment, Body: "queued"}); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(mux)
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/api/pr/acme/widgets/42/events", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	lines := bufio.NewScanner(res.Body)
	for lines.Scan() {
		if lines.Text() != "event: outbox" {
			continue
		}
		lines.Scan()
		var v outbox.View
		if err := json.Unmarshal([]byte(strings.TrimPrefix(lines.Text(), "data: ")), &v); err != nil || len(v.Entries) != 1 || v.Entries[0].Body != "queued" {
			t.Fatalf("outbox event %q: %v", lines.Text(), err)
		}
		return
	}
	t.Fatal("no outbox event")
}

// A review sent has the inbox read GitHub again, so the PR moves between
// its sections at once; the other writes do not.
func TestReviewReadsInbox(t *testing.T) {
	gh := &fakeGitHub{}
	m := watch.New(func(github.PR) string { return filepath.Join(t.TempDir(), "snap.json") })
	m.FetchSnapshot = func(context.Context, github.PR) (github.Snapshot, error) {
		return github.Snapshot{Viewer: "rin", Threads: []github.Thread{}}, nil
	}
	m.DiffHash = func(context.Context, github.PR) (string, error) { return "h", nil }
	stores := prs.New(t.TempDir(), prs.GitHub{})
	dir := t.TempDir()
	var mu sync.Mutex
	reads := 0
	fetch := func(context.Context) (github.Inbox, error) {
		mu.Lock()
		defer mu.Unlock()
		reads++
		return github.Inbox{Viewer: github.Person{Login: "rin"}}, nil
	}
	read := func() int {
		mu.Lock()
		defer mu.Unlock()
		return reads
	}
	in := inbox.New(t.Context(), filepath.Join(dir, "inbox.json"), filepath.Join(dir, "inbox-read.json"), filepath.Join(dir, "config.json"), fetch, stores)
	d := Deps{Watch: m, Registry: fakeRegistry{ok: true}, PRs: stores, Inbox: in, Outbox: testOutbox(t, gh.run)}
	StartOutbox(d)

	if _, err := d.Outbox.Add("w1", widgets, outbox.Write{Kind: outbox.KindComment, Body: "hi"}); err != nil {
		t.Fatal(err)
	}
	idle(t, d.Outbox)
	if n := read(); n != 0 {
		t.Fatalf("a comment read the inbox %d times", n)
	}
	if _, err := d.Outbox.Add("w2", widgets, outbox.Write{Kind: outbox.KindReview, Event: "APPROVE"}); err != nil {
		t.Fatal(err)
	}
	idle(t, d.Outbox)
	if n := read(); n != 1 {
		t.Fatalf("a review read the inbox %d times, want 1", n)
	}
}
