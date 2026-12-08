package inbox

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

// told waits for a change on ch.
func told(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(time.Second):
		t.Fatalf("no change told after %s", what)
	}
}

// stored is Stored, which must succeed, newer than the version before.
func (f *fake) stored(t *testing.T, before int64) Inbox {
	t.Helper()
	in, err := f.Stored()
	if err != nil {
		t.Fatal(err)
	}
	if in.Version <= before {
		t.Fatalf("version %d after %d", in.Version, before)
	}
	return in
}

// Every change to what the inbox shows is told to the subscribers, and
// Stored then has it with a higher version, without reading GitHub.
func TestSubscribeTellsEveryChange(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), closable(mine(1)), closable(theirs(2)))
	f.Queue = (&closer{}).queue
	ch, cancel := f.Subscribe()
	if _, err := f.Stored(); !errors.Is(err, ErrNoRead) {
		t.Fatalf("before any read: %v", err)
	}
	f.read(t, false)
	told(t, ch, "a read")
	in := f.stored(t, 0)
	want(t, in, "attention: 1; requested: 2; author:; approved:; snoozed:")
	ctx := context.Background()
	steps := []struct {
		what string
		do   func() error
		want string
	}{
		{"a snooze", func() error { return f.snooze(key(2), SnoozeInput{Kind: SnoozeActivity}) }, "attention: 1; requested:; author:; approved:; snoozed: 2z"},
		{"a wake", func() error { return f.wake(key(2)) }, "attention: 1; requested: 2; author:; approved:; snoozed:"},
		{"a close", func() error { _, err := f.Close(ctx, key(1), "c1"); return err }, "attention:; requested: 2; author:; approved:; snoozed:"},
		{"a reopen", func() error { _, err := f.Reopen(ctx, key(1), "r1"); return err }, "attention: 1; requested: 2; author:; approved:; snoozed:"},
	}
	for _, s := range steps {
		if err := s.do(); err != nil {
			t.Fatalf("%s: %v", s.what, err)
		}
		told(t, ch, s.what)
		next := f.stored(t, in.Version)
		want(t, next, s.want)
		in = next
	}

	// A PR looked at loses its new mark.
	comment(&f.gh.PRs[1], kai, 5)
	f.tick(time.Hour)
	f.read(t, true)
	told(t, ch, "a fresh read")
	in = f.stored(t, in.Version)
	want(t, in, "attention: 1; requested: 2n; author:; approved:; snoozed:")
	if err := f.Look(key(2)); err != nil {
		t.Fatal(err)
	}
	told(t, ch, "a look")
	in = f.stored(t, in.Version)
	want(t, in, "attention: 1; requested: 2; author:; approved:; snoozed:")

	// A failed read is told with its failure.
	f.err = errors.New("offline")
	f.read(t, true)
	told(t, ch, "a failed read")
	if in = f.stored(t, in.Version); in.Failure != "offline" {
		t.Fatalf("failure %q", in.Failure)
	}

	cancel()
	if err := f.wake(key(2)); err != nil {
		t.Fatal(err)
	}
	if err := f.snooze(key(2), SnoozeInput{Kind: SnoozeActivity}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ch:
		t.Fatal("told after cancel")
	default:
	}
}

// A read in the background is told as it starts, Stored is Revalidating
// while it runs, and told again as it ends.
func TestStoredIsRevalidatingWhileGitHubIsRead(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), mine(1))
	f.read(t, false)
	ch, cancel := f.Subscribe()
	defer cancel()
	f.tick(Reuse)
	f.gate = make(chan struct{})
	if _, err := f.Read(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	told(t, ch, "a read started")
	in := f.stored(t, 0)
	if !in.Revalidating || in.FetchedAt != "2026-03-02T09:00:00Z" {
		t.Fatalf("while reading: %+v", in)
	}
	close(f.gate)
	f.background.Wait()
	told(t, ch, "a read ended")
	if in = f.stored(t, in.Version); in.Revalidating || in.FetchedAt != "2026-03-02T09:01:01Z" {
		t.Fatalf("after the read: %+v", in)
	}
}

// With no good read, Stored answers the failure of the last one.
func TestStoredWithOnlyAFailedRead(t *testing.T) {
	f := newFake(t, filepath.Join(t.TempDir(), "inbox.json"), mine(1))
	f.err = errors.New("offline")
	if _, err := f.Read(context.Background(), false); err == nil {
		t.Fatal("read succeeded")
	}
	if _, err := f.Stored(); err == nil || err.Error() != "offline" {
		t.Fatalf("stored: %v", err)
	}
}

// A snooze or wake the daemon received is kept even when its request is
// cancelled right after: nothing of the write depends on the request.
func TestSnoozeAndWakeOutliveTheirRequest(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	f := newFake(t, file, mine(1), theirs(2), theirs(3))
	f.read(t, false)
	if err := f.snooze(key(3), SnoozeInput{Kind: SnoozeActivity}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := f.Snooze(ctx, key(2), SnoozeInput{Kind: SnoozeActivity}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Wake(ctx, key(3)); err != nil {
		t.Fatal(err)
	}
	g := newFake(t, file, mine(1), theirs(2), theirs(3))
	g.now = f.now
	want(t, g.read(t, false), "attention: 1; requested: 3; author:; approved:; snoozed: 2z")
}
