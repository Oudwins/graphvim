package api

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/watch"
)

type fakeRegistry struct {
	ok bool
}

func (f fakeRegistry) Has(github.PR) bool { return f.ok }

func newMux(reg Registry) *http.ServeMux {
	mux := http.NewServeMux()
	m := watch.New(func(github.PR) string { return "" })
	Register(mux, Deps{Watch: m, Registry: reg})
	return mux
}

func TestUnknownPRIs404(t *testing.T) {
	mux := newMux(fakeRegistry{ok: false})
	r := httptest.NewRequest("GET", "/api/pr/acme/widgets/42/events", nil)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", w.Code)
	}
}

func TestBadPathIs400(t *testing.T) {
	mux := newMux(fakeRegistry{ok: true})
	for _, path := range []string{
		"/api/pr/..\\acme/widgets/42/events",
		"/api/pr/acme/..%2fwidgets/42/events",
	} {
		r := httptest.NewRequest("GET", path, nil)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code == http.StatusOK {
			t.Fatalf("%s: unexpected 200", path)
		}
	}
}

func TestAllMethodsRegistered(t *testing.T) {
	mux := newMux(fakeRegistry{ok: false})
	// POST routes with a body should go through handler and hit Registry 404.
	cases := []struct {
		method, path string
	}{
		{"GET", "/api/pr/acme/widgets/42/events"},
		{"POST", "/api/pr/acme/widgets/42/threads"},
		{"POST", "/api/pr/acme/widgets/42/threads/T1/replies"},
		{"POST", "/api/pr/acme/widgets/42/threads/T1/resolve"},
		{"DELETE", "/api/pr/acme/widgets/42/comments/C1"},
		{"POST", "/api/pr/acme/widgets/42/review"},
		{"POST", "/api/pr/acme/widgets/42/comments"},
		{"POST", "/api/pr/acme/widgets/42/attachments"},
	}
	for _, c := range cases {
		r := httptest.NewRequest(c.method, c.path, nil)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != http.StatusNotFound {
			t.Fatalf("%s %s: status = %d, want 404 (unknown PR)", c.method, c.path, w.Code)
		}
	}
}

// Closing the page that opened the events stream must not cancel the
// refresh it started: other pages wait for that fetch.
func TestEventsRefreshOutlivesRequest(t *testing.T) {
	cache := filepath.Join(t.TempDir(), "snap.json")
	m := watch.New(func(github.PR) string { return cache })
	started, release, fetched := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	m.FetchSnapshot = func(ctx context.Context, _ github.PR) (github.Snapshot, error) {
		close(started)
		<-release
		fetched <- ctx.Err()
		return github.Snapshot{Threads: []github.Thread{}}, nil
	}
	m.DiffHash = func(context.Context, github.PR) (string, error) { return "h", nil }
	mux := http.NewServeMux()
	stores := prs.New(t.TempDir(), prs.GitHub{})
	dir := t.TempDir()
	in := inbox.New(t.Context(), filepath.Join(dir, "inbox.json"), filepath.Join(dir, "inbox-read.json"), filepath.Join(dir, "config.json"), nil, stores)
	Register(mux, Deps{Watch: m, Registry: fakeRegistry{ok: true}, PRs: stores, Inbox: in})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/api/pr/acme/widgets/42/events", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	<-started
	cancel()
	res.Body.Close()
	time.Sleep(50 * time.Millisecond)
	close(release)
	if err := <-fetched; err != nil {
		t.Fatalf("refresh context ended with the request: %v", err)
	}
	// Let the refresh finish writing its cache before the test cleans up.
	for range 500 {
		if _, err := os.Stat(cache); err == nil {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("refresh did not finish")
}

// A mutation answers without waiting for the refresh after it, and closing
// the page that sent it does not cancel that refresh.
func TestMutateAnswersBeforeRefresh(t *testing.T) {
	cache := filepath.Join(t.TempDir(), "snap.json")
	m := watch.New(func(github.PR) string { return cache })
	started, release, fetched := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	m.FetchSnapshot = func(ctx context.Context, _ github.PR) (github.Snapshot, error) {
		close(started)
		<-release
		fetched <- ctx.Err()
		return github.Snapshot{Threads: []github.Thread{}}, nil
	}
	m.DiffHash = func(context.Context, github.PR) (string, error) { return "h", nil }
	h := &handlers{d: Deps{Watch: m, Registry: fakeRegistry{ok: true}}}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/pr/{owner}/{repo}/{number}/x", func(w http.ResponseWriter, r *http.Request) {
		mutate(h, w, r, func(context.Context, github.PR, struct{}) error { return nil })
	})
	ctx, cancel := context.WithCancel(context.Background())
	r := httptest.NewRequestWithContext(ctx, "POST", "/api/pr/acme/widgets/42/x", strings.NewReader("{}"))
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		mux.ServeHTTP(w, r)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		close(release)
		t.Fatal("the answer waited for the refresh")
	}
	if w.Code != http.StatusNoContent {
		t.Fatalf("status = %d", w.Code)
	}
	<-started
	cancel()
	close(release)
	if err := <-fetched; err != nil {
		t.Fatalf("refresh context ended with the request: %v", err)
	}
	for range 500 {
		if _, err := os.Stat(cache); err == nil {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("refresh did not finish")
}

// A path in its escaped form (see git.EscapePath) is refused before gh runs:
// it is not the file's name on GitHub.
func TestAddThreadRefusesEscapedPath(t *testing.T) {
	t.Setenv("PATH", t.TempDir()) // no gh: a call to it fails with 502
	mux := newMux(fakeRegistry{ok: true})
	r := httptest.NewRequest("POST", "/api/pr/acme/widgets/42/threads", strings.NewReader(`{"commitOid":"c","path":"a\\xff.txt","line":1,"side":"RIGHT","body":"b"}`))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `cannot comment on a\xff.txt: the name is shown escaped`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}

// A mutation the client cancels while GitHub is asked is no failure: nothing
// is logged, nothing answered, and no page hears of it.
func TestCancelledMutationIsNoFailure(t *testing.T) {
	m := watch.New(func(github.PR) string { return filepath.Join(t.TempDir(), "snap.json") })
	var fetched atomic.Int32
	m.FetchSnapshot = func(context.Context, github.PR) (github.Snapshot, error) {
		fetched.Add(1)
		return github.Snapshot{Threads: []github.Thread{}}, nil
	}
	pr := github.PR{Owner: "acme", Repo: "widgets", Number: 42}
	sub, cancelSub := m.Subscribe(pr)
	defer cancelSub()
	h := &handlers{d: Deps{Watch: m, Registry: fakeRegistry{ok: true}}}
	mux := http.NewServeMux()
	started := make(chan struct{})
	mux.HandleFunc("POST /api/pr/{owner}/{repo}/{number}/x", func(w http.ResponseWriter, r *http.Request) {
		mutate(h, w, r, func(ctx context.Context, _ github.PR, _ struct{}) error {
			close(started)
			<-ctx.Done()
			return fmt.Errorf("%w: %v", github.ErrUnavailable, ctx.Err())
		})
	})
	// mutate logs from the handler, which has returned when logs is read.
	var logs strings.Builder
	log.SetOutput(&logs)
	defer log.SetOutput(os.Stderr)

	ctx, cancel := context.WithCancel(context.Background())
	r := httptest.NewRequestWithContext(ctx, "POST", "/api/pr/acme/widgets/42/x", strings.NewReader("{}"))
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		mux.ServeHTTP(w, r)
	}()
	<-started
	cancel()
	<-done
	if got := logs.String(); got != "" {
		t.Fatalf("logged %q", got)
	}
	if w.Body.Len() > 0 {
		t.Fatalf("answered %d %q", w.Code, w.Body.String())
	}
	time.Sleep(50 * time.Millisecond)
	if events := sub.Take(); len(events) > 0 || fetched.Load() > 0 {
		t.Fatalf("events %+v, %d refreshes after a cancelled mutation", events, fetched.Load())
	}
}

// The request is cancelled before the upload starts, so gh never runs: exec
// refuses to start a command whose context is done.
func TestCancelledUploadIsNoFailure(t *testing.T) {
	m := watch.New(func(github.PR) string { return filepath.Join(t.TempDir(), "snap.json") })
	pr := github.PR{Owner: "acme", Repo: "widgets", Number: 42}
	sub, cancelSub := m.Subscribe(pr)
	defer cancelSub()
	mux := http.NewServeMux()
	Register(mux, Deps{Watch: m, Registry: fakeRegistry{ok: true}})
	var logs strings.Builder
	log.SetOutput(&logs)
	defer log.SetOutput(os.Stderr)

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r := httptest.NewRequestWithContext(ctx, "POST", "/api/pr/acme/widgets/42/attachments?name=a.png", strings.NewReader("png"))
	r.Header.Set("Content-Type", "image/png")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if got := logs.String(); got != "" {
		t.Fatalf("logged %q", got)
	}
	if w.Body.Len() > 0 {
		t.Fatalf("answered %d %q", w.Code, w.Body.String())
	}
	if events := sub.Take(); len(events) > 0 {
		t.Fatalf("events %+v after a cancelled upload", events)
	}
}

// The events stream starts with the PR's checkout status, and each change
// after it follows as a "checkout" event.
func TestEventsCarryTheCheckoutStatus(t *testing.T) {
	m := watch.New(func(github.PR) string { return "" })
	m.FetchSnapshot = func(ctx context.Context, _ github.PR) (github.Snapshot, error) {
		<-ctx.Done()
		return github.Snapshot{}, ctx.Err()
	}
	stores := prs.New(t.TempDir(), prs.GitHub{})
	dir := t.TempDir()
	in := inbox.New(t.Context(), filepath.Join(dir, "inbox.json"), filepath.Join(dir, "inbox-read.json"), filepath.Join(dir, "config.json"), nil, stores)
	deps := Deps{Watch: m, Registry: fakeRegistry{ok: true}, PRs: stores, Inbox: in}
	mux := http.NewServeMux()
	Register(mux, deps)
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
	read := func(want string) {
		t.Helper()
		var got strings.Builder
		buf := make([]byte, 512)
		for !strings.Contains(got.String(), want) {
			n, err := res.Body.Read(buf)
			if err != nil {
				t.Fatalf("read %q, want %q: %v", got.String(), want, err)
			}
			got.Write(buf[:n])
		}
	}
	read("event: checkout\ndata: {\"state\":\"none\"}\n\n")
	AnnounceCheckout(deps)(github.PR{Owner: "acme", Repo: "widgets", Number: 42}, prs.Checkout{State: prs.CheckoutReady, Head: "abc"})
	read("event: checkout\ndata: {\"state\":\"ready\",\"head\":\"abc\"}\n\n")
}
