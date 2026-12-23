// Package outbox makes the daemon's writes to GitHub durable. A write is
// kept on disk before the route that asked for it answers, and a worker per
// PR sends that PR's writes in order, on the daemon's context rather than a
// request's, so a page that closes, or a daemon that stops and starts again,
// loses none.
//
// Every PR's writes are in one file (paths.Outbox): a start reads one file
// to resume them all, a write from the inbox needs no PR folder (the PR may
// never have been opened), and the file stays small because a write leaves
// it once it is done and the PR's snapshot was read again.
package outbox

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"regexp"
	"slices"
	"sync"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/atomicfile"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// The writes, by Kind, and the fields of Write each uses.
const (
	// A new review thread in the viewer's pending review, made on CommitOid:
	// Path, Line, Side, StartLine, StartSide, Body. Replies are the viewer's
	// replies to it: they wait with it, failed or dismissed as one, and once
	// GitHub has the thread each is a KindReply entry of its own after it.
	KindThread = "thread"
	// A reply to Thread in the viewer's pending review: CommitOid, Body.
	KindReply = "reply"
	// Thread resolved, or with Resolved false unresolved.
	KindResolve = "resolve"
	// Comment, one of the viewer's pending comments, deleted.
	KindDelete = "delete"
	// A comment on the PR's conversation, outside any review: Body.
	KindComment = "comment"
	// The viewer's review submitted with Event (APPROVE, REQUEST_CHANGES,
	// COMMENT) and Body: the pending one, else a new one on CommitOid.
	KindReview = "review"
	// The PR, by its node id Node, closed or reopened (the inbox's); with
	// Node empty (a close from the PR's page), looked up when sent.
	KindClose  = "close"
	KindReopen = "reopen"
	// The PR merged at CommitOid, its head: into its base branch's merge
	// queue when that has one, else at once with Method (MERGE, SQUASH,
	// REBASE; empty: the viewer's default for the repository).
	KindMerge = "merge"
)

// Kinds is every Kind.
var Kinds = []string{KindThread, KindReply, KindResolve, KindDelete, KindComment, KindReview, KindClose, KindReopen, KindMerge}

// The states of an entry, in the order it goes through them.
const (
	// Waiting for its turn, or for the next try after GitHub could not be
	// reached (Error says why).
	StatePending = "pending"
	// Being sent now.
	StateSending = "sending"
	// GitHub took it; it leaves once the PR's snapshot was read again.
	StateDone = "done"
	// GitHub refused it, or it may have been sent when the daemon stopped:
	// Error says which. It stays until dismissed, or sent again by Retry.
	StateFailed = "failed"
)

// States is every state.
var States = []string{StatePending, StateSending, StateDone, StateFailed}

// MaybeSent is the Error of an entry the daemon was sending when it stopped:
// it is never sent again by itself, since GitHub may have it already.
const MaybeSent = "the daemon stopped while sending this, so it may have been sent; check GitHub"

// HeldReview is the Error of a review submission queued after a write to
// the pending review that failed: submitted, the review would lack it.
const HeldReview = "a comment for this review failed: retry or dismiss it, then submit again"

// notSent matches gh's messages for failures that come before GitHub has
// the write (no connection made, or a rate limit), the only ones it is sent
// again after: after any other, GitHub may have made it.
var notSent = regexp.MustCompile(`error connecting to|dial tcp|no such host|connection refused|proxyconnect|TLS handshake|rate limit`)

// serverError is gh's message for a failure on GitHub's side, which may
// come after it made the write, whatever else the message says.
var serverError = regexp.MustCompile(`HTTP 5\d\d`)

// MaxAttempts is how many times an entry is sent while GitHub cannot be
// reached before it fails.
const MaxAttempts = 8

// SendTimeout bounds one sending: gh has no network timeout of its own.
const SendTimeout = 2 * time.Minute

// keepSent is how many ids of entries done and gone the outbox remembers,
// so an id sent again after its entry left is still one write.
const keepSent = 1000

var (
	// ErrBadWrite: an id that is not 1 to 100 letters, digits, '-' or '_',
	// or a write of no known kind.
	ErrBadWrite = errors.New("bad write")
	// ErrNoEntry: no entry of the PR has the id.
	ErrNoEntry = errors.New("no such write in the outbox")
	// ErrNotFailed: only a failed entry can be dismissed or retried.
	ErrNotFailed = errors.New("the write has not failed")
)

var idPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,100}$`)

// Write is one write to GitHub. Kind says which, and which of the other
// fields it uses (see the Kind constants).
type Write struct {
	Kind      string   `json:"kind"`
	CommitOid string   `json:"commitOid,omitempty"`
	Path      string   `json:"path,omitempty"`
	Line      int      `json:"line,omitempty"`
	Side      string   `json:"side,omitempty"`
	StartLine *int     `json:"startLine,omitempty"`
	StartSide *string  `json:"startSide,omitempty"`
	Thread    string   `json:"thread,omitempty"`
	Comment   string   `json:"comment,omitempty"`
	Resolved  bool     `json:"resolved,omitempty"`
	Body      string   `json:"body,omitempty"`
	Replies   []string `json:"replies,omitempty"`
	Event     string   `json:"event,omitempty"`
	Node      string   `json:"node,omitempty"`
	Method    string   `json:"method,omitempty"`
}

// Made is what a write made on GitHub, by node id: the comment of a thread
// or reply, and the thread of a thread.
type Made struct{ Thread, Comment string }

// Entry is a write in the outbox. ID is the client's: the same id added
// twice is one entry; the nth reply of a thread is "<the thread's id>-<n>".
// Result is the node id of the comment a thread or reply made, once done, so
// a page tells it in the PR's snapshot; a thread done has its own node id in
// Thread. At is when it was added (RFC 3339).
type Entry struct {
	ID string   `json:"id"`
	PR paths.PR `json:"pr"`
	Write
	State    string `json:"state"`
	Error    string `json:"error,omitempty"`
	Result   string `json:"result,omitempty"`
	At       string `json:"at"`
	Attempts int    `json:"attempts,omitempty"`
}

// View is one PR's entries, in the order they are sent, at Seq: the
// outbox's count of changes, which only grows (it is kept on disk), so a
// page keeps the newest view whichever way it came.
type View struct {
	Seq     int     `json:"seq"`
	Entries []Entry `json:"entries"`
}

// file is the outbox as kept on disk. Sent holds the ids of entries done
// and gone, the newest last.
type file struct {
	Seq     int      `json:"seq"`
	Entries []Entry  `json:"entries"`
	Sent    []string `json:"sent"`
}

// Outbox is the daemon's queue of writes to GitHub. Set its hooks before
// Start.
type Outbox struct {
	path string
	ctx  context.Context

	// Run sends one write to GitHub (Send); tests replace it.
	Run func(ctx context.Context, pr paths.PR, w Write) (Made, error)
	// Changed, when set, gets the PR's view after each change, in the
	// order of the changes (the outbox's lock is held).
	Changed func(pr paths.PR, v View)
	// Refresh, when set, reads the PR's snapshot from GitHub again and
	// sends it to its pages; it runs once a PR's queue is empty with
	// entries done, before they leave, so a page never misses them.
	Refresh func(ctx context.Context, pr paths.PR)
	// Backoff is the wait before the next try of an entry GitHub could not
	// be reached for, after attempt tries.
	Backoff func(attempt int) time.Duration
	// Now is the clock; tests replace it.
	Now func() time.Time

	mu      sync.Mutex
	f       file
	running map[paths.PR]bool
	workers sync.WaitGroup
}

// Open reads the outbox kept in path (paths.Outbox). An entry that was
// being sent when the daemon stopped fails with MaybeSent. Sending ends
// with ctx; Start begins it.
func Open(ctx context.Context, path string) (*Outbox, error) {
	o := &Outbox{path: path, ctx: ctx, Run: Send, Backoff: backoff, Now: time.Now, running: map[paths.PR]bool{}}
	data, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
	case err != nil:
		return nil, fmt.Errorf("outbox: %w", err)
	default:
		if err := json.Unmarshal(data, &o.f); err != nil {
			return nil, fmt.Errorf("outbox: %s: %w", path, err)
		}
	}
	stopped := false
	for i := range o.f.Entries {
		if e := &o.f.Entries[i]; e.State == StateSending {
			e.State, e.Error = StateFailed, MaybeSent
			stopped = true
		}
	}
	if stopped {
		o.f.Seq++
		if err := o.save(); err != nil {
			return nil, err
		}
	}
	return o, nil
}

// Start sends the pending entries left from before.
func (o *Outbox) Start() {
	o.mu.Lock()
	defer o.mu.Unlock()
	for _, e := range o.f.Entries {
		if e.State == StatePending {
			o.kick(e.PR)
		}
	}
}

// Wait waits for the workers, which end with the context given to Open.
func (o *Outbox) Wait() { o.workers.Wait() }

func backoff(attempt int) time.Duration {
	return min(time.Second<<max(attempt-1, 0), time.Minute)
}

// Add keeps w on disk as the entry id of pr and has it sent after the
// entries of pr before it. An id the outbox has, or had, adds nothing.
// It returns pr's view.
func (o *Outbox) Add(id string, pr paths.PR, w Write) (View, error) {
	if !idPattern.MatchString(id) {
		return View{}, fmt.Errorf("%w: the id %q is not 1 to 100 letters, digits, '-' or '_'", ErrBadWrite, id)
	}
	if !slices.Contains(Kinds, w.Kind) {
		return View{}, fmt.Errorf("%w: no write is of kind %q", ErrBadWrite, w.Kind)
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if slices.Contains(o.f.Sent, id) || slices.ContainsFunc(o.f.Entries, func(e Entry) bool { return e.ID == id }) {
		return o.view(pr), nil
	}
	o.f.Entries = append(o.f.Entries, Entry{ID: id, PR: pr, Write: w, State: StatePending, At: o.Now().UTC().Format(time.RFC3339)})
	if err := o.commit(pr); err != nil {
		o.f.Entries = o.f.Entries[:len(o.f.Entries)-1]
		return View{}, err
	}
	o.kick(pr)
	return o.view(pr), nil
}

// View is pr's entries.
func (o *Outbox) View(pr paths.PR) View {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.view(pr)
}

// Dismiss drops pr's failed entry id.
func (o *Outbox) Dismiss(pr paths.PR, id string) (View, error) {
	return o.failed(pr, id, func(i int) {
		o.f.Entries = slices.Delete(o.f.Entries, i, i+1)
	})
}

// Retry sends pr's failed entry id again, in its place.
func (o *Outbox) Retry(pr paths.PR, id string) (View, error) {
	return o.failed(pr, id, func(i int) {
		e := &o.f.Entries[i]
		e.State, e.Error, e.Attempts = StatePending, "", 0
		o.kick(pr)
	})
}

// failed runs change on the index of pr's failed entry id and keeps it.
func (o *Outbox) failed(pr paths.PR, id string, change func(i int)) (View, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	i := slices.IndexFunc(o.f.Entries, func(e Entry) bool { return e.ID == id && e.PR == pr })
	if i < 0 {
		return View{}, fmt.Errorf("%w: %s", ErrNoEntry, id)
	}
	if o.f.Entries[i].State != StateFailed {
		return View{}, fmt.Errorf("%w: %s is %s", ErrNotFailed, id, o.f.Entries[i].State)
	}
	before := slices.Clone(o.f.Entries)
	change(i)
	if err := o.commit(pr); err != nil {
		o.f.Entries = before
		return View{}, err
	}
	return o.view(pr), nil
}

// view is pr's entries; the caller holds o.mu.
func (o *Outbox) view(pr paths.PR) View {
	entries := []Entry{}
	for _, e := range o.f.Entries {
		if e.PR == pr {
			entries = append(entries, e)
		}
	}
	return View{Seq: o.f.Seq, Entries: entries}
}

// commit counts a change of pr's entries, keeps the outbox on disk and
// tells Changed; the caller holds o.mu.
func (o *Outbox) commit(pr paths.PR) error {
	o.f.Seq++
	if err := o.save(); err != nil {
		return err
	}
	if o.Changed != nil {
		o.Changed(pr, o.view(pr))
	}
	return nil
}

func (o *Outbox) save() error {
	data, err := json.Marshal(o.f)
	if err != nil {
		return err
	}
	if err := atomicfile.Write(o.path, data); err != nil {
		return fmt.Errorf("outbox: %w", err)
	}
	return nil
}

// kick starts pr's worker unless it runs; the caller holds o.mu.
func (o *Outbox) kick(pr paths.PR) {
	if o.running[pr] {
		return
	}
	o.running[pr] = true
	o.workers.Add(1)
	go o.work(pr)
}

// work sends pr's pending entries in order until none is left, then has
// the PR read again and drops those done.
func (o *Outbox) work(pr paths.PR) {
	defer o.workers.Done()
	for {
		if o.ctx.Err() != nil {
			// Stopping: what is pending stays so, for the next start.
			return
		}
		o.mu.Lock()
		i := slices.IndexFunc(o.f.Entries, func(e Entry) bool { return e.PR == pr && e.State == StatePending })
		if i < 0 {
			if !o.finish(pr) {
				delete(o.running, pr)
				o.mu.Unlock()
				return
			}
			continue
		}
		e := &o.f.Entries[i]
		if e.Kind == KindReview && slices.ContainsFunc(o.f.Entries[:i], func(f Entry) bool {
			return f.PR == pr && f.State == StateFailed && (f.Kind == KindThread || f.Kind == KindReply)
		}) {
			e.State, e.Error = StateFailed, HeldReview
			if err := o.commit(pr); err != nil {
				log.Printf("outbox %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
			}
			o.mu.Unlock()
			continue
		}
		id, w, attempt := e.ID, e.Write, e.Attempts+1
		e.State, e.Error = StateSending, ""
		if err := o.commit(pr); err != nil {
			// Not marked as being sent on disk, so not sent: a start after a
			// crash would send it again.
			e.State, e.Error = StateFailed, err.Error()
			o.mu.Unlock()
			continue
		}
		o.mu.Unlock()

		ctx, cancel := context.WithTimeout(o.ctx, SendTimeout)
		made, err := o.Run(ctx, pr, w)
		timedOut := ctx.Err() != nil
		cancel()
		if err != nil && o.ctx.Err() != nil {
			// The daemon is stopping: the entry stays as being sent, and the
			// next start fails it with MaybeSent.
			return
		}

		o.mu.Lock()
		i = slices.IndexFunc(o.f.Entries, func(e Entry) bool { return e.ID == id })
		e = &o.f.Entries[i]
		retry := false
		switch {
		case err == nil:
			e.State, e.Result = StateDone, made.Comment
			if w.Kind == KindThread {
				e.Thread, e.Replies = made.Thread, nil
				replies := make([]Entry, len(w.Replies))
				for n, body := range w.Replies {
					replies[n] = Entry{
						ID: fmt.Sprintf("%s-%d", id, n+1), PR: pr, State: StatePending, At: e.At,
						Write: Write{Kind: KindReply, CommitOid: w.CommitOid, Thread: made.Thread, Body: body},
					}
				}
				o.f.Entries = slices.Insert(o.f.Entries, i+1, replies...)
			}
		case errors.Is(err, github.ErrRefused) || !errors.Is(err, github.ErrUnavailable):
			e.State, e.Error, e.Attempts = StateFailed, err.Error(), attempt
		case timedOut || serverError.MatchString(err.Error()) || !notSent.MatchString(err.Error()):
			// GitHub may have made the write: sent again, it could be twice.
			e.State, e.Error, e.Attempts = StateFailed, fmt.Sprintf("%v: it may have been sent; check GitHub", err), attempt
		case attempt < MaxAttempts:
			e.State, e.Error, e.Attempts = StatePending, err.Error(), attempt
			retry = true
		default:
			e.State, e.Error, e.Attempts = StateFailed, err.Error(), attempt
		}
		if err != nil {
			log.Printf("outbox %s/%s#%d %s %s: %v", pr.Owner, pr.Repo, pr.Number, w.Kind, id, err)
		}
		if err := o.commit(pr); err != nil {
			log.Printf("outbox %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
		}
		o.mu.Unlock()
		if retry {
			select {
			case <-o.ctx.Done():
				return
			case <-time.After(o.Backoff(attempt)):
			}
		}
	}
}

// finish handles pr's entries done once none is pending: it has the PR read
// again when a page could show them (all but close and reopen), then drops
// them. It reports whether it did anything, with o.mu held again; else it
// returns with o.mu still held, having done nothing.
func (o *Outbox) finish(pr paths.PR) bool {
	done := func(e Entry) bool { return e.PR == pr && e.State == StateDone }
	if !slices.ContainsFunc(o.f.Entries, done) {
		return false
	}
	shown := slices.ContainsFunc(o.f.Entries, func(e Entry) bool {
		return done(e) && e.Kind != KindClose && e.Kind != KindReopen
	})
	o.mu.Unlock()
	if shown && o.Refresh != nil {
		o.Refresh(o.ctx, pr)
	}
	o.mu.Lock()
	before, sent := o.f.Entries, o.f.Sent
	for _, e := range o.f.Entries {
		if done(e) {
			o.f.Sent = append(o.f.Sent, e.ID)
		}
	}
	o.f.Sent = o.f.Sent[max(len(o.f.Sent)-keepSent, 0):]
	o.f.Entries = slices.DeleteFunc(slices.Clone(o.f.Entries), done)
	if err := o.commit(pr); err != nil {
		log.Printf("outbox %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
		o.f.Entries, o.f.Sent = before, sent
	}
	o.mu.Unlock()
	return true
}

// Send sends w, a write to pr, through gh.
func Send(ctx context.Context, pr paths.PR, w Write) (Made, error) {
	switch w.Kind {
	case KindThread, KindReply:
		review, err := github.PendingReview(ctx, pr, w.CommitOid)
		if err != nil {
			return Made{}, err
		}
		if w.Kind == KindReply {
			comment, err := github.AddReply(ctx, review, w.Thread, w.Body)
			return Made{Comment: comment}, err
		}
		thread, comment, err := github.AddThread(ctx, review, github.ThreadInput{
			Path: w.Path, Line: w.Line, Side: w.Side,
			StartLine: w.StartLine, StartSide: w.StartSide, Body: w.Body,
		})
		return Made{Thread: thread, Comment: comment}, err
	case KindResolve:
		return Made{}, github.ResolveThread(ctx, w.Thread, w.Resolved)
	case KindDelete:
		return Made{}, github.DeleteComment(ctx, w.Comment)
	case KindComment:
		comment, err := github.AddComment(ctx, pr, w.Body)
		return Made{Comment: comment}, err
	case KindReview:
		return Made{}, github.SubmitReview(ctx, pr, w.CommitOid, w.Event, w.Body)
	case KindClose, KindReopen:
		node := w.Node
		if node == "" {
			var err error
			if node, err = github.NodeID(ctx, pr); err != nil {
				return Made{}, err
			}
		}
		return Made{}, github.SetClosed(ctx, node, w.Kind == KindClose)
	case KindMerge:
		return Made{}, github.Merge(ctx, pr, w.CommitOid, w.Method)
	}
	return Made{}, fmt.Errorf("%w: no write is of kind %q", ErrBadWrite, w.Kind)
}
