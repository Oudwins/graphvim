package outbox

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

var (
	widgets = paths.PR{Owner: "acme", Repo: "widgets", Number: 7}
	gadgets = paths.PR{Owner: "acme", Repo: "gadgets", Number: 3}
)

// gh is a fake GitHub: it logs each write it is sent as "<pr> <body>" and
// answers with the next of the errors queued for that body, else nil.
type gh struct {
	mu      sync.Mutex
	sent    []string
	errs    map[string][]error
	block   chan struct{}
	refresh []paths.PR
}

func (g *gh) run(_ context.Context, pr paths.PR, w Write) (Made, error) {
	if g.block != nil {
		<-g.block
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.sent = append(g.sent, fmt.Sprintf("#%d %s", pr.Number, w.Body))
	if errs := g.errs[w.Body]; len(errs) > 0 {
		g.errs[w.Body] = errs[1:]
		return Made{}, errs[0]
	}
	return Made{Thread: "T_" + w.Body, Comment: "C_" + w.Body}, nil
}

func (g *gh) log() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return slices.Clone(g.sent)
}

func (g *gh) refreshed() []paths.PR {
	g.mu.Lock()
	defer g.mu.Unlock()
	return slices.Clone(g.refresh)
}

func open(t *testing.T, path string, g *gh) *Outbox {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	o, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	o.Run = g.run
	o.Backoff = func(int) time.Duration { return time.Millisecond }
	o.Refresh = func(_ context.Context, pr paths.PR) {
		g.mu.Lock()
		g.refresh = append(g.refresh, pr)
		g.mu.Unlock()
	}
	t.Cleanup(func() {
		cancel()
		o.Wait()
	})
	return o
}

func comment(body string) Write { return Write{Kind: KindComment, Body: body} }

// settle waits until no entry of pr is pending or being sent, and none is
// done (done entries leave after the refresh).
func settle(t *testing.T, o *Outbox, pr paths.PR) View {
	t.Helper()
	for range 500 {
		v := o.View(pr)
		if !slices.ContainsFunc(v.Entries, func(e Entry) bool { return e.State != StateFailed }) {
			return v
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("outbox did not settle: %+v", o.View(pr))
	return View{}
}

func add(t *testing.T, o *Outbox, id string, pr paths.PR, w Write) View {
	t.Helper()
	v, err := o.Add(id, pr, w)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// A PR's writes go to GitHub in the order they were added, each once; the
// PR is read again before the done ones leave, and they leave the file too.
func TestSendsInOrder(t *testing.T) {
	path := filepath.Join(t.TempDir(), "outbox.json")
	g := &gh{block: make(chan struct{})}
	o := open(t, path, g)
	var views []View
	o.Changed = func(pr paths.PR, v View) {
		if pr == widgets {
			views = append(views, v)
		}
	}
	for _, body := range []string{"one", "two", "three"} {
		v := add(t, o, "id-"+body, widgets, comment(body))
		if last := v.Entries[len(v.Entries)-1]; last.ID != "id-"+body || last.Body != body {
			t.Fatalf("add %s: %+v", body, v)
		}
	}
	saved, _ := os.ReadFile(path)
	if !strings.Contains(string(saved), `"id-three"`) {
		t.Fatalf("not on disk before it is sent: %s", saved)
	}
	close(g.block)
	settle(t, o, widgets)
	if got := g.log(); fmt.Sprint(got) != "[#7 one #7 two #7 three]" {
		t.Fatalf("sent %v", got)
	}
	if got := g.refreshed(); fmt.Sprint(got) != fmt.Sprint([]paths.PR{widgets}) {
		t.Fatalf("refreshed %v", got)
	}
	for i := 1; i < len(views); i++ {
		if views[i].Seq <= views[i-1].Seq {
			t.Fatalf("seq went from %d to %d", views[i-1].Seq, views[i].Seq)
		}
	}
	var done *Entry
	for _, v := range views {
		for _, e := range v.Entries {
			if e.ID == "id-one" && e.State == StateDone {
				done = &e
			}
		}
	}
	if done == nil || done.Result != "C_one" {
		t.Fatalf("no done entry with its comment shown: %+v", done)
	}
	saved, _ = os.ReadFile(path)
	if strings.Contains(string(saved), `"entries":[{`) {
		t.Fatalf("done entries kept on disk: %s", saved)
	}
}

// One PR's writes do not wait for another's.
func TestPRsSendApart(t *testing.T) {
	g := &gh{errs: map[string][]error{}}
	o := open(t, filepath.Join(t.TempDir(), "outbox.json"), g)
	stuck := make(chan struct{})
	o.Run = func(ctx context.Context, pr paths.PR, w Write) (Made, error) {
		if pr == widgets {
			<-stuck
		}
		return g.run(ctx, pr, w)
	}
	add(t, o, "a", widgets, comment("slow"))
	add(t, o, "b", gadgets, comment("fast"))
	settle(t, o, gadgets)
	close(stuck)
	settle(t, o, widgets)
	if got := g.log(); fmt.Sprint(got) != "[#3 fast #7 slow]" {
		t.Fatalf("sent %v", got)
	}
}

// The same id added twice is one write, also once it was sent and left.
func TestSameIDOnce(t *testing.T) {
	g := &gh{block: make(chan struct{})}
	o := open(t, filepath.Join(t.TempDir(), "outbox.json"), g)
	add(t, o, "same", widgets, comment("one"))
	if v := add(t, o, "same", widgets, comment("two")); len(v.Entries) != 1 || v.Entries[0].Body != "one" {
		t.Fatalf("second add %+v", v)
	}
	close(g.block)
	settle(t, o, widgets)
	if v := add(t, o, "same", widgets, comment("three")); len(v.Entries) != 0 {
		t.Fatalf("add after it was sent %+v", v)
	}
	settle(t, o, widgets)
	if got := g.log(); fmt.Sprint(got) != "[#7 one]" {
		t.Fatalf("sent %v", got)
	}
}

// GitHub out of reach is tried again; a refusal fails with GitHub's
// message, as does running out of tries, and the next writes still go.
func TestRetryAndFailure(t *testing.T) {
	offline := fmt.Errorf("%w: error connecting to api.github.com", github.ErrUnavailable)
	refused := fmt.Errorf("%w: %w: Pull request review thread line must be part of the diff", github.ErrUnavailable, github.ErrRefused)
	gone := fmt.Errorf("%w: Could not resolve to a node", github.ErrNotFound)
	g := &gh{errs: map[string][]error{
		"flaky":   {offline, offline},
		"refused": {refused},
		"gone":    {gone},
		"down":    slices.Repeat([]error{offline}, MaxAttempts),
		"gateway": {fmt.Errorf("%w: gh: HTTP 502", github.ErrUnavailable)},
		"reset":   {fmt.Errorf("%w: read tcp: connection reset by peer", github.ErrUnavailable)},
		"busy":    {fmt.Errorf("%w: gh: HTTP 502: try again later (rate limit)", github.ErrUnavailable)},
	}}
	o := open(t, filepath.Join(t.TempDir(), "outbox.json"), g)
	for _, body := range []string{"flaky", "refused", "gone", "down", "gateway", "reset", "busy", "after"} {
		add(t, o, body, widgets, comment(body))
	}
	v := settle(t, o, widgets)
	failed := map[string]string{}
	for _, e := range v.Entries {
		failed[e.ID] = e.Error
	}
	if len(failed) != 6 || !strings.Contains(failed["reset"], "may have been sent") || !strings.Contains(failed["busy"], "may have been sent") || !strings.Contains(failed["refused"], "must be part of the diff") || !strings.Contains(failed["gone"], "Could not resolve") || !strings.Contains(failed["down"], "error connecting") || !strings.Contains(failed["gateway"], "may have been sent") {
		t.Fatalf("failed %v", failed)
	}
	sent := g.log()
	count := func(body string) int {
		return len(slices.DeleteFunc(slices.Clone(sent), func(s string) bool { return s != "#7 "+body }))
	}
	if count("flaky") != 3 || count("refused") != 1 || count("gone") != 1 || count("down") != MaxAttempts || count("gateway") != 1 || count("reset") != 1 || count("busy") != 1 || count("after") != 1 {
		t.Fatalf("sent %v", sent)
	}

	// A failed write is sent again on Retry, or dismissed.
	if _, err := o.Retry(widgets, "after"); !errors.Is(err, ErrNoEntry) {
		t.Fatalf("retry of a write gone: %v", err)
	}
	if _, err := o.Dismiss(gadgets, "refused"); !errors.Is(err, ErrNoEntry) {
		t.Fatalf("dismiss on another PR: %v", err)
	}
	if _, err := o.Retry(widgets, "refused"); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"gone", "gateway", "reset", "busy"} {
		if _, err := o.Dismiss(widgets, id); err != nil {
			t.Fatal(err)
		}
	}
	v = settle(t, o, widgets)
	ids := []string{}
	for _, e := range v.Entries {
		ids = append(ids, e.ID)
	}
	if fmt.Sprint(ids) != "[down]" {
		t.Fatalf("left %v (%+v)", ids, v)
	}
}

// A review queued after a comment of it that failed is not submitted
// without it; the writes of the PR after it still go.
func TestReviewHeldAfterFailedComment(t *testing.T) {
	refused := fmt.Errorf("%w: %w: Pull request review thread line must be part of the diff", github.ErrUnavailable, github.ErrRefused)
	g := &gh{errs: map[string][]error{"thread": {refused}}}
	o := open(t, filepath.Join(t.TempDir(), "outbox.json"), g)
	add(t, o, "t", widgets, Write{Kind: KindThread, Body: "thread"})
	add(t, o, "r", widgets, Write{Kind: KindReview, Body: "review"})
	add(t, o, "c", widgets, comment("after"))
	v := settle(t, o, widgets)
	failed := map[string]string{}
	for _, e := range v.Entries {
		failed[e.ID] = e.Error
	}
	if len(failed) != 2 || failed["r"] != HeldReview {
		t.Fatalf("failed %v", failed)
	}
	if sent := fmt.Sprint(g.log()); sent != "[#7 thread #7 after]" {
		t.Fatalf("sent %v", sent)
	}
}

// A thread's replies go to GitHub in the thread it made, before what was
// queued after it; one GitHub refuses takes its replies with it, whether it
// is sent again or dismissed.
func TestThreadRepliesFollowIt(t *testing.T) {
	refused := fmt.Errorf("%w: %w: no such line", github.ErrUnavailable, github.ErrRefused)
	g := &gh{errs: map[string][]error{"a": {refused}, "b": {refused}}}
	o := open(t, filepath.Join(t.TempDir(), "outbox.json"), g)
	var replies []Entry
	o.Changed = func(_ paths.PR, v View) {
		for _, e := range v.Entries {
			if e.Kind == KindReply && e.State == StateDone {
				replies = append(replies, e)
			}
		}
	}
	add(t, o, "a", widgets, Write{Kind: KindThread, CommitOid: "c", Body: "a", Replies: []string{"a1", "a2"}})
	add(t, o, "b", widgets, Write{Kind: KindThread, CommitOid: "c", Body: "b", Replies: []string{"b1"}})
	if v := settle(t, o, widgets); len(v.Entries) != 2 || len(replies) != 0 {
		t.Fatalf("left %+v, replies %+v", v, replies)
	}
	if _, err := o.Dismiss(widgets, "b"); err != nil {
		t.Fatal(err)
	}
	if _, err := o.Retry(widgets, "a"); err != nil {
		t.Fatal(err)
	}
	add(t, o, "r", widgets, Write{Kind: KindReview, Body: "review"})
	if v := settle(t, o, widgets); len(v.Entries) != 0 {
		t.Fatalf("left %+v", v)
	}
	if got := fmt.Sprint(g.log()); got != "[#7 a #7 b #7 a #7 a1 #7 a2 #7 review]" {
		t.Fatalf("sent %v", got)
	}
	if first := replies[0]; first.ID != "a-1" || first.Thread != "T_a" || first.CommitOid != "c" {
		t.Fatalf("reply %+v", first)
	}
}

// Writes added before a stop are sent after the start; the one being sent
// at the stop is not sent again but fails, saying it may have been sent.
func TestResumeAfterRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "outbox.json")
	g := &gh{}
	ctx, stop := context.WithCancel(context.Background())
	first, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	sending := make(chan struct{})
	first.Run = func(ctx context.Context, pr paths.PR, w Write) (Made, error) {
		close(sending)
		<-ctx.Done()
		return Made{}, ctx.Err()
	}
	for _, body := range []string{"cut", "later", "last"} {
		add(t, first, body, widgets, comment(body))
	}
	<-sending
	stop()
	first.Wait()

	second := open(t, path, g)
	v := second.View(widgets)
	if len(v.Entries) != 3 || v.Entries[0].State != StateFailed || v.Entries[0].Error != MaybeSent || v.Entries[1].State != StatePending {
		t.Fatalf("after the start %+v", v)
	}
	second.Start()
	v = settle(t, second, widgets)
	if got := g.log(); fmt.Sprint(got) != "[#7 later #7 last]" {
		t.Fatalf("sent %v", got)
	}
	if len(v.Entries) != 1 || v.Entries[0].ID != "cut" {
		t.Fatalf("left %+v", v)
	}
	var saved file
	data, _ := os.ReadFile(path)
	if err := json.Unmarshal(data, &saved); err != nil || saved.Seq != v.Seq {
		t.Fatalf("seq on disk %d, want %d (%v)", saved.Seq, v.Seq, err)
	}
}

// A bad id or a write of no kind is refused before it is kept.
func TestBadWrite(t *testing.T) {
	o := open(t, filepath.Join(t.TempDir(), "outbox.json"), &gh{})
	for _, c := range []struct {
		id string
		w  Write
	}{{"", comment("x")}, {"a/b", comment("x")}, {strings.Repeat("a", 101), comment("x")}, {"ok", Write{Kind: "rebase"}}} {
		if _, err := o.Add(c.id, widgets, c.w); !errors.Is(err, ErrBadWrite) {
			t.Errorf("add %q %q: %v", c.id, c.w.Kind, err)
		}
	}
	if v := o.View(widgets); len(v.Entries) != 0 {
		t.Fatalf("kept %+v", v)
	}
}

// Close and reopen show on no PR page, so the PR is not read again for them.
func TestCloseNeedsNoRefresh(t *testing.T) {
	g := &gh{}
	o := open(t, filepath.Join(t.TempDir(), "outbox.json"), g)
	add(t, o, "c", widgets, Write{Kind: KindClose, Node: "PR_7"})
	settle(t, o, widgets)
	if got := g.refreshed(); len(got) != 0 {
		t.Fatalf("refreshed %v", got)
	}
}
