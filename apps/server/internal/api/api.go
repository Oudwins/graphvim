// Package api exposes the HTTP API: the live PR review endpoints (the SSE
// events stream plus every thread, comment, review and attachment mutation
// the page can trigger) in this file, and the document routes in docs.go.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/httpd"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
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
	mux.HandleFunc("POST /api/pr/{owner}/{repo}/{number}/attachments", h.attach)
	registerDocs(mux, h)
	registerInbox(mux, h)
	registerConfig(mux, h)
	registerChat(mux, h)
	registerView(mux, h)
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

// badInput is a mutation refusing its input, answered 400; any other failure
// of a mutation is gh's or GitHub's, answered 502.
type badInput string

func (e badInput) Error() string { return string(e) }

// mutate decodes the request body, runs fn, answers 204 and then refreshes
// the PR (see watch.Manager.RefreshLater), which pushes the updated snapshot to every open
// page as a "snapshot" event.
func mutate[T any](h *handlers, w http.ResponseWriter, r *http.Request, fn func(ctx context.Context, pr github.PR, in T) error) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	var in T
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if err := fn(r.Context(), pr, in); err != nil {
		if gaveUp(r) {
			return
		}
		log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
		status := http.StatusBadGateway
		if errors.As(err, new(badInput)) {
			status = http.StatusBadRequest
		}
		http.Error(w, err.Error(), status)
		return
	}
	w.WriteHeader(http.StatusNoContent)
	h.d.Watch.RefreshLater(pr)
}

type AddThreadInput struct {
	CommitOid string  `json:"commitOid"`
	Path      string  `json:"path"`
	Line      int     `json:"line"`
	Side      string  `json:"side"`
	StartLine *int    `json:"startLine"`
	StartSide *string `json:"startSide"`
	Body      string  `json:"body"`
}

func (h *handlers) addThread(w http.ResponseWriter, r *http.Request) {
	mutate(h, w, r, func(ctx context.Context, pr github.PR, in AddThreadInput) error {
		// An escaped path (see git.EscapePath) is not the file's name on
		// GitHub, so it is never sent there.
		if git.RealPath(in.Path) != in.Path {
			return badInput(fmt.Sprintf("cannot comment on %s: the name is shown escaped (it holds bytes that are not UTF-8, or a backslash before an x or another backslash), and graphvim does not send escaped names to GitHub", in.Path))
		}
		reviewID, err := github.PendingReview(ctx, pr, in.CommitOid)
		if err != nil {
			return err
		}
		return github.AddThread(ctx, reviewID, github.ThreadInput{
			Path: in.Path, Line: in.Line, Side: in.Side,
			StartLine: in.StartLine, StartSide: in.StartSide, Body: in.Body,
		})
	})
}

type AddReplyInput struct {
	CommitOid string `json:"commitOid"`
	Body      string `json:"body"`
}

func (h *handlers) addReply(w http.ResponseWriter, r *http.Request) {
	threadID := r.PathValue("thread")
	mutate(h, w, r, func(ctx context.Context, pr github.PR, in AddReplyInput) error {
		reviewID, err := github.PendingReview(ctx, pr, in.CommitOid)
		if err != nil {
			return err
		}
		return github.AddReply(ctx, reviewID, threadID, in.Body)
	})
}

type ResolveThreadInput struct {
	Resolved bool `json:"resolved"`
}

func (h *handlers) resolveThread(w http.ResponseWriter, r *http.Request) {
	threadID := r.PathValue("thread")
	mutate(h, w, r, func(ctx context.Context, _ github.PR, in ResolveThreadInput) error {
		return github.ResolveThread(ctx, threadID, in.Resolved)
	})
}

func (h *handlers) deleteComment(w http.ResponseWriter, r *http.Request) {
	commentID := r.PathValue("comment")
	mutate(h, w, r, func(ctx context.Context, _ github.PR, _ struct{}) error {
		return github.DeleteComment(ctx, commentID)
	})
}

type AddCommentInput struct {
	Body string `json:"body"`
}

func (h *handlers) addComment(w http.ResponseWriter, r *http.Request) {
	mutate(h, w, r, func(ctx context.Context, pr github.PR, in AddCommentInput) error {
		return github.AddComment(ctx, pr, in.Body)
	})
}

type SubmitReviewInput struct {
	CommitOid string `json:"commitOid"`
	Event     string `json:"event"`
	Body      string `json:"body"`
}

// submitReview answers at once and submits in the background so the review
// goes through even if the page closes straight away.
func (h *handlers) submitReview(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	var in SubmitReviewInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusAccepted)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		if err := github.SubmitReview(ctx, pr, in.CommitOid, in.Event, in.Body); err != nil {
			log.Printf("submit review %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
			msg, _ := json.Marshal(err.Error())
			h.d.Watch.Broadcast(pr, watch.Event{Name: "failure", Data: msg})
			return
		}
		h.d.Watch.RefreshLater(pr)
	}()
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
