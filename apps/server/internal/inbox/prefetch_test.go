package inbox

import (
	"context"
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

// prep is a Docs that records each Prefetch as "number@head". fail counts
// the failures left per PR number; with gate set, each Prefetch waits for it
// (or its context) after it is recorded.
type prep struct {
	fakeDocs
	mu    sync.Mutex
	calls []string
	fail  map[int]int
	gate  chan struct{}
	ended []error
}

func (d *prep) Prefetch(ctx context.Context, pr paths.PR, head, _ string) error {
	d.mu.Lock()
	d.calls = append(d.calls, fmt.Sprintf("%d@%s", pr.Number, head))
	fail := d.fail[pr.Number] > 0
	if fail {
		d.fail[pr.Number]--
	}
	gate := d.gate
	d.mu.Unlock()
	var err error
	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			err = ctx.Err()
		}
	}
	if fail {
		err = errors.New("offline")
	}
	d.mu.Lock()
	d.ended = append(d.ended, err)
	d.mu.Unlock()
	return err
}

func (d *prep) took() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return strings.Join(d.calls, " ")
}

// prepping makes f's service prepare through a new prep, parallel at a time.
func prepping(f *fake, parallel int) *prep {
	d := &prep{fakeDocs: f.docs, fail: map[int]int{}}
	f.Service.docs, f.prefetch.docs, f.prefetch.parallel = d, d, parallel
	return d
}

func headed(p github.InboxPR, head string) github.InboxPR {
	p.HeadRefOid = head
	return p
}

func TestPrefetchFollowsTheInboxOrderSnoozedLast(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	f := newFake(t, file, headed(mine(1), "a1"), headed(theirs(2), "a2"), headed(mine(3), "a3"), headed(theirs(4), "a4"))
	d := prepping(f, 1)
	want(t, f.read(t, false), "attention: 3 1; requested: 4 2; author:; approved:; snoozed:")
	f.prefetch.wg.Wait()
	if got := d.took(); got != "3@a3 1@a1 4@a4 2@a2" {
		t.Fatalf("first read prepared %q", got)
	}
	if err := f.snooze(key(3), SnoozeInput{Kind: SnoozeActivity}); err != nil {
		t.Fatal(err)
	}
	d.calls = nil
	want(t, f.read(t, true), "attention: 1; requested: 4 2; author:; approved:; snoozed: 3z")
	f.prefetch.wg.Wait()
	if got := d.took(); got != "1@a1 4@a4 2@a2 3@a3" {
		t.Fatalf("a snoozed PR goes last: %q", got)
	}
}

func TestPrefetchRunsAFewAtATimeAndNeverTwiceAtOnce(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	var prs []github.InboxPR
	for n := 1; n <= 6; n++ {
		prs = append(prs, headed(mine(n), "a"))
	}
	f := newFake(t, file, prs...)
	d := prepping(f, PrefetchParallel)
	d.gate = make(chan struct{})
	f.read(t, false)
	waitFor(t, func() bool { return len(strings.Fields(d.took())) == PrefetchParallel })
	// A read while 6, 5 and 4 run queues the others only.
	f.read(t, true)
	close(d.gate)
	f.prefetch.wg.Wait()
	got := strings.Fields(d.took())
	slices.Sort(got)
	if !slices.Equal(got, []string{"1@a", "2@a", "3@a", "4@a", "5@a", "6@a"}) {
		t.Fatalf("prepared %v", got)
	}
}

func TestPrefetchFailureIsLoggedAndTriedAtTheNextRead(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	f := newFake(t, file, headed(mine(1), "a1"), headed(mine(2), "a2"))
	d := prepping(f, 1)
	d.fail[1] = 1
	in := f.read(t, false)
	f.prefetch.wg.Wait()
	if in.Failure != "" || d.took() != "2@a2 1@a1" {
		t.Fatalf("failure %q, prepared %q", in.Failure, d.took())
	}
	in = f.read(t, true)
	f.prefetch.wg.Wait()
	if in.Failure != "" || d.took() != "2@a2 1@a1 2@a2 1@a1" {
		t.Fatalf("failure %q, prepared %q", in.Failure, d.took())
	}
	if d.ended[1] == nil || d.ended[3] != nil {
		t.Fatalf("ended %v", d.ended)
	}
}

func TestPrefetchChangesNothingTheInboxShows(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	a, b := headed(mine(1), "a1"), headed(theirs(2), "a2")
	f := newFake(t, file, a, b)
	f.read(t, false)
	f.prefetch.wg.Wait()
	comment(&b, kai, 10)
	f.gh.PRs = []github.InboxPR{a, b}
	f.tick(time.Hour)
	if err := f.snooze(key(1), SnoozeInput{Kind: SnoozeTime, Until: f.Now().Add(time.Minute).Format(time.RFC3339)}); err != nil {
		t.Fatal(err)
	}
	d := prepping(f, 1)
	before, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	// Prepare a read whose snooze is due: only a read of the inbox wakes it.
	f.tick(2 * time.Minute)
	f.prepare(&f.gh)
	f.prefetch.wg.Wait()
	after, _ := os.ReadFile(file)
	if string(after) != string(before) || d.took() != "2@a2 1@a1" {
		t.Fatalf("store\n%s\nthen\n%s\nprepared %q", before, after, d.took())
	}
	want(t, f.read(t, true), "attention: 1w; requested: 2n; author:; approved:; snoozed:")
}

func TestPrefetchStartsFromTheSavedReadAndEndsWithTheDaemon(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "inbox.json")
	f := newFake(t, file, headed(mine(1), "a1"), headed(mine(2), "a2"))
	f.read(t, false)
	ctx, stop := context.WithCancel(context.Background())
	d := &prep{fakeDocs: fakeDocs{}, fail: map[int]int{}, gate: make(chan struct{})}
	again := New(ctx, file, savedFile(file), "", nil, d)
	again.Prefetch()
	waitFor(t, func() bool { return len(strings.Fields(d.took())) == 2 })
	stop()
	again.prefetch.wg.Wait()
	// Both started at once (PrefetchParallel), and both ended with the daemon.
	if got := d.took(); got != "2@a2 1@a1" && got != "1@a1 2@a2" {
		t.Fatalf("prepared %q", got)
	}
	if len(d.ended) != 2 || !errors.Is(d.ended[0], context.Canceled) || !errors.Is(d.ended[1], context.Canceled) {
		t.Fatalf("ended %v", d.ended)
	}
	again.prepare(again.last)
	again.prefetch.wg.Wait()
	if got := len(strings.Fields(d.took())); got != 2 {
		t.Fatalf("prepared after the end: %q", d.took())
	}
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); !ok(); {
		if time.Now().After(deadline) {
			t.Fatal("timed out")
		}
		time.Sleep(time.Millisecond)
	}
}
