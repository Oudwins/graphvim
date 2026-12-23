// Package api exposes the HTTP API: the live PR review endpoints (the SSE
// events stream plus every thread, comment, review and attachment write the
// page can make, the GitHub writes through the outbox) in this file, and the
// document routes in docs.go.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"slices"
	"strconv"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/httpd"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/outbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/watch"
)

// Registry tells api whether a PR has a document and is safe to serve.
// prs.Stores satisfies it.
type Registry interface {
	Has(pr github.PR) bool
}

// Deps carries the runtime pieces api handlers call out to.
type Deps struct {
	Watch    *watch.Manager
	Registry Registry
	PRs      *prs.Stores
	Inbox    *inbox.Service
	Agents   *agents.Manager
	Outbox   *outbox.Outbox
	Version  string
}

// Register wires the live-review routes onto mux.
func Register(mux *http.ServeMux, d Deps) {
	h := &handlers{d: d}
	mux.HandleFunc("GET /api/pr/{owner}/{repo}/{number}/events", h.events)
	mux.HandleFunc("POST /api/pr/{owner}/{repo}/{number}/threads", h.addThread)
	mux.HandleFunc("POST /api/pr/{owner}/{repo}/{number}/threads/{thread}/replies", h.addReply)
	mux.HandleFunc("POST /api/pr/{owner}/{repo}/{number}/threads/{thread}/resolve", h.resolveThread)
	mux.HandleFunc("DELETE /api/pr/{owner}/{repo}/{number}/comments/{comment}", h.deleteComment)
	mux.HandleFunc("POST /api/pr/{owner}/{repo}/{number}/review", h.submitReview)
	mux.HandleFunc("POST /api/pr/{owner}/{repo}/{number}/comments", h.addComment)
	mux.HandleFunc("POST /api/pr/{owner}/{repo}/{number}/merge", h.merge)
	mux.HandleFunc("PUT /api/pr/{owner}/{repo}/{number}/closed", h.closePR)
	mux.HandleFunc("POST /api/pr/{owner}/{repo}/{number}/attachments", h.attach)
	mux.HandleFunc("DELETE /api/pr/{owner}/{repo}/{number}/outbox/{id}", h.dismissWrite)
	mux.HandleFunc("POST /api/pr/{owner}/{repo}/{number}/outbox/{id}/retry", h.retryWrite)
	registerDocs(mux, h)
	registerInbox(mux, h)
	registerConfig(mux, h)
	registerChat(mux, h)
	registerView(mux, h)
	registerMedia(mux, h)
}

type handlers struct {
	d Deps
}

var segment = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)

// parsePR reads and checks the PR coordinates in the path, as the PR's
// one key whatever the letter case (see paths.NewPR).
func parsePR(w http.ResponseWriter, r *http.Request) (github.PR, bool) {
	owner := r.PathValue("owner")
	repo := r.PathValue("repo")
	number, err := strconv.Atoi(r.PathValue("number"))
	if !segment.MatchString(owner) || !segment.MatchString(repo) || owner == "." || owner == ".." || repo == "." || repo == ".." || err != nil || number <= 0 {
		http.Error(w, "bad pull request", http.StatusBadRequest)
		return github.PR{}, false
	}
	return paths.NewPR(owner, repo, number), true
}

// pr is parsePR plus a 404 for PRs that have not been prepared.
func (h *handlers) pr(w http.ResponseWriter, r *http.Request) (github.PR, bool) {
	pr, ok := parsePR(w, r)
	if !ok {
		return pr, false
	}
	if h.d.Registry != nil && !h.d.Registry.Has(pr) {
		http.Error(w, "unknown pull request", http.StatusNotFound)
		return github.PR{}, false
	}
	return pr, true
}

func (h *handlers) events(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	sub, cancel := h.d.Watch.Subscribe(pr)
	defer cancel()
	// The open page keeps the PR's store open for the refreshes it causes.
	defer h.d.PRs.Hold(pr)()
	// A stream opens when the page shows the PR (it closes while the browser
	// tab is hidden): the inbox counts that as looking at it.
	if err := h.d.Inbox.Look(pr); err != nil {
		log.Printf("look at %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
	}
	sse, ok := httpd.OpenSSE(w)
	if !ok {
		return
	}
	h.d.Watch.RefreshLater(pr)
	// Every change after it comes as a "checkout" event (see
	// AnnounceCheckout).
	sse.Send("checkout", checkoutEvent(h.d.PRs.Checkout(pr)))
	// The PR's writes to GitHub not yet in its snapshot, sent or failed;
	// "outbox" events follow each change (see outbox.Outbox.Changed).
	if data, err := json.Marshal(h.d.Outbox.View(pr)); err == nil {
		sse.Send("outbox", data)
	}
	for {
		select {
		case <-r.Context().Done():
			return
		case <-sub.Ready():
			for _, e := range sub.Take() {
				sse.Send(e.Name, e.Data)
			}
		}
	}
}

// StartOutbox wires the outbox to the pages and the inbox, and starts
// sending the writes left from before: each change of a PR's writes goes to
// its open pages as an "outbox" event, the PR is read again once its writes
// are sent (so the snapshot shows them before they leave), and the inbox's
// close and reopen are queued in it.
func StartOutbox(d Deps) {
	d.Outbox.Changed = func(pr github.PR, v outbox.View) {
		data, err := json.Marshal(v)
		if err != nil {
			log.Printf("outbox %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
			return
		}
		d.Watch.Broadcast(pr, watch.Event{Name: "outbox", Data: data})
		// The inbox moved a closed or reopened PR before GitHub answered: a
		// refusal moves it back. Not under the outbox's lock.
		if d.Inbox == nil {
			return
		}
		for _, e := range v.Entries {
			if (e.Kind == outbox.KindClose || e.Kind == outbox.KindReopen) && e.State == outbox.StateFailed {
				go d.Inbox.Refused(pr, e.ID, e.Kind, e.Error)
			}
		}
	}
	d.Outbox.Refresh = func(ctx context.Context, pr github.PR) {
		refresh, cancel := context.WithTimeout(ctx, watch.RefreshTimeout)
		defer cancel()
		d.Watch.Refresh(refresh, pr)
		// A review sent moves the PR between the inbox's sections, and a merge
		// takes it out: the inbox reads GitHub again now, so a page waiting on
		// it hears at once.
		reviewed := func(e outbox.Entry) bool {
			return (e.Kind == outbox.KindReview || e.Kind == outbox.KindMerge) && e.State == outbox.StateDone
		}
		if d.Inbox != nil && slices.ContainsFunc(d.Outbox.View(pr).Entries, reviewed) {
			if _, err := d.Inbox.Read(ctx, true); err != nil {
				log.Printf("inbox after review of %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
			}
		}
	}
	if d.Inbox != nil {
		d.Inbox.Queue = func(id string, pr github.PR, w outbox.Write) error {
			_, err := d.Outbox.Add(id, pr, w)
			return err
		}
	}
	d.Outbox.Start()
}

// badInput is a write refusing its input, answered 400.
type badInput string

func (e badInput) Error() string { return string(e) }

// queue decodes the request body, makes the write to GitHub it asks for
// (write answers the client's id for it, or a badInput for a body it
// refuses), keeps the write in the outbox and answers 202 with the PR's
// outbox. The write is sent after, on the daemon's context (see
// outbox.Outbox), and every open page hears of it in "outbox" events: sent,
// refused, and gone once the refreshed snapshot shows it.
func queue[T any](h *handlers, w http.ResponseWriter, r *http.Request, write func(in T) (string, outbox.Write, error)) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	var in T
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	id, out, err := write(in)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	h.add(w, pr, id, out)
}

// add keeps write in the outbox as the entry id of pr and answers 202 with
// the PR's outbox: 400 for a bad id, 500 when the outbox cannot be written.
func (h *handlers) add(w http.ResponseWriter, pr github.PR, id string, write outbox.Write) {
	view, err := h.d.Outbox.Add(id, pr, write)
	switch {
	case errors.Is(err, outbox.ErrBadWrite):
		http.Error(w, err.Error(), http.StatusBadRequest)
	case err != nil:
		http.Error(w, err.Error(), http.StatusInternalServerError)
	default:
		writeJSON(w, http.StatusAccepted, view)
	}
}

// AddThreadInput is the body of POST .../threads. ID, like the id of every
// write's body, is the client's for the outbox entry (see outbox.Entry).
// Replies are the viewer's replies to the thread, sent after it.
type AddThreadInput struct {
	ID        string   `json:"id"`
	CommitOid string   `json:"commitOid"`
	Path      string   `json:"path"`
	Line      int      `json:"line"`
	Side      string   `json:"side"`
	StartLine *int     `json:"startLine,omitempty"`
	StartSide *string  `json:"startSide,omitempty"`
	Body      string   `json:"body"`
	Replies   []string `json:"replies,omitempty"`
}

func (h *handlers) addThread(w http.ResponseWriter, r *http.Request) {
	queue(h, w, r, func(in AddThreadInput) (string, outbox.Write, error) {
		// An escaped path (see git.EscapePath) is not the file's name on
		// GitHub, so it is never sent there.
		if git.RealPath(in.Path) != in.Path {
			return "", outbox.Write{}, badInput(fmt.Sprintf("cannot comment on %s: the name is shown escaped (it holds bytes that are not UTF-8, or a backslash before an x or another backslash), and graphvim does not send escaped names to GitHub", in.Path))
		}
		return in.ID, outbox.Write{
			Kind: outbox.KindThread, CommitOid: in.CommitOid,
			Path: in.Path, Line: in.Line, Side: in.Side,
			StartLine: in.StartLine, StartSide: in.StartSide, Body: in.Body, Replies: in.Replies,
		}, nil
	})
}

type AddReplyInput struct {
	ID        string `json:"id"`
	CommitOid string `json:"commitOid"`
	Body      string `json:"body"`
}

func (h *handlers) addReply(w http.ResponseWriter, r *http.Request) {
	queue(h, w, r, func(in AddReplyInput) (string, outbox.Write, error) {
		return in.ID, outbox.Write{Kind: outbox.KindReply, CommitOid: in.CommitOid, Thread: r.PathValue("thread"), Body: in.Body}, nil
	})
}

type ResolveThreadInput struct {
	ID       string `json:"id"`
	Resolved bool   `json:"resolved"`
}

func (h *handlers) resolveThread(w http.ResponseWriter, r *http.Request) {
	queue(h, w, r, func(in ResolveThreadInput) (string, outbox.Write, error) {
		return in.ID, outbox.Write{Kind: outbox.KindResolve, Thread: r.PathValue("thread"), Resolved: in.Resolved}, nil
	})
}

// DeleteCommentInput is the body of DELETE .../comments/{comment}.
type DeleteCommentInput struct {
	ID string `json:"id"`
}

func (h *handlers) deleteComment(w http.ResponseWriter, r *http.Request) {
	queue(h, w, r, func(in DeleteCommentInput) (string, outbox.Write, error) {
		return in.ID, outbox.Write{Kind: outbox.KindDelete, Comment: r.PathValue("comment")}, nil
	})
}

type AddCommentInput struct {
	ID   string `json:"id"`
	Body string `json:"body"`
}

func (h *handlers) addComment(w http.ResponseWriter, r *http.Request) {
	queue(h, w, r, func(in AddCommentInput) (string, outbox.Write, error) {
		return in.ID, outbox.Write{Kind: outbox.KindComment, Body: in.Body}, nil
	})
}

type SubmitReviewInput struct {
	ID        string `json:"id"`
	CommitOid string `json:"commitOid"`
	Event     string `json:"event"`
	Body      string `json:"body"`
}

func (h *handlers) submitReview(w http.ResponseWriter, r *http.Request) {
	queue(h, w, r, func(in SubmitReviewInput) (string, outbox.Write, error) {
		return in.ID, outbox.Write{Kind: outbox.KindReview, CommitOid: in.CommitOid, Event: in.Event, Body: in.Body}, nil
	})
}

// MergeInput is the body of POST .../merge: the head commit the page shows,
// which GitHub refuses to merge once the PR has moved on, and the method
// (empty: the viewer's default). A base branch with a merge queue takes the
// PR into the queue, whatever the method.
type MergeInput struct {
	ID        string `json:"id"`
	CommitOid string `json:"commitOid"`
	Method    string `json:"method,omitempty"`
}

func (h *handlers) merge(w http.ResponseWriter, r *http.Request) {
	queue(h, w, r, func(in MergeInput) (string, outbox.Write, error) {
		return in.ID, outbox.Write{Kind: outbox.KindMerge, CommitOid: in.CommitOid, Method: in.Method}, nil
	})
}

// closePR closes the PR on GitHub from its page, whether or not the inbox
// lists it (the inbox's own close is POST .../close, see setClosed). The
// body is a CloseInput.
func (h *handlers) closePR(w http.ResponseWriter, r *http.Request) {
	queue(h, w, r, func(in CloseInput) (string, outbox.Write, error) {
		return in.ID, outbox.Write{Kind: outbox.KindClose}, nil
	})
}

// dismissWrite drops a failed write from the PR's outbox, and retryWrite
// sends it again; both answer 200 with the PR's outbox, 404 for a write the
// PR's outbox does not have, 409 for one that has not failed.
func (h *handlers) dismissWrite(w http.ResponseWriter, r *http.Request) {
	h.failedWrite(w, r, h.d.Outbox.Dismiss)
}

func (h *handlers) retryWrite(w http.ResponseWriter, r *http.Request) {
	h.failedWrite(w, r, h.d.Outbox.Retry)
}

func (h *handlers) failedWrite(w http.ResponseWriter, r *http.Request, change func(github.PR, string) (outbox.View, error)) {
	pr, ok := parsePR(w, r)
	if !ok {
		return
	}
	view, err := change(pr, r.PathValue("id"))
	switch {
	case errors.Is(err, outbox.ErrNoEntry):
		http.Error(w, err.Error(), http.StatusNotFound)
	case errors.Is(err, outbox.ErrNotFailed):
		http.Error(w, err.Error(), http.StatusConflict)
	case err != nil:
		http.Error(w, err.Error(), http.StatusInternalServerError)
	default:
		writeJSON(w, http.StatusOK, view)
	}
}

func (h *handlers) attach(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	out, err := github.Attach(r.Context(), pr, r.URL.Query().Get("name"), r.Header.Get("Content-Type"), r.Body)
	if err != nil {
		if gaveUp(r) {
			return
		}
		log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(out)
}
