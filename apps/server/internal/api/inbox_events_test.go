package api_test

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// inboxStream is an open GET /api/inbox/events.
type inboxStream struct {
	sc *bufio.Scanner
}

func (e *env) openInboxStream(t *testing.T) *inboxStream {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	req, _ := http.NewRequestWithContext(ctx, "GET", e.srv.URL+"/api/inbox/events", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { res.Body.Close() })
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("stream: %d %s", res.StatusCode, res.Header.Get("Content-Type"))
	}
	sc := bufio.NewScanner(res.Body)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	return &inboxStream{sc: sc}
}

// next returns the next event's name and data.
func (s *inboxStream) next(t *testing.T) (string, string) {
	t.Helper()
	for s.sc.Scan() {
		name, ok := strings.CutPrefix(s.sc.Text(), "event: ")
		if !ok {
			continue
		}
		s.sc.Scan()
		return name, strings.TrimPrefix(s.sc.Text(), "data: ")
	}
	t.Fatalf("stream ended: %v", s.sc.Err())
	return "", ""
}

// until returns the first inbox pushed that passes ok, failing on any
// "failure" event.
func (s *inboxStream) until(t *testing.T, what string, ok func(inbox.Inbox) bool) inbox.Inbox {
	t.Helper()
	for {
		name, data := s.next(t)
		if name != "inbox" {
			t.Fatalf("%s: %s %s", what, name, data)
		}
		var in inbox.Inbox
		if err := json.Unmarshal([]byte(data), &in); err != nil {
			t.Fatal(err)
		}
		if ok(in) {
			return in
		}
	}
}

// The stream sends the inbox at once, then again at every change: a read of
// GitHub, failed or not, a snooze, a wake, a PR looked at.
func TestInboxEvents(t *testing.T) {
	e := newEnv(t)
	// No good read of GitHub yet: the failure, as a JSON string.
	s := e.openInboxStream(t)
	if name, data := s.next(t); name != "failure" || data != `"offline"` {
		t.Fatalf("first event: %s %s", name, data)
	}

	p := widgets()
	p.Timeline = []github.Event{{Kind: github.EventComment, By: github.Person{Login: "kai"}, At: time.Now().Add(-time.Minute)}}
	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{}}, nil)
	e.readInbox(t, "?fresh=1") // the first load, with no PRs
	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{p}}, nil)
	e.readInbox(t, "?fresh=1")
	in := s.until(t, "a read", func(in inbox.Inbox) bool { return len(in.Groups[1].PRs) == 1 && !in.Revalidating })
	if !requested(t, in).New {
		t.Fatalf("not new: %+v", in)
	}
	last := in.Version

	// A stream opened now starts from the stored inbox.
	if first := e.openInboxStream(t).until(t, "open", func(inbox.Inbox) bool { return true }); first.Version != last || requested(t, first).Number != 7 {
		t.Fatalf("first inbox %+v", first)
	}

	newer := func(ok func(inbox.Inbox) bool) func(inbox.Inbox) bool {
		return func(in inbox.Inbox) bool {
			if in.Version < last {
				t.Fatalf("version %d after %d", in.Version, last)
			}
			return ok(in)
		}
	}
	if code, body := e.do(t, "PUT", pr+"/snooze", `{"kind":"activity"}`); code != 200 {
		t.Fatalf("snooze: %d %s", code, body)
	}
	in = s.until(t, "a snooze", newer(func(in inbox.Inbox) bool { return len(in.Snoozed) == 1 }))
	last = in.Version
	if code, body := e.do(t, "DELETE", pr+"/snooze", ""); code != 200 {
		t.Fatalf("wake: %d %s", code, body)
	}
	in = s.until(t, "a wake", newer(func(in inbox.Inbox) bool { return len(in.Snoozed) == 0 }))
	last = in.Version
	if err := e.deps.Inbox.Look(paths.NewPR("acme", "widgets", 7)); err != nil {
		t.Fatal(err)
	}
	in = s.until(t, "a look", newer(func(in inbox.Inbox) bool { return !requested(t, in).New }))
	last = in.Version

	// A failed read of GitHub keeps the list, with the failure.
	e.inbox.set(github.Inbox{}, errGitHub)
	e.readInbox(t, "?fresh=1")
	s.until(t, "a failed read", newer(func(in inbox.Inbox) bool {
		return in.Failure == errGitHub.Error() && requested(t, in).Number == 7
	}))
}
