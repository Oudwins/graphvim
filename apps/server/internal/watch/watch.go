// Package watch polls GitHub for each PR someone is viewing, caches the
// snapshot on disk, and broadcasts it to any open page.
package watch

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"runtime/debug"
	"slices"
	"sync"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/atomicfile"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
)

const PollInterval = 30 * time.Second

// Event is one SSE-shaped message handed to subscribers. Name is the SSE
// event field; Data is the raw JSON that becomes its data.
type Event struct {
	Name string
	Data []byte
}

// Manager owns per-PR state while a page subscribes or a refresh runs:
// cached snapshot, subscribers, last diff hash.
type Manager struct {
	cacheFile func(github.PR) string

	// FetchSnapshot and DiffHash default to the github package; tests swap
	// them so nothing shells out to gh.
	FetchSnapshot func(context.Context, github.PR) (github.Snapshot, error)
	DiffHash      func(context.Context, github.PR) (string, error)

	// AfterRefresh, when set, runs after every successful Refresh with the
	// fetched snapshot, still holding the PR's fetch lock.
	AfterRefresh func(context.Context, github.PR, github.Snapshot)

	mu  sync.Mutex
	prs map[github.PR]*state
}

type state struct {
	// fetchMu serialises GitHub fetches for one PR and guards the diff
	// hash cache: diffHash is GitHub's diff hash at head diffOid on base
	// branch diffBase at commit diffBaseOid.
	fetchMu                                  sync.Mutex
	diffOid, diffBase, diffBaseOid, diffHash string

	// Reached through Manager.mu. users counts the refreshes running or
	// waiting for the PR; with no user and no subscriber the state leaves
	// Manager.prs (see release), and the next use reads the cache file
	// again. queued is set while a RefreshLater refresh waits for fetchMu.
	snapshot []byte
	subs     map[*Subscription]struct{}
	users    int
	queued   bool
}

// Subscription is one open page's queue of events not yet sent. It holds at
// most one event per name, the newest, in the order they were queued: a
// "snapshot" or "doc" event carries the whole state, so a newer one replaces
// an older one, and a burst of one name never pushes out a pending "base" or
// "failure".
type Subscription struct {
	ready   chan struct{}
	mu      sync.Mutex
	pending []Event
}

// Ready receives when events are waiting; Take returns them.
func (s *Subscription) Ready() <-chan struct{} { return s.ready }

// Take returns the waiting events, oldest first, and empties the queue.
func (s *Subscription) Take() []Event {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.pending
	s.pending = nil
	return out
}

func (s *Subscription) push(e Event) {
	s.mu.Lock()
	s.pending = append(slices.DeleteFunc(s.pending, func(p Event) bool { return p.Name == e.Name }), e)
	s.mu.Unlock()
	select {
	case s.ready <- struct{}{}:
	default:
	}
}

// New returns a Manager that stores one JSON snapshot file per PR under
// whatever path cacheFile returns.
func New(cacheFile func(github.PR) string) *Manager {
	return &Manager{
		cacheFile:     cacheFile,
		FetchSnapshot: github.FetchSnapshot,
		DiffHash:      github.DiffHash,
		prs:           map[github.PR]*state{},
	}
}

// acquire returns pr's state, reading the cached snapshot when the PR has
// none, and counts the caller as a user until it calls release. The caller
// holds m.mu.
func (m *Manager) acquire(pr github.PR) *state {
	s, ok := m.prs[pr]
	if !ok {
		s = &state{subs: map[*Subscription]struct{}{}}
		// A file cut short by a crash mid-write is not sent.
		if data, err := os.ReadFile(m.cacheFile(pr)); err == nil && json.Valid(data) {
			s.snapshot = data
		}
		m.prs[pr] = s
	}
	s.users++
	return s
}

// release ends a use of s begun by acquire (see drop). The caller holds
// m.mu.
func (m *Manager) release(pr github.PR, s *state) {
	s.users--
	m.drop(pr, s)
}

// drop forgets pr's state s when nothing uses it and no page subscribes.
// The caller holds m.mu.
func (m *Manager) drop(pr github.PR, s *state) {
	if s.users == 0 && len(s.subs) == 0 {
		delete(m.prs, pr)
	}
}

// Subscribe registers a subscription to receive future events for pr. It
// starts with the cached snapshot when there is one, so a new page can paint
// before the first poll finishes. cancel removes the subscription.
func (m *Manager) Subscribe(pr github.PR) (sub *Subscription, cancel func()) {
	sub = &Subscription{ready: make(chan struct{}, 1)}
	m.mu.Lock()
	s := m.acquire(pr)
	s.subs[sub] = struct{}{}
	if len(s.snapshot) > 0 {
		sub.push(Event{Name: "snapshot", Data: s.snapshot})
	}
	m.release(pr, s)
	m.mu.Unlock()
	cancel = func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		delete(s.subs, sub)
		m.drop(pr, s)
	}
	return sub, cancel
}

// Subscribed reports whether a page subscribes to pr.
func (m *Manager) Subscribed(pr github.PR) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.prs[pr]
	return ok && len(s.subs) > 0
}

// Broadcast queues e on each subscriber (see Subscription).
func (m *Manager) Broadcast(pr github.PR, e Event) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s, ok := m.prs[pr]; ok {
		for sub := range s.subs {
			sub.push(e)
		}
	}
}

// Refresh pulls the latest snapshot from GitHub, caches it, and broadcasts
// if it moved. Errors are broadcast as a "failure" event instead of "error"
// because EventSource reserves "error" for connection errors; a cancelled
// ctx is not a failure and is only logged.
func (m *Manager) Refresh(ctx context.Context, pr github.PR) {
	m.mu.Lock()
	s := m.acquire(pr)
	m.mu.Unlock()
	defer m.done(pr, s)
	s.fetchMu.Lock()
	defer s.fetchMu.Unlock()
	m.refresh(ctx, pr, s)
}

// RefreshTimeout bounds a refresh RefreshLater or poll starts: gh has no
// network timeout of its own, and a stalled fetch holds the PR's fetch lock.
const RefreshTimeout = 2 * time.Minute

// RefreshLater refreshes pr in the background, on a context of its own: the
// request asking for it may end first, and other pages wait for the fetch.
// When a refresh it started is still waiting for the running one, that
// refresh, which starts after this call, serves it too, so a PR has at
// most one refresh running and one waiting however often it is asked.
func (m *Manager) RefreshLater(pr github.PR) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.acquire(pr)
	if s.queued {
		m.release(pr, s)
		return
	}
	s.queued = true
	go func() {
		defer m.done(pr, s)
		s.fetchMu.Lock()
		defer s.fetchMu.Unlock()
		m.mu.Lock()
		s.queued = false
		m.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), RefreshTimeout)
		defer cancel()
		m.refresh(ctx, pr, s)
	}()
}

// done is release taking m.mu.
func (m *Manager) done(pr github.PR, s *state) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.release(pr, s)
}

// refresh is Refresh with s.fetchMu held. It runs in the background and
// handles text from GitHub (the hook parses the PR's diff), so a panic is
// recovered and reported as a failure instead of ending the daemon.
func (m *Manager) refresh(ctx context.Context, pr github.PR, s *state) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("refresh %s/%s#%d: panic: %v\n%s", pr.Owner, pr.Repo, pr.Number, r, debug.Stack())
			msg, _ := json.Marshal(fmt.Sprintf("internal error: %v", r))
			m.Broadcast(pr, Event{Name: "failure", Data: msg})
		}
	}()
	snap, err := m.FetchSnapshot(ctx, pr)
	if err != nil {
		log.Printf("refresh %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
		if !errors.Is(ctx.Err(), context.Canceled) {
			msg, _ := json.Marshal(err.Error())
			m.Broadcast(pr, Event{Name: "failure", Data: msg})
		}
		return
	}
	// The hash is fetched again when the diff may differ from the cached
	// one (see github.DiffMayDiffer). It is cached only once fetched, and
	// only when the PR read again after it has not moved: GitHub's diff
	// names no commit, so a push between the two reads would pair this head
	// with a newer diff.
	snap.DiffHash = s.diffHash
	if github.DiffMayDiffer(s.diffOid, s.diffBase, s.diffBaseOid, snap.HeadOid, snap.BaseRefName, snap.BaseRefOid) {
		snap.DiffHash = ""
		if hash, err := m.DiffHash(ctx, pr); err != nil {
			log.Printf("diff %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
		} else if again, err := m.FetchSnapshot(ctx, pr); err != nil || github.DiffMayDiffer(snap.HeadOid, snap.BaseRefName, snap.BaseRefOid, again.HeadOid, again.BaseRefName, again.BaseRefOid) {
			log.Printf("diff %s/%s#%d: the PR moved while its diff was read, trying again on the next refresh", pr.Owner, pr.Repo, pr.Number)
		} else {
			s.diffOid, s.diffBase, s.diffBaseOid, s.diffHash = snap.HeadOid, snap.BaseRefName, snap.BaseRefOid, hash
			snap.DiffHash = hash
		}
	}

	data, err := json.Marshal(snap)
	if err != nil {
		log.Printf("marshal %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
		return
	}
	m.mu.Lock()
	changed := !bytes.Equal(s.snapshot, data)
	s.snapshot = data
	m.mu.Unlock()
	if changed {
		if err := atomicfile.Write(m.cacheFile(pr), data); err != nil {
			log.Printf("cache snapshot %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
		}
		m.Broadcast(pr, Event{Name: "snapshot", Data: data})
	}
	if m.AfterRefresh != nil {
		m.AfterRefresh(ctx, pr, snap)
	}
}

// Poll refreshes every subscribed PR on PollInterval until ctx is done.
func (m *Manager) Poll(ctx context.Context) {
	ticker := time.NewTicker(PollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		m.poll(ctx)
	}
}

// poll starts a refresh of every subscribed PR, each bounded by
// RefreshTimeout, skipping a PR whose previous refresh is still running.
func (m *Manager) poll(ctx context.Context) {
	m.mu.Lock()
	watched := map[github.PR]*state{}
	for pr, s := range m.prs {
		if len(s.subs) > 0 {
			s.users++
			watched[pr] = s
		}
	}
	m.mu.Unlock()
	for pr, s := range watched {
		if !s.fetchMu.TryLock() {
			m.done(pr, s)
			continue
		}
		go func() {
			defer m.done(pr, s)
			defer s.fetchMu.Unlock()
			ctx, cancel := context.WithTimeout(ctx, RefreshTimeout)
			defer cancel()
			m.refresh(ctx, pr, s)
		}()
	}
}
