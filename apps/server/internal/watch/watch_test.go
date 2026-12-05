package watch

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
)

var (
	pr    = github.PR{Owner: "acme", Repo: "widgets", Number: 7}
	other = github.PR{Owner: "acme", Repo: "widgets", Number: 8}
)

// fake is a GitHub that answers with live and counts its calls.
type fake struct {
	mu        sync.Mutex
	live      github.Snapshot
	err       error
	hash      string
	hashErr   error
	snapshots map[github.PR]int
	hashes    int
}

func newManager(t *testing.T) (*Manager, *fake, string) {
	t.Helper()
	dir := t.TempDir()
	f := &fake{live: github.Snapshot{HeadOid: "a", BaseRefName: "main", Threads: []github.Thread{}}, hash: "h1", snapshots: map[github.PR]int{}}
	m := New(func(p github.PR) string { return filepath.Join(dir, fmt.Sprintf("%s-%d.json", p.Repo, p.Number)) })
	m.FetchSnapshot = func(_ context.Context, p github.PR) (github.Snapshot, error) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.snapshots[p]++
		return f.live, f.err
	}
	m.DiffHash = func(context.Context, github.PR) (string, error) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.hashes++
		return f.hash, f.hashErr
	}
	return m, f, dir
}

func (f *fake) set(fn func(*fake)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

func (f *fake) counts(p github.PR) (snapshots, hashes int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snapshots[p], f.hashes
}

// next waits for the one event sub should have queued.
func next(t *testing.T, sub *Subscription) Event {
	t.Helper()
	select {
	case <-sub.Ready():
	case <-time.After(5 * time.Second):
		t.Fatal("no event")
	}
	events := sub.Take()
	if len(events) != 1 {
		t.Fatalf("events = %+v, want one", events)
	}
	return events[0]
}

func none(t *testing.T, sub *Subscription) {
	t.Helper()
	if events := sub.Take(); len(events) > 0 {
		t.Fatalf("unexpected events: %+v", events)
	}
}

func liveOf(t *testing.T, e Event) github.Snapshot {
	t.Helper()
	var s github.Snapshot
	if e.Name != "snapshot" || json.Unmarshal(e.Data, &s) != nil {
		t.Fatalf("event %s %s", e.Name, e.Data)
	}
	return s
}

// A subscriber that falls behind keeps the newest event of each name, in
// the order they were queued: a burst of doc events never pushes out a
// pending base or failure event.
func TestBroadcastKeepsNewestOfEachName(t *testing.T) {
	m, _, _ := newManager(t)
	stuck, cancel := m.Subscribe(pr)
	defer cancel()
	m.Broadcast(pr, Event{Name: "doc", Data: []byte("d0")})
	m.Broadcast(pr, Event{Name: "base", Data: []byte("b")})
	m.Broadcast(pr, Event{Name: "failure", Data: []byte("f")})
	for i := range 50 {
		m.Broadcast(pr, Event{Name: "doc", Data: fmt.Appendf(nil, "d%d", i+1)})
		m.Broadcast(pr, Event{Name: "snapshot", Data: fmt.Appendf(nil, "s%d", i+1)})
	}
	got := ""
	for _, e := range stuck.Take() {
		got += e.Name + ":" + string(e.Data) + " "
	}
	if want := "base:b failure:f doc:d50 snapshot:s50 "; got != want {
		t.Fatalf("queued %q, want %q", got, want)
	}
}

func TestSubscribeAndCancel(t *testing.T) {
	m, _, _ := newManager(t)
	ch, cancel := m.Subscribe(pr)
	none(t, ch)
	m.Broadcast(pr, Event{Name: "doc"})
	if e := next(t, ch); e.Name != "doc" {
		t.Fatalf("event = %s", e.Name)
	}
	m.Broadcast(other, Event{Name: "doc"})
	none(t, ch)
	cancel()
	m.Broadcast(pr, Event{Name: "doc"})
	none(t, ch)
}

func TestRefreshCachesAndBroadcasts(t *testing.T) {
	m, f, _ := newManager(t)
	ch, cancel := m.Subscribe(pr)
	defer cancel()
	ctx := context.Background()

	m.Refresh(ctx, pr)
	if s := liveOf(t, next(t, ch)); s.HeadOid != "a" || s.DiffHash != "h1" {
		t.Fatalf("snapshot = %+v", s)
	}
	// Nothing moved: no event.
	m.Refresh(ctx, pr)
	none(t, ch)

	// The cache file gives a new manager's first page its initial event.
	again := New(m.cacheFile)
	sub, cancel2 := again.Subscribe(pr)
	defer cancel2()
	if liveOf(t, next(t, sub)).HeadOid != "a" {
		t.Fatal("no initial snapshot")
	}
	if _, err := os.Stat(m.cacheFile(pr)); err != nil {
		t.Fatal(err)
	}

	// A failed fetch is a failure event.
	f.set(func(f *fake) { f.err = errors.New("offline") })
	m.Refresh(ctx, pr)
	if e := next(t, ch); e.Name != "failure" || string(e.Data) != `"offline"` {
		t.Fatalf("event = %s %s", e.Name, e.Data)
	}
}

func TestRefreshCancelledIsNotAFailure(t *testing.T) {
	m, _, _ := newManager(t)
	ch, cancel := m.Subscribe(pr)
	defer cancel()
	ctx, stop := context.WithCancel(context.Background())
	m.FetchSnapshot = func(ctx context.Context, _ github.PR) (github.Snapshot, error) {
		stop()
		return github.Snapshot{}, errors.New("signal: killed")
	}
	m.Refresh(ctx, pr)
	none(t, ch)
}

func TestDiffHashCache(t *testing.T) {
	m, f, _ := newManager(t)
	// The page keeps the PR's state, the hash cache with it.
	_, cancel := m.Subscribe(pr)
	defer cancel()
	ctx := context.Background()
	hash := func() string {
		t.Helper()
		data, _ := os.ReadFile(m.cacheFile(pr))
		var s github.Snapshot
		json.Unmarshal(data, &s)
		return s.DiffHash
	}

	m.Refresh(ctx, pr)
	m.Refresh(ctx, pr)
	if _, n := f.counts(pr); n != 1 || hash() != "h1" {
		t.Fatalf("hash fetched %d times, hash %q", n, hash())
	}

	// A retarget leaves the head alone but changes the diff.
	f.set(func(f *fake) { f.live.BaseRefName, f.hash = "release", "h2" })
	m.Refresh(ctx, pr)
	if _, n := f.counts(pr); n != 2 || hash() != "h2" {
		t.Fatalf("after retarget: hash fetched %d times, hash %q", n, hash())
	}

	// A failed hash fetch is not remembered: the next refresh tries again.
	f.set(func(f *fake) { f.live.HeadOid, f.hashErr = "b", errors.New("too large") })
	m.Refresh(ctx, pr)
	if hash() != "" {
		t.Fatalf("hash after failure = %q, want empty", hash())
	}
	f.set(func(f *fake) { f.hash, f.hashErr = "h3", nil })
	m.Refresh(ctx, pr)
	if _, n := f.counts(pr); n != 4 || hash() != "h3" {
		t.Fatalf("after retry: hash fetched %d times, hash %q", n, hash())
	}

	// Merging part of the PR into its base branch moves only the base
	// commit, and changes the diff.
	f.set(func(f *fake) { f.live.BaseRefOid, f.hash = "base2", "h4" })
	m.Refresh(ctx, pr)
	if _, n := f.counts(pr); n != 5 || hash() != "h4" {
		t.Fatalf("after the base moved: hash fetched %d times, hash %q", n, hash())
	}
}

// A push that lands between reading the PR and reading its diff leaves the
// snapshot without a hash, never with the newer head's.
func TestDiffHashOfAnotherHead(t *testing.T) {
	m, f, _ := newManager(t)
	m.DiffHash = func(context.Context, github.PR) (string, error) {
		f.set(func(f *fake) { f.live.HeadOid, f.hashes = "b", f.hashes+1 })
		return "hash of b", nil
	}
	sub, cancel := m.Subscribe(pr)
	defer cancel()
	m.Refresh(context.Background(), pr)
	if s := liveOf(t, next(t, sub)); s.HeadOid != "a" || s.DiffHash != "" {
		t.Fatalf("snapshot head %q hash %q, want head a with no hash", s.HeadOid, s.DiffHash)
	}
	m.DiffHash = func(context.Context, github.PR) (string, error) { return "hash of b", nil }
	m.Refresh(context.Background(), pr)
	if s := liveOf(t, next(t, sub)); s.HeadOid != "b" || s.DiffHash != "hash of b" {
		t.Fatalf("next snapshot head %q hash %q", s.HeadOid, s.DiffHash)
	}
}

// The cache file is replaced whole, and one cut short (a daemon stopped
// mid-write) is not sent as the first event.
func TestSnapshotCacheFile(t *testing.T) {
	m, _, dir := newManager(t)
	m.Refresh(context.Background(), pr)
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 || entries[0].Name() != filepath.Base(m.cacheFile(pr)) {
		t.Fatalf("cache dir holds %v, want only the snapshot file", entries)
	}
	if err := os.WriteFile(m.cacheFile(pr), []byte(`{"viewer":"me","thr`), 0o600); err != nil {
		t.Fatal(err)
	}
	sub, cancel := New(m.cacheFile).Subscribe(pr)
	defer cancel()
	none(t, sub)
}

// A panic while refreshing (the hook parses text from GitHub) is reported
// as a failure, not a crash, and leaves the PR refreshable.
func TestRefreshRecoversFromPanic(t *testing.T) {
	m, f, _ := newManager(t)
	sub, cancel := m.Subscribe(pr)
	defer cancel()
	m.AfterRefresh = func(context.Context, github.PR, github.Snapshot) { panic("bad diff") }
	m.Refresh(context.Background(), pr)
	var failure Event
	for _, e := range sub.Take() {
		if e.Name == "failure" {
			failure = e
		}
	}
	if string(failure.Data) != `"internal error: bad diff"` {
		t.Fatalf("failure = %s", failure.Data)
	}
	m.AfterRefresh = nil
	m.Refresh(context.Background(), pr)
	// The first refresh read the PR again after its diff.
	if n, _ := f.counts(pr); n != 3 {
		t.Fatalf("fetched %d times, want 3", n)
	}
}

func TestAfterRefreshHook(t *testing.T) {
	m, _, _ := newManager(t)
	var got []github.Snapshot
	m.AfterRefresh = func(_ context.Context, p github.PR, live github.Snapshot) {
		if p == pr {
			got = append(got, live)
		}
	}
	m.Refresh(context.Background(), pr)
	m.Refresh(context.Background(), pr)
	if len(got) != 2 || got[0].HeadOid != "a" || got[0].BaseRefName != "main" || got[0].DiffHash != "h1" {
		t.Fatalf("hook got %+v", got)
	}
}

func TestPollRefreshesSubscribedPRsOnly(t *testing.T) {
	m, f, _ := newManager(t)
	_, cancel := m.Subscribe(pr)
	defer cancel()
	_, gone := m.Subscribe(other)
	gone()
	m.poll(context.Background())
	// Read once, and once more after its diff.
	waitFor(t, func() bool { n, _ := f.counts(pr); return n == 2 })
	if n, _ := f.counts(other); n != 0 {
		t.Fatalf("unsubscribed PR refreshed %d times", n)
	}
}

func TestPollSkipsARunningRefresh(t *testing.T) {
	m, _, _ := newManager(t)
	_, cancel := m.Subscribe(pr)
	defer cancel()
	release := make(chan struct{})
	var calls atomic.Int32
	m.FetchSnapshot = func(context.Context, github.PR) (github.Snapshot, error) {
		calls.Add(1)
		<-release
		return github.Snapshot{Threads: []github.Thread{}}, nil
	}
	m.poll(context.Background())
	waitFor(t, func() bool { return calls.Load() == 1 })
	m.poll(context.Background())
	m.poll(context.Background())
	close(release)
	time.Sleep(50 * time.Millisecond)
	if n := calls.Load(); n != 1 {
		t.Fatalf("fetched %d times while the first refresh ran, want 1", n)
	}
	// Once it finished, the next tick refreshes again.
	m.poll(context.Background())
	waitFor(t, func() bool { return calls.Load() == 2 })
}

// A refresh poll starts ends by RefreshTimeout at the latest, however long
// GitHub stalls: gh has no timeout of its own, and the PR's fetch lock is
// held until it ends. The fake stands in for a stalled gh by ending at its
// context's deadline at once rather than after RefreshTimeout.
func TestPollRefreshHasATimeLimit(t *testing.T) {
	m, _, _ := newManager(t)
	sub, cancel := m.Subscribe(pr)
	defer cancel()
	var mu sync.Mutex
	var limits []time.Duration
	m.FetchSnapshot = func(ctx context.Context, _ github.PR) (github.Snapshot, error) {
		deadline, ok := ctx.Deadline()
		mu.Lock()
		defer mu.Unlock()
		if !ok {
			limits = append(limits, -1)
			return github.Snapshot{}, errors.New("stalled with no deadline")
		}
		limits = append(limits, time.Until(deadline))
		return github.Snapshot{}, fmt.Errorf("signal: killed: %w", context.DeadlineExceeded)
	}
	got := func() []time.Duration {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(limits)
	}
	m.poll(context.Background())
	waitFor(t, func() bool { return len(got()) == 1 })
	if e := next(t, sub); e.Name != "failure" {
		t.Fatalf("event = %s %s, want a failure", e.Name, e.Data)
	}
	// The lock is free once the refresh ended: the next tick refreshes again.
	m.poll(context.Background())
	waitFor(t, func() bool { return len(got()) == 2 })
	for _, limit := range got() {
		if limit <= RefreshTimeout-time.Minute || limit > RefreshTimeout {
			t.Fatalf("poll refreshes ran with time left %v, want each bounded by RefreshTimeout (%v)", got(), RefreshTimeout)
		}
	}
}

// RefreshLater, asked again and again while a refresh runs, runs one more
// refresh after it, which starts after the last ask.
func TestRefreshLaterCoalesces(t *testing.T) {
	m, _, _ := newManager(t)
	_, cancel := m.Subscribe(pr)
	defer cancel()
	release := make(chan struct{})
	var asked, calls atomic.Int32
	var askedAtStart []int32
	var mu sync.Mutex
	m.FetchSnapshot = func(context.Context, github.PR) (github.Snapshot, error) {
		mu.Lock()
		askedAtStart = append(askedAtStart, asked.Load())
		mu.Unlock()
		if calls.Add(1) == 1 {
			<-release
		}
		return github.Snapshot{Threads: []github.Thread{}}, nil
	}
	var refreshes atomic.Int32
	m.AfterRefresh = func(context.Context, github.PR, github.Snapshot) { refreshes.Add(1) }
	asked.Add(1)
	m.RefreshLater(pr)
	waitFor(t, func() bool { return calls.Load() == 1 })
	for range 10 {
		asked.Add(1)
		m.RefreshLater(pr)
	}
	close(release)
	waitFor(t, func() bool { return refreshes.Load() == 2 })
	time.Sleep(50 * time.Millisecond)
	if n := refreshes.Load(); n != 2 {
		t.Fatalf("%d refreshes, want 2", n)
	}
	// The second refresh's fetch came after all 11 asks.
	mu.Lock()
	starts := askedAtStart
	mu.Unlock()
	if len(starts) != 2 || starts[1] != 11 {
		t.Fatalf("fetches started after %v asks", starts)
	}
	// Nothing waits now: the next ask refreshes again.
	m.RefreshLater(pr)
	waitFor(t, func() bool { return refreshes.Load() == 3 })
}

// A PR's state lives while a page subscribes or a refresh runs, and no
// longer: a broadcast to a PR nobody watches keeps nothing, and a later page
// starts from the cache file.
func TestStateDroppedWhenUnused(t *testing.T) {
	m, _, _ := newManager(t)
	count := func() int {
		m.mu.Lock()
		defer m.mu.Unlock()
		return len(m.prs)
	}
	m.Broadcast(other, Event{Name: "doc"})
	if n := count(); n != 0 {
		t.Fatalf("%d states after a broadcast to nobody", n)
	}
	_, cancel := m.Subscribe(pr)
	started, release := make(chan struct{}), make(chan struct{})
	fetch := m.FetchSnapshot
	m.FetchSnapshot = func(ctx context.Context, p github.PR) (github.Snapshot, error) {
		select {
		case <-started:
		default:
			close(started)
			<-release
		}
		return fetch(ctx, p)
	}
	m.RefreshLater(pr)
	<-started
	cancel()
	if n := count(); n != 1 {
		t.Fatalf("%d states while a refresh runs, want 1", n)
	}
	close(release)
	waitFor(t, func() bool { return count() == 0 })
	sub, cancel := m.Subscribe(pr)
	defer cancel()
	if liveOf(t, next(t, sub)).HeadOid != "a" {
		t.Fatal("no snapshot from the cache file")
	}
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	for range 500 {
		if ok() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("timed out")
}
