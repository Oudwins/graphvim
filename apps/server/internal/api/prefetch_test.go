package api_test

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs/prstest"
)

// calls counts the fixture PR's reads of GitHub, metadata and diff.
type calls struct{ meta, diff atomic.Int32 }

func (c *calls) took() [2]int32 { return [2]int32{c.meta.Load(), c.diff.Load()} }

// counting makes e's stores count the fixture PR's reads of GitHub in c;
// any other PR's metadata read waits for gate, then GitHub says it does not
// exist, and ended counts those.
func (e *env) counting(c *calls, gate chan struct{}, ended *atomic.Int32) {
	gh := e.fix.GitHub.Reader()
	meta, diff := gh.Metadata, gh.Diff
	e.stores.GitHub.Metadata = func(ctx context.Context, p paths.PR) (github.Metadata, error) {
		if p != prstest.PR {
			if gate != nil {
				<-gate
			}
			defer ended.Add(1)
			return meta(ctx, p)
		}
		c.meta.Add(1)
		return meta(ctx, p)
	}
	e.stores.GitHub.Diff = func(ctx context.Context, p paths.PR) (string, error) {
		if p == prstest.PR {
			c.diff.Add(1)
		}
		return diff(ctx, p)
	}
}

// widgetsAt is widgets() at head, updated at minute min.
func widgetsAt(head string, min int) github.InboxPR {
	p := widgets()
	p.HeadRefOid = head
	p.UpdatedAt = p.UpdatedAt.Add(time.Duration(min) * time.Minute)
	return p
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
	}
}

// The inbox's read of GitHub prepares its PRs; opening one the queue has
// not reached yet builds it at once, and the queue then reads no GitHub
// for it.
func TestOpeningAPRJumpsThePrefetchQueue(t *testing.T) {
	e := newEnv(t)
	var c calls
	var ended atomic.Int32
	gate := make(chan struct{})
	e.counting(&c, gate, &ended)
	var list []github.InboxPR
	for n := 1; n <= inbox.PrefetchParallel; n++ {
		p := widgetsAt("", 10+n)
		p.Number = n
		list = append(list, p)
	}
	list = append(list, widgetsAt(e.fix.Head, 0))
	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: list}, nil)
	e.readInbox(t, "?fresh=1")
	start := time.Now()
	if code, body := e.do(t, "GET", pr+"/doc", ""); code != 200 {
		t.Fatalf("doc: %d %s", code, body)
	}
	if took := time.Since(start); took > time.Second || c.took() != [2]int32{2, 1} {
		t.Fatalf("doc took %v and %v calls", took, c.took())
	}
	close(gate)
	eventually(t, "the queue", func() bool { return ended.Load() == inbox.PrefetchParallel })
	time.Sleep(100 * time.Millisecond)
	if c.took() != [2]int32{2, 1} {
		t.Fatalf("the queue read GitHub again: %v", c.took())
	}
}

// A PR prepared before a push opens from the store at once, with no read of
// GitHub; the next read of the inbox prepares the new head.
func TestAPrefetchedPROpensFromTheStoreAfterAPush(t *testing.T) {
	e := newEnv(t)
	var c calls
	e.counting(&c, nil, nil)
	head := func() string {
		snap, _ := e.stores.Snapshot(prstest.PR)
		return snap.Pr.HeadOid
	}
	old := e.fix.Head
	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{widgetsAt(old, 0)}}, nil)
	e.readInbox(t, "?fresh=1")
	eventually(t, "the prefetch", func() bool { return e.stores.Has(prstest.PR) && c.took() == [2]int32{2, 1} })

	pushed := e.fix.Repo.Commit(map[string]string{"b.go": "x\n"})
	e.fix.SetHead(pushed)
	start := time.Now()
	code, body := e.do(t, "GET", pr+"/doc", "")
	var snap doc.Snapshot
	if code != 200 || json.Unmarshal([]byte(body), &snap) != nil || snap.Pr.HeadOid != old {
		t.Fatalf("doc: %d %s", code, body)
	}
	if took := time.Since(start); took > time.Second || c.took() != [2]int32{2, 1} {
		t.Fatalf("doc took %v and %v calls", took, c.took())
	}

	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{widgetsAt(pushed, 1)}}, nil)
	e.readInbox(t, "?fresh=1")
	eventually(t, "the new head", func() bool { return head() == pushed })
	if c.took() != [2]int32{4, 2} {
		t.Fatalf("calls %v", c.took())
	}
}

// Preparing changes nothing the inbox shows: not the doc column, not new,
// not woke; a PR with written tabs is not rebuilt after a push, so its tabs
// do not go stale before its page is open.
func TestPrefetchLeavesTheInboxAlone(t *testing.T) {
	e := newEnv(t)
	var c calls
	e.counting(&c, nil, nil)
	p := widgetsAt(e.fix.Head, 0)
	p.Timeline = []github.Event{{Kind: github.EventComment, By: github.Person{Login: "kai"}, At: time.Now().Add(time.Hour)}}
	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{p}}, nil)
	before := requested(t, e.readInbox(t, "?fresh=1"))
	eventually(t, "the prefetch", func() bool { return e.stores.Has(prstest.PR) })
	after := requested(t, e.readInbox(t, ""))
	if after.Doc != inbox.DocNone || after.New != before.New || !after.New || after.Woke != nil {
		t.Fatalf("before %+v, after %+v", before, after)
	}

	if code, body := e.do(t, "PUT", pr+"/tabs/notes", tabFile+`"title":"Notes","blocks":[{"type":"prose","markdown":"hi"}]}`); code != 200 {
		t.Fatalf("put tab: %d %s", code, body)
	}
	pushed := e.fix.Repo.Commit(map[string]string{"b.go": "x\n"})
	e.fix.SetHead(pushed)
	p.HeadRefOid = pushed
	e.inbox.set(github.Inbox{Viewer: github.Person{Login: "rin"}, PRs: []github.InboxPR{p}}, nil)
	calls := c.took()
	if got := requested(t, e.readInbox(t, "?fresh=1")); got.Doc != inbox.DocWritten || !got.New {
		t.Fatalf("after a push %+v", got)
	}
	time.Sleep(100 * time.Millisecond)
	if got := requested(t, e.readInbox(t, "")); got.Doc != inbox.DocWritten || c.took() != calls {
		t.Fatalf("prepared a PR with tabs: %+v, calls %v then %v", got, calls, c.took())
	}
}
