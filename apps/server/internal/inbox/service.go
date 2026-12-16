package inbox

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"reflect"
	"slices"
	"sync"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/atomicfile"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/outbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

const (
	// Reuse is how long a read of GitHub serves later inbox reads that do
	// not ask for a fresh one without a read in the background.
	Reuse = time.Minute
	// FetchTimeout bounds one read of GitHub: gh has no network timeout of
	// its own.
	FetchTimeout = time.Minute
)

var (
	// ErrStore marks a failure to read or write the inbox's store.
	ErrStore = errors.New("inbox store")
	// ErrNotInInbox: the PR is not in the last read of GitHub, or in no
	// group, so it cannot be snoozed.
	ErrNotInInbox = errors.New("not in the inbox")
	// ErrBadSnooze: a snooze with no kind, or a time missing, unreadable or
	// not in the future.
	ErrBadSnooze = errors.New("bad snooze")
	// ErrNotAllowed: GitHub does not let the viewer close the PR (its
	// viewerCanClose in the last read).
	ErrNotAllowed = errors.New("GitHub does not let you close it")
	// ErrNotClosedHere: a reopen of a PR this daemon did not close.
	ErrNotClosedHere = errors.New("not closed from this inbox")
	// ErrNoRead: no read of GitHub has ended yet, so there is no inbox to
	// show and no failure to tell.
	ErrNoRead = errors.New("GitHub not read yet")
)

// Docs tells the review doc state of a PR, prepares a PR ahead of its page
// (see prefetcher), and takes each read of GitHub's of a PR into its page's
// stored data (Observe). prs.Stores satisfies it.
type Docs interface {
	Written(pr paths.PR) (written, stale bool, err error)
	Prefetch(ctx context.Context, pr paths.PR, head, baseRefName string) error
	Observe(pr paths.PR, row github.InboxPR, current func() bool) error
}

// Service keeps the last read of GitHub and the inbox's store, and composes
// the two at each read.
type Service struct {
	// config is the config file (see LoadConfig), read at every compose.
	file, saved, config string
	fetch               func(context.Context) (github.Inbox, error)
	docs                Docs
	// Now is the clock; tests replace it.
	Now func() time.Time
	// Queue keeps a write to GitHub in the daemon's outbox as the entry id
	// (outbox.Outbox.Add), which sends it after Close or Reopen answer.
	Queue func(id string, pr paths.PR, w outbox.Write) error
	// ctx bounds the reads made in the background: the daemon's lifetime.
	ctx context.Context

	// fetchMu lets one read of GitHub run at a time.
	fetchMu sync.Mutex
	// background counts the reads running in the background.
	background sync.WaitGroup
	// prefetch prepares the PRs of each good read.
	prefetch *prefetcher

	// mu guards everything below and the store's file.
	mu sync.Mutex
	// store is nil until read from file.
	store *store
	// last is the last good read of GitHub, at lastAt; triedAt is when GitHub
	// was last read, failure what went wrong then ("" when it went well).
	last            *github.Inbox
	lastAt, triedAt time.Time
	failure         string
	// reading counts the reads of GitHub asked for that have not ended.
	reading int
	// closed holds the PRs Close closed, as the last read had them, with
	// their records, for Reopen; only while the daemon runs.
	closed map[paths.PR]closedPR
	// reopening holds the reopens queued, for a refusal to tell what the PR
	// is on GitHub.
	reopening map[paths.PR]reopening
	// seen holds the reads of single PRs Saw took, until a read of GitHub
	// that started after them.
	seen map[paths.PR]seen
	// refused are the last maxRefused closes and reopens GitHub refused.
	refused []Refusal
	// version grows at every change to what the inbox shows (see publish);
	// subs are the channels Subscribe handed out.
	version int64
	subs    map[chan struct{}]struct{}
}

// served is what an inbox is built from, taken under s.mu at once: the
// read of GitHub, when it was made, the failure of the read after it, the
// version of all that, and whether a read of GitHub runs.
type served struct {
	gh      *github.Inbox
	at      time.Time
	failure string
	version int64
	reading bool
}

// snap takes what the inbox is built from now. The caller holds s.mu.
func (s *Service) snap() served {
	return served{gh: s.last, at: s.lastAt, failure: s.failure, version: s.version, reading: s.reading > 0}
}

// publish marks a change to what the inbox shows, made while the caller
// holds s.mu: the version grows, and every subscriber is told.
func (s *Service) publish() {
	s.version++
	for ch := range s.subs {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

// Subscribe returns a channel that receives after each change to what the
// inbox shows: a read of GitHub starting or ending (a failed one too), a
// snooze or wake, a close or reopen, a PR looked at, a snooze a compose
// ended. A burst of changes may be one receive; Stored then has them all.
// cancel ends the subscription.
func (s *Service) Subscribe() (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	s.mu.Lock()
	s.subs[ch] = struct{}{}
	s.mu.Unlock()
	return ch, func() {
		s.mu.Lock()
		delete(s.subs, ch)
		s.mu.Unlock()
	}
}

type closedPR struct {
	pr     github.InboxPR
	record *record
	// id is the outbox entry of the close.
	id string
}

// reopening is a reopen not answered yet: the close it undoes (its outbox
// entry), and whether GitHub refused that close, so the PR never closed.
type reopening struct {
	closeID      string
	closeRefused bool
}

// New keeps the store in file (see paths.Inbox) and the last good read of
// GitHub in saved (see paths.InboxRead), takes its sections from the config
// file config (see paths.Config), and reads GitHub with fetch
// (github.FetchInbox). It starts from the read in saved, if any; a file that
// cannot be read or parsed counts as no read, and is logged. Reads in the
// background, and the preparing of the PRs of each good read (see prefetcher),
// end with ctx.
func New(ctx context.Context, file, saved, config string, fetch func(context.Context) (github.Inbox, error), docs Docs) *Service {
	s := &Service{file: file, saved: saved, config: config, fetch: fetch, docs: docs, Now: time.Now, ctx: ctx, closed: map[paths.PR]closedPR{}, reopening: map[paths.PR]reopening{}, seen: map[paths.PR]seen{},
		// From the clock, so that an inbox from a daemon started later is later.
		version: time.Now().UnixMicro(), subs: map[chan struct{}]struct{}{}}
	s.prefetch = &prefetcher{ctx: ctx, docs: docs, parallel: PrefetchParallel, running: map[paths.PR]bool{}}
	raw, err := os.ReadFile(saved)
	var read savedRead
	switch {
	case errors.Is(err, os.ErrNotExist):
	case err != nil:
		log.Printf("inbox: last read of GitHub: %v", err)
	default:
		if err := json.Unmarshal(raw, &read); err != nil {
			log.Printf("inbox: last read of GitHub: %s: %v", saved, err)
			break
		}
		s.last, s.lastAt, s.triedAt = &read.Inbox, read.At, read.At
	}
	return s
}

// savedRead is a good read of GitHub as kept on disk, with when it was made.
type savedRead struct {
	At    time.Time    `json:"at"`
	Inbox github.Inbox `json:"inbox"`
}

// store is the inbox's file: Started is set once the inbox was first read,
// when every PR in it was taken as looked at.
type store struct {
	Started bool      `json:"started"`
	PRs     []*record `json:"prs"`
}

// record is what the daemon keeps of one PR. LookedAt is when its page was
// last open in graphvim (zero for never).
type record struct {
	PR       paths.PR  `json:"pr"`
	LookedAt time.Time `json:"lookedAt,omitzero"`
	Snooze   *snoozed  `json:"snooze,omitempty"`
	Woke     *Woke     `json:"woke,omitempty"`
}

// snoozed is a Snooze as stored. ActivityAt is the time of the PR's latest
// activity by someone else when it was snoozed (zero for none): a later one
// ends a snooze until activity.
type snoozed struct {
	Kind       string    `json:"kind"`
	Until      time.Time `json:"until,omitzero"`
	At         time.Time `json:"at"`
	ActivityAt time.Time `json:"activityAt,omitzero"`
}

func (s *snoozed) out() *Snooze {
	out := &Snooze{Kind: s.Kind, At: stamp(s.At)}
	if s.Kind == SnoozeTime {
		out.Until = stamp(s.Until)
	}
	return out
}

// load reads the store once. The caller holds s.mu.
func (s *Service) load() error {
	if s.store != nil {
		return nil
	}
	raw, err := os.ReadFile(s.file)
	st := &store{PRs: []*record{}}
	switch {
	case errors.Is(err, os.ErrNotExist):
	case err != nil:
		return fmt.Errorf("%w: %v", ErrStore, err)
	default:
		if err := json.Unmarshal(raw, st); err != nil {
			return fmt.Errorf("%w: read %s: %v", ErrStore, s.file, err)
		}
	}
	s.store = st
	return nil
}

// save writes the store. The caller holds s.mu.
func (s *Service) save() error {
	data, err := json.Marshal(s.store)
	if err != nil {
		return err
	}
	if err := atomicfile.Write(s.file, data); err != nil {
		return fmt.Errorf("%w: %v", ErrStore, err)
	}
	return nil
}

// record returns pr's record, adding one when add is set (else nil). The
// caller holds s.mu.
func (s *Service) record(pr paths.PR, add bool) *record {
	for _, r := range s.store.PRs {
		if r.PR == pr {
			return r
		}
	}
	if !add {
		return nil
	}
	r := &record{PR: pr}
	s.store.PRs = append(s.store.PRs, r)
	return r
}

// Read returns the inbox. With fresh set, or with no read of GitHub yet,
// GitHub is read and the answer waits for it; a read that fails serves the
// last good one with the failure, and only with none is the failure
// returned. A read the caller cancelled is not a failure: its error is
// returned, and nothing is kept of it. Else the last read answers at once,
// whatever its age, and when it is older than Reuse one read starts in the
// background; the answer is Revalidating while one runs, and a fresh read
// asked meanwhile is served by it.
func (s *Service) Read(ctx context.Context, fresh bool) (Inbox, error) {
	sv, revalidating, err := s.github(ctx, fresh)
	if err != nil {
		return Inbox{}, err
	}
	out, err := s.serve(sv)
	out.Revalidating = revalidating
	return out, err
}

// current returns the inbox from the last read of GitHub, whatever its age,
// so that a write answers at once; only with no read yet is GitHub read.
func (s *Service) current(ctx context.Context) (Inbox, error) {
	s.mu.Lock()
	sv := s.snap()
	s.mu.Unlock()
	if sv.gh == nil {
		return s.Read(ctx, false)
	}
	return s.serve(sv)
}

// Stored returns the inbox from the last read of GitHub, whatever its age,
// without reading GitHub; it is Revalidating while a read of GitHub runs.
// With no good read yet it returns the failure of the last read, or
// ErrNoRead while none has ended or while one runs.
func (s *Service) Stored() (Inbox, error) {
	s.mu.Lock()
	sv := s.snap()
	s.mu.Unlock()
	switch {
	case sv.gh != nil:
	case sv.failure != "" && !sv.reading:
		return Inbox{}, errors.New(sv.failure)
	default:
		return Inbox{}, ErrNoRead
	}
	out, err := s.serve(sv)
	out.Revalidating = sv.reading
	return out, err
}

// serve builds the inbox from sv and the store.
func (s *Service) serve(sv served) (Inbox, error) {
	docs := map[paths.PR]string{}
	for _, p := range sv.gh.PRs {
		key := paths.NewPR(p.Owner, p.Repo, p.Number)
		docs[key] = s.docState(key)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return Inbox{}, err
	}
	out, err := s.compose(sv.gh, sv.at, sv.failure, docs)
	out.Refused = slices.Clone(s.refused)
	// The version of the read served, not of a change compose made: a later
	// read may have ended meanwhile.
	out.Version = sv.version
	return out, err
}

func (s *Service) docState(pr paths.PR) string {
	written, stale, err := s.docs.Written(pr)
	switch {
	case err != nil:
		log.Printf("inbox: doc of %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
	case stale:
		return DocStale
	case written:
		return DocWritten
	}
	return DocNone
}

// github returns the read of GitHub to serve, with the failure of the read
// after it, if any, and whether a read runs in the background (see Read).
func (s *Service) github(ctx context.Context, fresh bool) (served, bool, error) {
	asked := s.Now()
	s.mu.Lock()
	if s.last != nil && !fresh {
		defer s.mu.Unlock()
		if s.reading == 0 && asked.Sub(s.triedAt) >= Reuse {
			s.reading++
			s.publish()
			s.background.Add(1)
			go func() {
				defer s.background.Done()
				s.read(s.ctx, asked)
			}()
		}
		return s.snap(), s.reading > 0, nil
	}
	s.reading++
	s.publish()
	s.mu.Unlock()
	sv, err := s.read(ctx, asked)
	return sv, false, err
}

// read reads GitHub for a caller that asked at asked, which counted itself
// in s.reading, and keeps a good read, also on disk.
func (s *Service) read(ctx context.Context, asked time.Time) (served, error) {
	defer func() {
		s.mu.Lock()
		s.reading--
		s.publish()
		s.mu.Unlock()
	}()
	s.fetchMu.Lock()
	defer s.fetchMu.Unlock()
	s.mu.Lock()
	// A read that ended while this one waited serves it too.
	if s.last != nil && s.triedAt.After(asked) {
		defer s.mu.Unlock()
		return s.snap(), nil
	}
	started := s.Now()
	s.mu.Unlock()
	fetchCtx, cancel := context.WithTimeout(ctx, FetchTimeout)
	defer cancel()
	res, err := s.fetch(fetchCtx)
	if errors.Is(ctx.Err(), context.Canceled) {
		return served{}, ctx.Err()
	}
	now := s.Now()
	s.mu.Lock()
	s.triedAt = now
	if err != nil {
		defer s.mu.Unlock()
		log.Printf("inbox: read GitHub: %v", err)
		s.failure = err.Error()
		s.publish()
		if s.last == nil {
			return served{}, err
		}
		return s.snap(), nil
	}
	// A PR read on its own meanwhile may be newer than this read has it.
	s.withSeen(&res, started)
	s.mu.Unlock()
	// A PR's page shows this read too, before the inbox does, so a page
	// opened from the new inbox never shows an older read.
	for _, p := range res.PRs {
		pr := paths.NewPR(p.Owner, p.Repo, p.Number)
		// Not over a read Saw took since this one started: it is newer.
		current := func() bool {
			s.mu.Lock()
			defer s.mu.Unlock()
			v, ok := s.seen[pr]
			return !ok || v.at.Before(started)
		}
		if err := s.docs.Observe(pr, p, current); err != nil {
			log.Printf("inbox: %s/%s#%d: %v", p.Owner, p.Repo, p.Number, err)
		}
	}
	s.mu.Lock()
	// And one Saw took while the pages took this read.
	s.withSeen(&res, started)
	s.last, s.lastAt, s.failure = &res, now, ""
	s.publish()
	sv := s.snap()
	s.mu.Unlock()
	s.keep(res, now)
	s.prepare(&res)
	return sv, nil
}

// keep writes a read of GitHub, made at at, to disk.
func (s *Service) keep(res github.Inbox, at time.Time) {
	if data, err := json.Marshal(savedRead{At: at, Inbox: res}); err != nil {
		log.Printf("inbox: keep the read of GitHub: %v", err)
	} else if err := atomicfile.Write(s.saved, data); err != nil {
		log.Printf("inbox: keep the read of GitHub: %v", err)
	}
}

// compose builds the inbox from gh, read at at, and the store: it ends the
// snoozes that are due, takes every PR as looked at on the first read ever,
// drops the records of PRs gh no longer has, and saves what changed. The
// caller holds s.mu.
func (s *Service) compose(gh *github.Inbox, at time.Time, failure string, docs map[paths.PR]string) (Inbox, error) {
	now := s.Now()
	changed := !s.store.Started
	open := map[paths.PR]bool{}
	out := Inbox{
		Viewer: gh.Viewer, Groups: []Group{}, Snoozed: []PR{},
		FetchedAt: stamp(at), Truncated: gh.Truncated, Failure: failure,
	}
	c, err := LoadConfig(s.config)
	if err != nil {
		out.ConfigError = err.Error()
	}
	groups := map[string][]PR{}
	for _, p := range gh.PRs {
		v := build(p, gh.Viewer.Login, docs[paths.NewPR(p.Owner, p.Repo, p.Number)], c)
		pr := &v.pr
		open[pr.Key] = true
		r := s.record(pr.Key, !s.store.Started)
		if !s.store.Started {
			r.LookedAt = now
		}
		if r != nil {
			changed = wake(r, v, now) || changed
			pr.New = r.LookedAt.IsZero() || v.activityAt.After(r.LookedAt)
			pr.Woke = r.Woke
			if r.Snooze != nil {
				pr.Snooze = r.Snooze.out()
			}
		} else {
			pr.New = true
		}
		switch {
		case pr.Group == "":
		case pr.Snooze != nil:
			out.Snoozed = append(out.Snoozed, *pr)
		default:
			groups[pr.Group] = append(groups[pr.Group], *pr)
		}
	}
	s.store.Started = true
	// A record gh cannot judge stays: gh is not complete, or the PR was
	// looked at after gh was read (its page opened from elsewhere).
	if !gh.Truncated {
		kept := s.store.PRs[:0]
		for _, r := range s.store.PRs {
			if open[r.PR] || r.LookedAt.After(at) {
				kept = append(kept, r)
			} else {
				changed = true
			}
		}
		s.store.PRs = kept
	}
	if changed {
		s.publish()
		if err := s.save(); err != nil {
			return Inbox{}, err
		}
	}
	out.Groups = arrange(c.Sections, groups, out.Snoozed)
	return out, nil
}

// arrange orders the PRs as the inbox shows them: groups in the order of
// sections, each with its woke PRs first, then the most recently updated;
// snoozed (sorted in place) by when each snooze ends.
func arrange(sections []Section, groups map[string][]PR, snoozed []PR) []Group {
	out := []Group{}
	for _, sec := range sections {
		prs := groups[sec.ID]
		if prs == nil {
			prs = []PR{}
		}
		slices.SortStableFunc(prs, func(a, b PR) int {
			return cmp.Or(cmp.Compare(woke(b), woke(a)), cmp.Compare(b.UpdatedAt, a.UpdatedAt))
		})
		out = append(out, Group{ID: sec.ID, Name: sec.Name, Description: sec.Description, PRs: prs})
	}
	slices.SortStableFunc(snoozed, func(a, b PR) int {
		return cmp.Or(cmp.Compare(wakeKey(a.Snooze), wakeKey(b.Snooze)), cmp.Compare(b.UpdatedAt, a.UpdatedAt))
	})
	return out
}

func woke(p PR) int {
	if p.Woke != nil {
		return 1
	}
	return 0
}

// wakeKey orders snoozes by when they end, those until activity last.
func wakeKey(s *Snooze) string {
	if s.Kind == SnoozeActivity {
		return "~"
	}
	return s.Until
}

// wake ends r's snooze when it is due: its time is up at now, or v has
// activity later than when it was snoozed. It reports whether it did.
func wake(r *record, v view, now time.Time) bool {
	z := r.Snooze
	switch {
	case z == nil:
		return false
	case z.Kind == SnoozeTime && !now.Before(z.Until):
		r.Woke = &Woke{Reason: SnoozeTime, At: stamp(z.Until)}
	case z.Kind == SnoozeActivity && v.pr.Activity != nil && v.activityAt.After(z.ActivityAt):
		r.Woke = &Woke{Reason: SnoozeActivity, At: v.pr.Activity.At, Activity: v.pr.Activity}
	default:
		return false
	}
	r.Snooze = nil
	return true
}

// Look records that pr's page was open in graphvim now, which clears its
// woke mark.
func (s *Service) Look(pr paths.PR) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	r := s.record(pr, true)
	r.LookedAt, r.Woke = s.Now(), nil
	s.publish()
	return s.save()
}

// SnoozeInput is the body of PUT .../snooze: until Until (RFC 3339, in the
// future) with Kind "time", or until new activity with Kind "activity".
type SnoozeInput struct {
	Kind  string `json:"kind"`
	Until string `json:"until,omitempty"`
}

// Snooze snoozes pr, which must be in a group of the last read of GitHub,
// and clears its woke mark. A snooze until activity ends at activity later
// than pr's latest in that read. It returns the inbox from that read.
func (s *Service) Snooze(ctx context.Context, pr paths.PR, in SnoozeInput) (Inbox, error) {
	if err := s.setSnooze(pr, in); err != nil {
		return Inbox{}, err
	}
	return s.current(ctx)
}

func (s *Service) setSnooze(pr paths.PR, in SnoozeInput) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.Now()
	z := &snoozed{Kind: in.Kind, At: now}
	switch in.Kind {
	case SnoozeTime:
		until, err := time.Parse(time.RFC3339, in.Until)
		if err != nil {
			return fmt.Errorf("%w: until must be an RFC 3339 time: %v", ErrBadSnooze, err)
		}
		if !until.After(now) {
			return fmt.Errorf("%w: until %s is not in the future", ErrBadSnooze, in.Until)
		}
		z.Until = until
	case SnoozeActivity:
		if in.Until != "" {
			return fmt.Errorf("%w: a snooze until activity has no until", ErrBadSnooze)
		}
	default:
		return fmt.Errorf("%w: kind must be %q or %q", ErrBadSnooze, SnoozeTime, SnoozeActivity)
	}
	var found *view
	if s.last != nil {
		c, _ := LoadConfig(s.config)
		for _, p := range s.last.PRs {
			if v := build(p, s.last.Viewer.Login, "", c); v.pr.Key == pr && v.pr.Group != "" {
				found = &v
			}
		}
	}
	if found == nil {
		return fmt.Errorf("%s/%s#%d is %w", pr.Owner, pr.Repo, pr.Number, ErrNotInInbox)
	}
	z.ActivityAt = found.activityAt
	if err := s.load(); err != nil {
		return err
	}
	r := s.record(pr, true)
	r.Snooze, r.Woke = z, nil
	s.publish()
	return s.save()
}

// Wake ends pr's snooze by hand: it goes back to its group with no woke mark.
// It returns the inbox from the last read of GitHub.
func (s *Service) Wake(ctx context.Context, pr paths.PR) (Inbox, error) {
	if err := s.endSnooze(pr); err != nil {
		return Inbox{}, err
	}
	return s.current(ctx)
}

func (s *Service) endSnooze(pr paths.PR) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	r := s.record(pr, false)
	if r == nil || r.Snooze == nil {
		return nil
	}
	r.Snooze = nil
	s.publish()
	return s.save()
}

// Close closes pr on GitHub: the write there is queued as the outbox entry
// id (see Queue) and sent after Close answers. pr must be in a group of the
// last read of GitHub (ErrNotInInbox) and GitHub must let the viewer close
// it, as that read says (ErrNotAllowed); else nothing is queued. A closed PR
// leaves
// the last read, here and on disk, so the inbox it returns no longer lists
// it, and its record (snooze, looked-at time) leaves the store as any PR's
// does once it is no longer open. Both are kept in memory for Reopen while
// the daemon runs.
func (s *Service) Close(ctx context.Context, pr paths.PR, id string) (Inbox, error) {
	s.mu.Lock()
	var found *github.InboxPR
	if s.last != nil {
		c, _ := LoadConfig(s.config)
		for _, p := range s.last.PRs {
			if v := build(p, s.last.Viewer.Login, "", c); v.pr.Key == pr && v.pr.Group != "" {
				found = &p
			}
		}
	}
	s.mu.Unlock()
	switch {
	case found == nil:
		return Inbox{}, fmt.Errorf("%s/%s#%d is %w", pr.Owner, pr.Repo, pr.Number, ErrNotInInbox)
	case !found.ViewerCanClose:
		return Inbox{}, fmt.Errorf("%s/%s#%d: %w", pr.Owner, pr.Repo, pr.Number, ErrNotAllowed)
	}
	if err := s.Queue(id, pr, outbox.Write{Kind: outbox.KindClose, Node: found.ID}); err != nil {
		return Inbox{}, err
	}
	s.mu.Lock()
	closed := closedPR{pr: *found, id: id}
	if s.load() == nil {
		if r := s.record(pr, false); r != nil {
			kept := *r
			closed.record = &kept
		}
	}
	s.closed[pr] = closed
	s.replace(func(prs []github.InboxPR) []github.InboxPR {
		return slices.DeleteFunc(prs, func(p github.InboxPR) bool { return paths.NewPR(p.Owner, p.Repo, p.Number) == pr })
	})
	s.mu.Unlock()
	return s.current(ctx)
}

// Reopen reopens on GitHub a PR Close closed (else ErrNotClosedHere), a
// write there queued as the outbox entry id after the close, and puts it
// back in the last read with its record.
func (s *Service) Reopen(ctx context.Context, pr paths.PR, id string) (Inbox, error) {
	s.mu.Lock()
	closed, ok := s.closed[pr]
	s.mu.Unlock()
	if !ok {
		return Inbox{}, fmt.Errorf("%s/%s#%d was %w", pr.Owner, pr.Repo, pr.Number, ErrNotClosedHere)
	}
	if err := s.Queue(id, pr, outbox.Write{Kind: outbox.KindReopen, Node: closed.pr.ID}); err != nil {
		return Inbox{}, err
	}
	s.mu.Lock()
	// A refusal of the close taken while the reopen was being queued put the
	// PR back already: it never closed.
	_, pending := s.closed[pr]
	s.reopening[pr] = reopening{closeID: closed.id, closeRefused: !pending}
	delete(s.closed, pr)
	s.replace(func(prs []github.InboxPR) []github.InboxPR {
		if slices.ContainsFunc(prs, func(p github.InboxPR) bool { return p.ID == closed.pr.ID }) {
			return prs
		}
		return append(prs, closed.pr)
	})
	var err error
	if closed.record != nil && s.load() == nil && s.record(pr, false) == nil {
		s.store.PRs = append(s.store.PRs, closed.record)
		err = s.save()
	}
	s.mu.Unlock()
	if err != nil {
		return Inbox{}, err
	}
	return s.current(ctx)
}

// maxRefused is how many refusals the inbox keeps for its pages.
const maxRefused = 20

// Refused takes back a close or reopen (kind) of pr that GitHub refused, the
// outbox entry id, with GitHub's message: a PR not closed comes back with
// its record, a PR not reopened leaves the inbox again and can be reopened
// once more. The inbox then lists the refusal (Inbox.Refused). A refusal
// already taken is ignored.
func (s *Service) Refused(pr paths.PR, id, kind, message string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if slices.ContainsFunc(s.refused, func(r Refusal) bool { return r.ID == id }) {
		return
	}
	switch kind {
	case outbox.KindClose:
		closed, ok := s.closed[pr]
		if !ok {
			// Reopened already (undone before GitHub answered): the PR is
			// in the inbox, and the reopen's refusal must leave it there.
			if r, ok := s.reopening[pr]; ok && r.closeID == id {
				r.closeRefused = true
				s.reopening[pr] = r
			}
			break
		}
		delete(s.closed, pr)
		s.replace(func(prs []github.InboxPR) []github.InboxPR {
			if slices.ContainsFunc(prs, func(p github.InboxPR) bool { return p.ID == closed.pr.ID }) {
				return prs
			}
			return append(prs, closed.pr)
		})
		if closed.record != nil && s.load() == nil && s.record(pr, false) == nil {
			s.store.PRs = append(s.store.PRs, closed.record)
			if err := s.save(); err != nil {
				log.Printf("inbox: close of %s/%s#%d refused: %v", pr.Owner, pr.Repo, pr.Number, err)
			}
		}
	case outbox.KindReopen:
		r := s.reopening[pr]
		delete(s.reopening, pr)
		if s.last == nil || r.closeRefused {
			break
		}
		i := slices.IndexFunc(s.last.PRs, func(p github.InboxPR) bool { return paths.NewPR(p.Owner, p.Repo, p.Number) == pr })
		if i < 0 {
			break
		}
		closed := closedPR{pr: s.last.PRs[i], id: r.closeID}
		if s.load() == nil {
			if r := s.record(pr, false); r != nil {
				kept := *r
				closed.record = &kept
			}
		}
		s.closed[pr] = closed
		s.replace(func(prs []github.InboxPR) []github.InboxPR {
			return slices.DeleteFunc(prs, func(p github.InboxPR) bool { return paths.NewPR(p.Owner, p.Repo, p.Number) == pr })
		})
	}
	s.refused = append(s.refused, Refusal{ID: id, PR: pr, Kind: kind, Error: message})
	if len(s.refused) > maxRefused {
		s.refused = s.refused[len(s.refused)-maxRefused:]
	}
	s.publish()
}

// seen is a read of one PR from GitHub, as the inbox lists it, at at; open
// is false for a PR closed or merged.
type seen struct {
	row  github.InboxPR
	open bool
	at   time.Time
}

// Saw takes a read of pr from GitHub outside the inbox's own (its page's,
// see prs.Stores.Saw), whose state is OPEN, CLOSED or MERGED, into the last
// read: a PR no longer open leaves it, an open one it lists takes the new
// row. A PR the last read does not list is not added, as only the inbox's
// search tells which PRs it lists. A read of GitHub that started before
// gets it too when it ends.
func (s *Service) Saw(pr paths.PR, row github.InboxPR, state string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := seen{row: row, open: state == "OPEN", at: s.Now()}
	s.seen[pr] = v
	if s.last == nil {
		return
	}
	if next, changed := v.apply(pr, s.last.PRs); changed {
		s.replace(func([]github.InboxPR) []github.InboxPR { return next })
	}
}

// withSeen applies to res, a read of GitHub that started at started, each
// read Saw took since, and forgets those from before. The caller holds s.mu.
func (s *Service) withSeen(res *github.Inbox, started time.Time) {
	for pr, v := range s.seen {
		if v.at.Before(started) {
			delete(s.seen, pr)
			continue
		}
		res.PRs, _ = v.apply(pr, res.PRs)
	}
}

// apply returns prs with v's read of pr in it, and whether that changed
// them. The row keeps the ID and ReviewRequested of the one it replaces,
// which only the inbox's search tells.
func (v seen) apply(pr paths.PR, prs []github.InboxPR) ([]github.InboxPR, bool) {
	i := slices.IndexFunc(prs, func(p github.InboxPR) bool { return paths.NewPR(p.Owner, p.Repo, p.Number) == pr })
	if i < 0 {
		return prs, false
	}
	if !v.open {
		return slices.Delete(slices.Clone(prs), i, i+1), true
	}
	row := v.row
	row.ID, row.ReviewRequested = prs[i].ID, prs[i].ReviewRequested
	if reflect.DeepEqual(row, prs[i]) {
		return prs, false
	}
	out := slices.Clone(prs)
	out[i] = row
	return out, true
}

// replace makes the last read one with edit's PRs, kept on disk too. The
// caller holds s.mu.
func (s *Service) replace(edit func([]github.InboxPR) []github.InboxPR) {
	if s.last == nil {
		return
	}
	next := *s.last
	next.PRs = edit(slices.Clone(next.PRs))
	s.last = &next
	s.publish()
	s.keep(next, s.lastAt)
}
