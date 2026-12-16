package inbox

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/outbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// fakeDocs answers Written from a map of PR to "written" or "stale".
type fakeDocs map[paths.PR]string

func (d fakeDocs) Written(pr paths.PR) (bool, bool, error) {
	return d[pr] != "", d[pr] == DocStale, nil
}

// Prefetch prepares nothing (see prefetch_test.go).
func (fakeDocs) Prefetch(context.Context, paths.PR, string, string) error { return nil }

func (fakeDocs) Observe(paths.PR, github.InboxPR, func() bool) error { return nil }

// fake is a Service over a fake GitHub that answers gh (or err), counting
// its reads, on a clock the test moves. With gate set, a read waits for it
// to close and then takes a second.
type fake struct {
	*Service
	gh    github.Inbox
	err   error
	reads atomic.Int32
	gate  chan struct{}
	clock sync.Mutex
	now   time.Time
	docs  fakeDocs
}

// newFake keeps the store in file and the last read of GitHub beside it.
func newFake(t *testing.T, file string, prs ...github.InboxPR) *fake {
	t.Helper()
	f := &fake{gh: github.Inbox{Viewer: rin, PRs: prs}, now: t0, docs: fakeDocs{}}
	f.Service = New(t.Context(), file, savedFile(file), configFile(file), func(ctx context.Context) (github.Inbox, error) {
		f.reads.Add(1)
		if f.gate != nil {
			<-f.gate
			f.tick(time.Second)
		}
		if err := ctx.Err(); err != nil {
			return github.Inbox{}, err
		}
		return f.gh, f.err
	}, f.docs)
	f.Service.Now = func() time.Time {
		f.clock.Lock()
		defer f.clock.Unlock()
		return f.now
	}
	return f
}

func savedFile(file string) string { return filepath.Join(filepath.Dir(file), "inbox-read.json") }

// configFile is the config file beside file, which no test writes but
// TestConfigSections.
func configFile(file string) string { return filepath.Join(filepath.Dir(file), "config.json") }

// read reads the inbox and waits for a read it started in the background.
func (f *fake) read(t *testing.T, fresh bool) Inbox {
	t.Helper()
	out, err := f.Read(context.Background(), fresh)
	if err != nil {
		t.Fatal(err)
	}
	f.background.Wait()
	return out
}

func (f *fake) tick(d time.Duration) {
	f.clock.Lock()
	defer f.clock.Unlock()
	f.now = f.now.Add(d)
}

func (f *fake) snooze(pr paths.PR, in SnoozeInput) error {
	_, err := f.Snooze(context.Background(), pr, in)
	return err
}

func (f *fake) wake(pr paths.PR) error {
	_, err := f.Wake(context.Background(), pr)
	return err
}

// lines lists each group's PRs and the snoozed ones as "group: number[flags]"
// with flags n (new), z (snoozed), w (woke).
func lines(in Inbox) string {
	var out []string
	add := func(name string, prs []PR) {
		s := name + ":"
		for _, p := range prs {
			s += fmt.Sprintf(" %d", p.Number)
			if p.New {
				s += "n"
			}
			if p.Snooze != nil {
				s += "z"
			}
			if p.Woke != nil {
				s += "w"
			}
		}
		out = append(out, s)
	}
	for _, g := range in.Groups {
		add(g.ID, g.PRs)
	}
	add("snoozed", in.Snoozed)
	return strings.Join(out, "; ")
}

func want(t *testing.T, in Inbox, w string) {
	t.Helper()
	if got := lines(in); got != w {
		t.Fatalf("inbox\n got: %s\nwant: %s", got, w)
	}
}

func key(n int) paths.PR { return paths.NewPR("acme", "api", n) }

// mine is the viewer's PR n with nobody asked (attention); theirs is kai's
// PR n asking the viewer (requested). Both were updated at minute n.
func mine(n int) github.InboxPR {
	p := pr(n, rin)
	p.UpdatedAt = at(n)
	return p
}

func theirs(n int) github.InboxPR {
	p := pr(n, kai)
	p.UpdatedAt = at(n)
	p.Requests = []github.ReviewRequest{{Login: me}}
	return p
}

func comment(p *github.InboxPR, by github.Person, min int) {
	p.Timeline = append(p.Timeline, github.Event{Kind: github.EventComment, By: by, At: at(min)})
}

func TestFirstLoadIsLookedAtAndLaterPRsAreNew(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	a, b := mine(1), theirs(2)
	comment(&b, kai, -5)
	f := newFake(t, file, a, b)
	in := f.read(t, false)
	want(t, in, "attention: 1; requested: 2; author:; approved:; snoozed:")
	if in.Viewer != rin || in.FetchedAt != "2026-03-02T09:00:00Z" || in.Truncated || in.Failure != "" {
		t.Fatalf("inbox %+v", in)
	}
	// A PR that turns up later and was never looked at is new, even with no
	// activity; activity after a look makes a PR new again.
	c := theirs(3)
	comment(&b, mira, 30)
	f.gh.PRs = []github.InboxPR{a, b, c}
	f.tick(time.Hour)
	want(t, f.read(t, true), "attention: 1; requested: 3n 2n; author:; approved:; snoozed:")
	if err := f.Look(key(2)); err != nil {
		t.Fatal(err)
	}
	want(t, f.read(t, false), "attention: 1; requested: 3n 2; author:; approved:; snoozed:")
	// The viewer's own activity is not new.
	comment(&b, rin, 90)
	f.tick(time.Hour)
	want(t, f.read(t, true), "attention: 1; requested: 3n 2; author:; approved:; snoozed:")
}

func TestDocState(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), mine(1), mine(2), mine(3))
	f.docs[key(2)] = DocWritten
	f.docs[key(3)] = DocStale
	got := map[int]string{}
	for _, p := range f.read(t, false).Groups[0].PRs {
		got[p.Number] = p.Doc
	}
	if got[1] != DocNone || got[2] != DocWritten || got[3] != DocStale {
		t.Fatalf("doc states %v", got)
	}
	// Doc state is read at every read, not kept with GitHub's.
	f.docs[key(1)] = DocWritten
	if p := f.read(t, false).Groups[0].PRs[2]; p.Number != 1 || p.Doc != DocWritten {
		t.Fatalf("after writing a tab: %+v", p)
	}
}

func TestSnoozeUntilATime(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	f := newFake(t, file, mine(1), theirs(2))
	f.read(t, false)
	if err := f.snooze(key(2), SnoozeInput{Kind: SnoozeTime, Until: "2026-03-02T10:00:00Z"}); err != nil {
		t.Fatal(err)
	}
	in := f.read(t, false)
	want(t, in, "attention: 1; requested:; author:; approved:; snoozed: 2z")
	if s := in.Snoozed[0]; s.Group != "requested" || *s.Snooze != (Snooze{Kind: SnoozeTime, Until: "2026-03-02T10:00:00Z", At: "2026-03-02T09:00:00Z"}) || s.Woke != nil {
		t.Fatalf("snoozed %+v %+v", s, s.Snooze)
	}
	// Once its time is up the PR is back and woke, also with GitHub out of
	// reach: the snooze ends when the inbox is read.
	f.err = errors.New("offline")
	f.tick(59 * time.Minute)
	want(t, f.read(t, false), "attention: 1; requested:; author:; approved:; snoozed: 2z")
	f.tick(time.Minute)
	in = f.read(t, false)
	want(t, in, "attention: 1; requested: 2w; author:; approved:; snoozed:")
	if w := in.Groups[1].PRs[0].Woke; in.Failure != "offline" || *w != (Woke{Reason: SnoozeTime, At: "2026-03-02T10:00:00Z"}) {
		t.Fatalf("failure %q, woke %+v", in.Failure, w)
	}
	// It stays woke until looked at.
	f.err = nil
	want(t, f.read(t, true), "attention: 1; requested: 2w; author:; approved:; snoozed:")
	if err := f.Look(key(2)); err != nil {
		t.Fatal(err)
	}
	want(t, f.read(t, false), "attention: 1; requested: 2; author:; approved:; snoozed:")
}

func TestSnoozeUntilActivity(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	b := theirs(2)
	comment(&b, kai, -5)
	f := newFake(t, file, mine(1), b)
	f.read(t, false)
	if err := f.snooze(key(2), SnoozeInput{Kind: SnoozeActivity}); err != nil {
		t.Fatal(err)
	}
	in := f.read(t, false)
	want(t, in, "attention: 1; requested:; author:; approved:; snoozed: 2z")
	if s := in.Snoozed[0].Snooze; *s != (Snooze{Kind: SnoozeActivity, At: "2026-03-02T09:00:00Z"}) {
		t.Fatalf("snooze %+v", s)
	}
	// The viewer's own comment is no activity; GitHub read again with the same
	// activity by others wakes nothing either.
	comment(&b, rin, 50)
	f.gh.PRs[1] = b
	f.tick(time.Hour)
	want(t, f.read(t, true), "attention: 1; requested:; author:; approved:; snoozed: 2z")
	comment(&b, mira, 70)
	f.gh.PRs[1] = b
	f.tick(time.Hour)
	in = f.read(t, true)
	want(t, in, "attention: 1; requested: 2nw; author:; approved:; snoozed:")
	w := in.Groups[1].PRs[0].Woke
	if w.Reason != SnoozeActivity || w.At != "2026-03-02T10:10:00Z" || *w.Activity != (Activity{Kind: ActivityCommented, By: mira, At: w.At}) {
		t.Fatalf("woke %+v", w)
	}
	// Snoozing again clears the woke mark.
	if err := f.snooze(key(2), SnoozeInput{Kind: SnoozeActivity}); err != nil {
		t.Fatal(err)
	}
	want(t, f.read(t, false), "attention: 1; requested:; author:; approved:; snoozed: 2nz")
}

func TestSnoozeWithNoActivityYetWakesOnTheFirst(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), theirs(2))
	f.read(t, false)
	if err := f.snooze(key(2), SnoozeInput{Kind: SnoozeActivity}); err != nil {
		t.Fatal(err)
	}
	comment(&f.gh.PRs[0], kai, 5)
	f.tick(time.Hour)
	want(t, f.read(t, true), "attention:; requested: 2nw; author:; approved:; snoozed:")
}

func TestWakeByHand(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), mine(1), theirs(2))
	f.read(t, false)
	for _, in := range []SnoozeInput{{Kind: SnoozeActivity}, {Kind: SnoozeTime, Until: "2026-03-03T09:00:00Z"}} {
		if err := f.snooze(key(2), in); err != nil {
			t.Fatal(err)
		}
		want(t, f.read(t, false), "attention: 1; requested:; author:; approved:; snoozed: 2z")
		if err := f.wake(key(2)); err != nil {
			t.Fatal(err)
		}
		want(t, f.read(t, false), "attention: 1; requested: 2; author:; approved:; snoozed:")
	}
	// Waking a PR that is not snoozed changes nothing.
	if err := f.wake(key(9)); err != nil {
		t.Fatal(err)
	}
}

// A snooze or wake answers with the inbox from the last read of GitHub,
// however old, without reading GitHub again.
func TestWritesAnswerWithoutReadingGitHub(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), mine(1), theirs(2))
	f.read(t, false)
	f.tick(2 * Reuse)
	in, err := f.Snooze(context.Background(), key(2), SnoozeInput{Kind: SnoozeActivity})
	if err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested:; author:; approved:; snoozed: 2z")
	if in, err = f.Wake(context.Background(), key(2)); err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested: 2; author:; approved:; snoozed:")
	if n := f.reads.Load(); n != 1 || in.FetchedAt != "2026-03-02T09:00:00Z" {
		t.Fatalf("%d reads of GitHub, fetched at %s", n, in.FetchedAt)
	}
}

func TestSnoozeRefusals(t *testing.T) {
	other := theirs(3)
	other.Requests = nil // in no group
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), theirs(2), other)
	if err := f.snooze(key(2), SnoozeInput{Kind: SnoozeActivity}); !errors.Is(err, ErrNotInInbox) {
		t.Fatalf("before any read: %v", err)
	}
	f.read(t, false)
	for _, c := range []struct {
		pr   paths.PR
		in   SnoozeInput
		want error
	}{
		{key(3), SnoozeInput{Kind: SnoozeActivity}, ErrNotInInbox},
		{key(4), SnoozeInput{Kind: SnoozeActivity}, ErrNotInInbox},
		{key(2), SnoozeInput{}, ErrBadSnooze},
		{key(2), SnoozeInput{Kind: "later"}, ErrBadSnooze},
		{key(2), SnoozeInput{Kind: SnoozeTime}, ErrBadSnooze},
		{key(2), SnoozeInput{Kind: SnoozeTime, Until: "tomorrow"}, ErrBadSnooze},
		{key(2), SnoozeInput{Kind: SnoozeTime, Until: "2026-03-02T09:00:00Z"}, ErrBadSnooze},
		{key(2), SnoozeInput{Kind: SnoozeActivity, Until: "2026-03-03T09:00:00Z"}, ErrBadSnooze},
	} {
		if err := f.snooze(c.pr, c.in); !errors.Is(err, c.want) {
			t.Errorf("%v %+v: %v, want %v", c.pr, c.in, err, c.want)
		}
	}
}

func TestRestartKeepsTheStore(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	b, c := theirs(2), theirs(3)
	comment(&c, kai, -5)
	f := newFake(t, file, mine(1), b, c)
	f.read(t, false)
	if err := f.snooze(key(2), SnoozeInput{Kind: SnoozeTime, Until: "2026-03-02T10:00:00Z"}); err != nil {
		t.Fatal(err)
	}
	if err := f.snooze(key(3), SnoozeInput{Kind: SnoozeActivity}); err != nil {
		t.Fatal(err)
	}
	// A new daemon on the same file: the first load was before, so a new PR
	// is new, and the snoozes hold.
	g := newFake(t, file, mine(1), b, c, theirs(4))
	g.now = f.now
	want(t, g.read(t, true), "attention: 1; requested: 4n; author:; approved:; snoozed: 2z 3z")
	g.tick(time.Hour)
	comment(&g.gh.PRs[2], mira, 61)
	want(t, g.read(t, true), "attention: 1; requested: 3nw 2w 4n; author:; approved:; snoozed:")
	if err := g.Look(key(3)); err != nil {
		t.Fatal(err)
	}
	h := newFake(t, file, mine(1), b, c, theirs(4))
	h.now = g.now
	want(t, h.read(t, true), "attention: 1; requested: 2w 4n 3; author:; approved:; snoozed:")
}

func TestRecordsOfClosedPRsAreDropped(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	f := newFake(t, file, mine(1), theirs(2))
	f.read(t, false)
	stored := func() string {
		raw, _ := os.ReadFile(file)
		return string(raw)
	}
	// A truncated read cannot tell a closed PR from one it did not read.
	f.gh.PRs, f.gh.Truncated = []github.InboxPR{mine(1)}, true
	f.tick(time.Hour)
	if in := f.read(t, true); !in.Truncated || !strings.Contains(stored(), `"number":2`) {
		t.Fatalf("truncated read: %v, store %s", in.Truncated, stored())
	}
	// A complete read drops the PR it does not have.
	f.gh.Truncated = false
	f.tick(time.Hour)
	f.read(t, true)
	if s := stored(); strings.Contains(s, `"number":2`) || !strings.Contains(s, `"number":1`) {
		t.Fatalf("store %s", s)
	}
	// A PR looked at after GitHub was read is kept until the next read.
	f.tick(10 * time.Second)
	if err := f.Look(key(5)); err != nil {
		t.Fatal(err)
	}
	f.read(t, false)
	if s := stored(); !strings.Contains(s, `"number":5`) {
		t.Fatalf("store %s", s)
	}
	f.tick(time.Hour)
	f.read(t, true)
	if s := stored(); strings.Contains(s, `"number":5`) {
		t.Fatalf("store %s", s)
	}
}

func TestReuseAndFresh(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), mine(1))
	f.read(t, false)
	f.tick(Reuse - time.Second)
	f.read(t, false)
	if n := f.reads.Load(); n != 1 {
		t.Fatalf("%d reads of GitHub within %v, want 1", n, Reuse)
	}
	f.read(t, true)
	// A read older than Reuse answers at once and is read again in the
	// background, which the next read serves.
	f.tick(Reuse)
	in := f.read(t, false)
	if n := f.reads.Load(); n != 3 || in.FetchedAt != "2026-03-02T09:00:59Z" || !in.Revalidating {
		t.Fatalf("%d reads, fetched at %s, revalidating %v", n, in.FetchedAt, in.Revalidating)
	}
	if in := f.read(t, false); in.FetchedAt != "2026-03-02T09:01:59Z" || in.Revalidating {
		t.Fatalf("fetched at %s, revalidating %v", in.FetchedAt, in.Revalidating)
	}
}

// reading is how many reads of GitHub were asked for and have not ended.
func (f *fake) reading() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.Service.reading
}

// A stale read answers at once while one read runs in the background, and
// a fresh read asked meanwhile is served by that read, not by a second.
func TestStaleAnswersAtOnceAndAFreshReadJoinsTheRevalidation(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), mine(1))
	f.read(t, false)
	f.tick(Reuse)
	f.gate = make(chan struct{})
	for range 2 {
		in, err := f.Read(context.Background(), false)
		if err != nil || in.FetchedAt != "2026-03-02T09:00:00Z" || !in.Revalidating {
			t.Fatalf("stale answer %+v, %v", in, err)
		}
	}
	fresh := make(chan Inbox)
	go func() {
		in, err := f.Read(context.Background(), true)
		if err != nil {
			t.Error(err)
		}
		fresh <- in
	}()
	for f.reading() != 2 {
		time.Sleep(time.Millisecond)
	}
	close(f.gate)
	in := <-fresh
	f.background.Wait()
	if n := f.reads.Load(); n != 2 || in.FetchedAt != "2026-03-02T09:01:01Z" || in.Revalidating {
		t.Fatalf("%d reads, fresh answer fetched at %s, revalidating %v", n, in.FetchedAt, in.Revalidating)
	}
}

// A background read that fails keeps serving the last good read, with the
// failure.
func TestFailedRevalidationServesTheLastGood(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), mine(1))
	f.read(t, false)
	f.tick(Reuse)
	f.err = errors.New("offline")
	f.read(t, false)
	in := f.read(t, false)
	want(t, in, "attention: 1; requested:; author:; approved:; snoozed:")
	if in.Failure != "offline" || in.FetchedAt != "2026-03-02T09:00:00Z" || in.Revalidating {
		t.Fatalf("%+v", in)
	}
}

// The last good read is kept on disk: a new daemon answers from it at once,
// reads GitHub again in the background, and snoozes and wakes from it
// without reading GitHub.
func TestRestartAnswersFromTheSavedRead(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	f := newFake(t, file, mine(1), theirs(2))
	f.read(t, false)

	g := newFake(t, file, mine(1), theirs(2))
	g.now = f.now.Add(time.Hour)
	in, err := g.Snooze(context.Background(), key(2), SnoozeInput{Kind: SnoozeActivity})
	if err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested:; author:; approved:; snoozed: 2z")
	if in, err = g.Wake(context.Background(), key(2)); err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested: 2; author:; approved:; snoozed:")
	if n := g.reads.Load(); n != 0 || in.FetchedAt != "2026-03-02T09:00:00Z" {
		t.Fatalf("%d reads of GitHub, fetched at %s", n, in.FetchedAt)
	}

	h := newFake(t, file, mine(1), theirs(2), theirs(3))
	h.now = f.now.Add(time.Hour)
	in = h.read(t, false)
	want(t, in, "attention: 1; requested: 2; author:; approved:; snoozed:")
	if !in.Revalidating || in.FetchedAt != "2026-03-02T09:00:00Z" || h.reads.Load() != 1 {
		t.Fatalf("revalidating %v, fetched at %s, %d reads", in.Revalidating, in.FetchedAt, h.reads.Load())
	}
	want(t, h.read(t, false), "attention: 1; requested: 3n 2; author:; approved:; snoozed:")
}

// A saved read that cannot be parsed is no read: the first request waits
// for GitHub, as on a first run, and does not fail.
func TestUnreadableSavedReadIsNoRead(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	if err := os.WriteFile(savedFile(file), []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	f := newFake(t, file, mine(1))
	in := f.read(t, false)
	want(t, in, "attention: 1; requested:; author:; approved:; snoozed:")
	if in.Revalidating || in.Failure != "" || f.reads.Load() != 1 {
		t.Fatalf("%+v, %d reads", in, f.reads.Load())
	}
}

func TestFailedReadServesTheLastGood(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), mine(1))
	f.err = fmt.Errorf("%w: error connecting to api.github.com", github.ErrUnavailable)
	if _, err := f.Read(context.Background(), false); !errors.Is(err, github.ErrUnavailable) {
		t.Fatalf("no good read yet: %v", err)
	}
	f.err = nil
	f.read(t, false)
	f.err = errors.New("gh: To get started with GitHub CLI, please run: gh auth login")
	f.tick(time.Hour)
	in := f.read(t, true)
	want(t, in, "attention: 1; requested:; author:; approved:; snoozed:")
	if in.Failure != f.err.Error() || in.FetchedAt != "2026-03-02T09:00:00Z" {
		t.Fatalf("failure %q, fetched at %s", in.Failure, in.FetchedAt)
	}
	// The failure is served until a read succeeds.
	if in := f.read(t, false); in.Failure == "" {
		t.Fatal("failure dropped")
	}
	f.err = nil
	if in := f.read(t, true); in.Failure != "" || in.FetchedAt != "2026-03-02T10:00:00Z" {
		t.Fatalf("after a good read: %+v", in)
	}
}

func TestCancelledReadIsNoFailure(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), mine(1))
	f.read(t, false)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	f.tick(time.Hour)
	if _, err := f.Read(ctx, true); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled read: %v", err)
	}
	if in := f.read(t, false); in.Failure != "" {
		t.Fatalf("a cancelled read reported: %q", in.Failure)
	}
}

func TestTruncatedIsServed(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), mine(1))
	f.gh.Truncated = true
	if !f.read(t, false).Truncated {
		t.Fatal("truncated lost")
	}
}

func TestOrder(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), theirs(1), theirs(2), theirs(3), theirs(4))
	f.read(t, false)
	for _, s := range []struct {
		n  int
		in SnoozeInput
	}{{1, SnoozeInput{Kind: SnoozeTime, Until: "2026-03-02T09:30:00Z"}}, {2, SnoozeInput{Kind: SnoozeActivity}}, {4, SnoozeInput{Kind: SnoozeTime, Until: "2026-03-02T09:10:00Z"}}} {
		if err := f.snooze(key(s.n), s.in); err != nil {
			t.Fatal(err)
		}
	}
	// Snoozed by wake time, those until activity last.
	want(t, f.read(t, false), "attention:; requested: 3; author:; approved:; snoozed: 4z 1z 2z")
	// Woke first, then the most recently updated.
	f.tick(time.Hour)
	want(t, f.read(t, false), "attention:; requested: 4w 1w 3; author:; approved:; snoozed: 2z")
}

// closer is a fake Queue: it logs each write queued as "<kind> <node>
// <entry id>" and answers err.
type closer struct {
	calls []string
	err   error
}

func (c *closer) queue(id string, _ paths.PR, w outbox.Write) error {
	c.calls = append(c.calls, w.Kind+" "+w.Node+" "+id)
	return c.err
}

func closable(p github.InboxPR) github.InboxPR {
	p.ID = fmt.Sprintf("PR_%d", p.Number)
	p.ViewerCanClose = true
	return p
}

// Close queues a write to GitHub only for a PR in a group of the last read
// that the viewer may close; the PR leaves the inbox, on disk too, with its
// record. Reopen takes only a PR Close closed, and puts both back.
func TestCloseAndReopen(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	locked := theirs(3)
	locked.ID = "PR_3"
	nowhere := closable(theirs(4))
	nowhere.Requests = nil // in no group
	f := newFake(t, file, closable(mine(1)), closable(theirs(2)), locked, nowhere)
	c := &closer{}
	f.Queue = c.queue
	ctx := context.Background()
	if _, err := f.Close(ctx, key(2), "c"); !errors.Is(err, ErrNotInInbox) {
		t.Fatalf("before any read: %v", err)
	}
	f.read(t, false)
	for _, refusal := range []struct {
		pr   paths.PR
		want error
	}{{key(3), ErrNotAllowed}, {key(4), ErrNotInInbox}, {key(9), ErrNotInInbox}} {
		if _, err := f.Close(ctx, refusal.pr, "c"); !errors.Is(err, refusal.want) {
			t.Errorf("close %v: %v, want %v", refusal.pr, err, refusal.want)
		}
	}
	if _, err := f.Reopen(ctx, key(2), "r"); !errors.Is(err, ErrNotClosedHere) {
		t.Fatalf("reopen before a close: %v", err)
	}
	if len(c.calls) != 0 {
		t.Fatalf("refusals wrote to GitHub: %v", c.calls)
	}

	// A write the outbox does not keep changes nothing.
	c.err = errors.New("outbox: disk full")
	if _, err := f.Close(ctx, key(2), "c"); err == nil {
		t.Fatal("refused close succeeded")
	}
	c.err = nil
	if err := f.snooze(key(2), SnoozeInput{Kind: SnoozeActivity}); err != nil {
		t.Fatal(err)
	}
	in, err := f.Close(ctx, key(2), "c")
	if err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested: 3; author:; approved:; snoozed:")
	saved, _ := os.ReadFile(savedFile(file))
	if strings.Contains(string(saved), `"PR_2"`) {
		t.Fatal("the closed PR is still in the read kept on disk")
	}
	store, _ := os.ReadFile(file)
	if strings.Contains(string(store), `"number":2`) {
		t.Fatalf("the closed PR's record is still stored: %s", store)
	}
	if _, err := f.Close(ctx, key(2), "c"); !errors.Is(err, ErrNotInInbox) {
		t.Fatalf("close twice: %v", err)
	}

	in, err = f.Reopen(ctx, key(2), "r")
	if err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested: 3; author:; approved:; snoozed: 2z")
	if _, err := f.Reopen(ctx, key(2), "r"); !errors.Is(err, ErrNotClosedHere) {
		t.Fatalf("reopen twice: %v", err)
	}
	if fmt.Sprint(c.calls) != "[close PR_2 c close PR_2 c reopen PR_2 r]" {
		t.Fatalf("GitHub calls %v", c.calls)
	}
	if n := f.reads.Load(); n != 1 {
		t.Fatalf("%d reads of GitHub", n)
	}
}

func TestRefusedCloseAndReopen(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	f := newFake(t, file, closable(mine(1)), closable(theirs(2)))
	f.Queue = (&closer{}).queue
	ctx := context.Background()
	f.read(t, false)
	if err := f.snooze(key(2), SnoozeInput{Kind: SnoozeActivity}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Close(ctx, key(2), "c"); err != nil {
		t.Fatal(err)
	}

	// GitHub refused the close: the PR is back, with its snooze, and the
	// inbox says why; the same refusal again changes nothing.
	f.Refused(key(2), "c", outbox.KindClose, "no")
	f.Refused(key(2), "c", outbox.KindClose, "no")
	in, err := f.Stored()
	if err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested:; author:; approved:; snoozed: 2z")
	if fmt.Sprint(in.Refused) != fmt.Sprint([]Refusal{{ID: "c", PR: key(2), Kind: outbox.KindClose, Error: "no"}}) {
		t.Fatalf("refused %v", in.Refused)
	}

	// Closed again, then the reopen refused: the PR leaves again and can be
	// reopened once more.
	if _, err := f.Close(ctx, key(2), "c2"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Reopen(ctx, key(2), "r"); err != nil {
		t.Fatal(err)
	}
	f.Refused(key(2), "r", outbox.KindReopen, "still no")
	in, err = f.Stored()
	if err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested:; author:; approved:; snoozed:")
	if len(in.Refused) != 2 || in.Refused[1].ID != "r" {
		t.Fatalf("refused %v", in.Refused)
	}
	in, err = f.Reopen(ctx, key(2), "r2")
	if err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested:; author:; approved:; snoozed: 2z")
}

// A close undone before GitHub answered, then both refused: the PR never
// closed, so it stays.
func TestRefusedCloseAndItsReopen(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	f := newFake(t, file, closable(mine(1)), closable(theirs(2)))
	f.Queue = (&closer{}).queue
	ctx := context.Background()
	f.read(t, false)
	if _, err := f.Close(ctx, key(2), "c"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Reopen(ctx, key(2), "r"); err != nil {
		t.Fatal(err)
	}
	f.Refused(key(2), "c", outbox.KindClose, "no")
	f.Refused(key(2), "r", outbox.KindReopen, "not closed")
	in, err := f.Stored()
	if err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested: 2; author:; approved:; snoozed:")
}

// The close refused while its reopen is being queued: the PR never closed,
// so the reopen's refusal leaves it in the inbox.
func TestCloseRefusedWhileItsReopenIsQueued(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	f := newFake(t, file, closable(mine(1)), closable(theirs(2)))
	c := &closer{}
	f.Queue = func(id string, pr paths.PR, w outbox.Write) error {
		if w.Kind == outbox.KindReopen {
			f.Refused(pr, "c", outbox.KindClose, "no")
		}
		return c.queue(id, pr, w)
	}
	ctx := context.Background()
	f.read(t, false)
	if _, err := f.Close(ctx, key(2), "c"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Reopen(ctx, key(2), "r"); err != nil {
		t.Fatal(err)
	}
	f.Refused(key(2), "r", outbox.KindReopen, "not closed")
	in, err := f.Stored()
	if err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested: 2; author:; approved:; snoozed:")
}

// A PR's page reads the PR with the inbox's fields: the inbox takes that
// read at once, a closed PR leaving it, and a read of GitHub that started
// before does not bring the old row back.
func TestSawTakesAPagesReadOfAPR(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	f := newFake(t, file, closable(mine(1)), closable(theirs(2)), closable(theirs(3)))
	f.read(t, false)

	// An open PR takes the page's row, keeping what only the search tells.
	edited := theirs(2)
	edited.Title = "Retitled on GitHub"
	f.Saw(key(2), edited, "OPEN")
	saved, _ := os.ReadFile(savedFile(file))
	if !strings.Contains(string(saved), "Retitled on GitHub") || !strings.Contains(string(saved), `"PR_2"`) {
		t.Fatalf("the page's row is not in the read kept on disk: %s", saved)
	}
	// A PR the inbox does not list is not added.
	f.Saw(key(9), theirs(9), "OPEN")
	in, err := f.Stored()
	if err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested: 3 2; author:; approved:; snoozed:")

	// A read of GitHub starts and still has #3 open (it read it before the
	// close); the page then reads #3 closed.
	f.gate = make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		f.read(t, true)
	}()
	for f.reads.Load() < 2 {
		time.Sleep(time.Millisecond)
	}
	f.Saw(key(3), theirs(3), "CLOSED")
	if in, err = f.Stored(); err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested: 2; author:; approved:; snoozed:")
	close(f.gate)
	<-done
	if in, err = f.Stored(); err != nil {
		t.Fatal(err)
	}
	want(t, in, "attention: 1; requested: 2; author:; approved:; snoozed:")

	// A read that started after the page's read is GitHub's word again
	// (#3's record left with it, so it is new).
	f.gate = nil
	f.tick(time.Minute)
	want(t, f.read(t, true), "attention: 1; requested: 3n 2; author:; approved:; snoozed:")
}

// observing records each read of a PR the inbox gives its page's data, and
// skipped for one current refuses; before, when set, runs first.
type observing struct {
	fakeDocs
	mu     sync.Mutex
	got    []string
	before func(paths.PR)
}

func (d *observing) Observe(pr paths.PR, row github.InboxPR, current func() bool) error {
	if d.before != nil {
		d.before(pr)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if !current() {
		d.got = append(d.got, fmt.Sprintf("%d:skipped", pr.Number))
		return nil
	}
	d.got = append(d.got, fmt.Sprintf("%d:%s", pr.Number, row.Title))
	return nil
}

// Each read of GitHub goes to the PRs' pages too, with what Saw took since
// it started; a PR its page reads again meanwhile is left to that read.
func TestReadIsObserved(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	docs := &observing{fakeDocs: fakeDocs{}}
	s := New(t.Context(), file, savedFile(file), configFile(file), func(context.Context) (github.Inbox, error) {
		return github.Inbox{Viewer: rin, PRs: []github.InboxPR{mine(1), theirs(2), theirs(3)}}, nil
	}, docs)
	s.Now = func() time.Time { return t0 }
	edited := theirs(2)
	edited.Title = "Seen on its page"
	s.Saw(key(2), edited, "OPEN")
	// #3 closes, its page reading it, while the pages take this read.
	docs.before = func(pr paths.PR) {
		if pr == key(3) {
			s.Saw(key(3), theirs(3), "CLOSED")
		}
	}
	out, err := s.Read(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprint(docs.got); got != "[1:Add retry budget 2:skipped 3:skipped]" {
		t.Fatalf("observed %s", got)
	}
	want(t, out, "attention: 1; requested: 2; author:; approved:; snoozed:")
}
