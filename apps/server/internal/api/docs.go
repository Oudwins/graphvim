package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"path/filepath"
	"strconv"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/watch"
)

const prPath = "/api/pr/{owner}/{repo}/{number}"

func registerDocs(mux *http.ServeMux, h *handlers) {
	mux.HandleFunc("GET /api/health", h.health)
	mux.HandleFunc("GET /api/prs", h.listPRs)
	mux.HandleFunc("POST "+prPath+"/prepare", h.prepare)
	mux.HandleFunc("GET "+prPath+"/doc", h.getDoc)
	mux.HandleFunc("PUT "+prPath+"/tabs/{tab}", h.putTab)
	mux.HandleFunc("DELETE "+prPath+"/tabs/{tab}", h.removeTab)
	mux.HandleFunc("POST "+prPath+"/tabs/{tab}/blocks", h.putBlock)
	mux.HandleFunc("POST "+prPath+"/tabs/{tab}/blocks/{block}/move", h.moveBlock)
	mux.HandleFunc("DELETE "+prPath+"/tabs/{tab}/blocks/{block}", h.removeBlock)
}

// HealthName is what /api/health reports as name, so the CLI can tell this
// daemon apart from anything else listening on the port.
const HealthName = "graphvim"

// Health is the body of GET /api/health.
type Health struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

func (h *handlers) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, Health{Name: HealthName, Version: h.d.Version})
}

// PRSummary is one PR with a base in GET /api/prs. Key is the PR's key, to
// address it by; Owner and Repo are GitHub's spelling, for display (see
// doc.SnapshotPr). PreparedAt is when the
// base was last built (RFC 3339), whether by a prepare or by the page
// opening the PR. FromCheckout is set when that base was built through a
// local checkout (a prepare), so excerpts can be read; a PR only opened by
// URL has a base from GitHub alone.
type PRSummary struct {
	Key          paths.PR `json:"key"`
	Owner        string   `json:"owner"`
	Repo         string   `json:"repo"`
	Number       int      `json:"number"`
	Title        string   `json:"title"`
	Author       string   `json:"author"`
	URL          string   `json:"url"`
	PreparedAt   string   `json:"preparedAt"`
	FromCheckout bool     `json:"fromCheckout,omitempty"`
}

func (h *handlers) listPRs(w http.ResponseWriter, _ *http.Request) {
	list, err := h.d.PRs.List()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	out := make([]PRSummary, len(list))
	for i, p := range list {
		out[i] = PRSummary{
			Key:   p.Pr.Key,
			Owner: p.Pr.Owner, Repo: p.Pr.Repo, Number: p.Pr.Number,
			Title: p.Pr.Title, Author: p.Pr.Author, URL: p.Pr.URL,
			PreparedAt:   p.PreparedAt.UTC().Format(time.RFC3339),
			FromCheckout: p.Pr.MergeBaseOid != "",
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// PrepareInput is the body of POST .../prepare. RepoDir is an absolute
// path to a local checkout of the PR's repository.
type PrepareInput struct {
	RepoDir string `json:"repoDir"`
}

// PrepareResult is the response of POST .../prepare. Diff is "new" on the
// first prepare, else whether the diff changed since the previous one; a
// changed diff marks every written tab stale.
type PrepareResult struct {
	Diff  string         `json:"diff"`
	Pr    doc.SnapshotPr `json:"pr"`
	Files []git.File     `json:"files"`
	Hunks []git.Hunk     `json:"hunks"`
}

// BaseEvent is the data of the SSE "base" event: the PR was prepared again
// (by the CLI, or by the daemon after a new head commit) and its diff is
// new or changed, so pages must refetch GET .../doc.
type BaseEvent struct {
	Diff string `json:"diff"`
}

func (h *handlers) prepare(w http.ResponseWriter, r *http.Request) {
	pr, ok := parsePR(w, r)
	if !ok {
		return
	}
	var in PrepareInput
	if err := decodeStrict(r.Body, &in); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if !filepath.IsAbs(in.RepoDir) {
		http.Error(w, "repoDir must be an absolute path", http.StatusBadRequest)
		return
	}
	base, diff, err := h.d.PRs.Prepare(r.Context(), pr, in.RepoDir)
	if err != nil {
		if gaveUp(r) {
			return
		}
		log.Printf("prepare %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
		http.Error(w, err.Error(), readStatus(err))
		return
	}
	writeJSON(w, http.StatusOK, PrepareResult{Diff: diff, Pr: base.Pr.SnapshotPr, Files: base.Files, Hunks: base.Hunks})
}

// Announce returns the prs.Stores Announce hook: a doc write, or a new base
// whose diff is unchanged, goes to open pages as a "doc" event; a new or
// changed diff as a "base" event so they refetch the doc; a new base whose
// snapshot could not be read as a "failure" event.
func Announce(d Deps) func(github.PR, doc.Snapshot, prs.Diff, error) {
	h := &handlers{d: d}
	return func(pr github.PR, snap doc.Snapshot, diff prs.Diff, err error) {
		if err != nil {
			msg, _ := json.Marshal(err.Error())
			h.d.Watch.Broadcast(pr, watch.Event{Name: "failure", Data: msg})
			return
		}
		if diff == "" || diff == prs.DiffUnchanged {
			h.broadcastDoc(pr, snap)
			return
		}
		data, _ := json.Marshal(BaseEvent{Diff: diff})
		h.d.Watch.Broadcast(pr, watch.Event{Name: "base", Data: data})
	}
}

// AnnounceCheckout returns the prs.Stores AnnounceCheckout hook: each
// change to a PR's checkout status goes to its open pages as a "checkout"
// event, as the events stream starts with it.
func AnnounceCheckout(d Deps) func(github.PR, prs.Checkout) {
	return func(pr github.PR, c prs.Checkout) {
		d.Watch.Broadcast(pr, watch.Event{Name: "checkout", Data: checkoutEvent(c)})
	}
}

func checkoutEvent(c prs.Checkout) []byte {
	data, _ := json.Marshal(c)
	return data
}

// RefreshBase returns the watch.Manager AfterRefresh hook: when the live
// head, base branch or base commit is not the stored base's (see
// prs.Stores.Refresh), it rebuilds the base, which is announced like a
// prepare. A PR a page subscribes to whose files were removed is built again
// from GitHub as the document route builds it (see prs.Stores.EnsureBase)
// and announced as new, so the page reloads its document; a PR nobody
// subscribes to is not. Failures go out as a "failure" event, unless ctx was
// cancelled.
func RefreshBase(d Deps) func(context.Context, github.PR, github.Snapshot) {
	h := &handlers{d: d}
	return func(ctx context.Context, pr github.PR, live github.Snapshot) {
		var err error
		if h.d.Watch.Subscribed(pr) {
			err = h.d.PRs.EnsureBase(ctx, pr)
		}
		if err == nil {
			_, _, err = h.d.PRs.Refresh(ctx, pr, live)
		}
		if err != nil {
			log.Printf("refresh base %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
			if !errors.Is(ctx.Err(), context.Canceled) {
				msg, _ := json.Marshal(err.Error())
				h.d.Watch.Broadcast(pr, watch.Event{Name: "failure", Data: msg})
			}
		}
	}
}

// readStatus is the status for a PR that could not be read or prepared: 400
// when the request's repoDir is not a usable checkout, 404 when GitHub says
// the PR or its repository does not exist, else 502 (gh or git failed; the
// message says which, see github.ErrUnavailable).
func readStatus(err error) int {
	switch {
	case errors.Is(err, prs.ErrNotCheckout):
		return http.StatusBadRequest
	case errors.Is(err, github.ErrNotFound):
		return http.StatusNotFound
	}
	return http.StatusBadGateway
}

// gaveUp reports whether the client cancelled r: its failure is then no
// one's but the client's, so it is not logged, and nobody reads the answer.
func gaveUp(r *http.Request) bool {
	return errors.Is(r.Context().Err(), context.Canceled)
}

// getDoc builds the base from GitHub alone for a PR that has none, so any
// PR's page opens without a prepare.
func (h *handlers) getDoc(w http.ResponseWriter, r *http.Request) {
	pr, ok := parsePR(w, r)
	if !ok {
		return
	}
	if err := h.d.PRs.EnsureBase(r.Context(), pr); err != nil {
		if gaveUp(r) {
			return
		}
		log.Printf("base from GitHub %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
		http.Error(w, err.Error(), readStatus(err))
		return
	}
	snap, err := h.d.PRs.Snapshot(pr)
	if gone(w, err) {
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

// PutTabInput is the body of PUT .../tabs/{tab}: the tab as authored.
// Schema ("$schema") must be TabSchema's ID, so the file an agent writes
// names the JSON Schema its editor checks it against. ID
// may be left out; when set it must equal the tab in the path, so a tab
// file written with its id can be sent as is. Stale is accepted and
// ignored for the same reason: a put tab is never stale. The tab replaces
// the one with its id, if any, and ends up at position among the written
// tabs; with position left out a replaced tab stays where it is and a new
// one is appended.
type PutTabInput struct {
	Schema   string          `json:"$schema"`
	ID       string          `json:"id,omitempty"`
	Title    string          `json:"title"`
	Blocks   []catalog.Block `json:"blocks"`
	Position *int            `json:"position,omitempty"`
}

// UnmarshalJSON dispatches blocks through the catalog; decode issues come
// back as catalog.Issues with `blocks[i]...` paths.
func (in *PutTabInput) UnmarshalJSON(data []byte) error {
	var raw struct {
		Schema   string            `json:"$schema"`
		ID       string            `json:"id"`
		Title    string            `json:"title"`
		Blocks   []json.RawMessage `json:"blocks"`
		Position *int              `json:"position"`
		Stale    bool              `json:"stale"`
	}
	if err := catalog.DecodeStrict(data, &raw); err != nil {
		return err
	}
	if err := checkSchema(raw.Schema, TabSchema); err != nil {
		return err
	}
	blocks, issues := catalog.UnmarshalBlocks(raw.Blocks)
	if len(issues) > 0 {
		for i := range issues {
			issues[i].Path = "blocks" + issues[i].Path
		}
		return issues
	}
	in.Schema, in.ID, in.Title, in.Blocks, in.Position = raw.Schema, raw.ID, raw.Title, blocks, raw.Position
	return nil
}

// MoveBlockInput is the body of POST .../tabs/{tab}/blocks/{block}/move.
// The block moves to the top level of ToTab (which may be the same tab) at
// position, appended when position is left out.
type MoveBlockInput struct {
	ToTab    string `json:"toTab"`
	Position *int   `json:"position,omitempty"`
}

// ValidationError is the 422 body of every doc write: one issue per
// problem, with the full path (doc paths like `tabs[1].blocks[0].items[2]`
// from the store, body paths like `blocks[0]` when the body itself does
// not decode).
type ValidationError struct {
	Issues catalog.Issues `json:"issues"`
}

// DocEvent is the data of the SSE "doc" event, sent after every doc write
// and after a prepare that left the diff unchanged: everything a page needs
// to re-render the doc without refetching the diff. Pr carries the new head
// when a rebase left the diff unchanged. It is also the 200 body of every
// doc write, so the tabs printed after a write are numbered as issue paths
// are.
type DocEvent struct {
	Pr      doc.SnapshotPr      `json:"pr"`
	Tabs    []doc.Tab           `json:"tabs"`
	Sources map[string][]string `json:"sources"`
	Issues  []doc.SnapshotIssue `json:"issues"`
	Stale   bool                `json:"stale"`
	History doc.History         `json:"history,omitempty"`
}

func docEvent(snap doc.Snapshot) DocEvent {
	return DocEvent{Pr: snap.Pr, Tabs: snap.Tabs, Sources: snap.Sources, Issues: snap.Issues, Stale: snap.Stale, History: snap.History}
}

func (h *handlers) broadcastDoc(pr github.PR, snap doc.Snapshot) {
	data, err := json.Marshal(docEvent(snap))
	if err != nil {
		log.Printf("doc event %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
		return
	}
	h.d.Watch.Broadcast(pr, watch.Event{Name: "doc", Data: data})
}

// write runs one doc mutation (announced as a "doc" event, see Announce)
// and answers with the resulting DocEvent, a 422 with the validation
// issues, or a 400 for anything else (unknown tab or block, bad body).
// Handlers read and decode the body before, and pass bodyErr: fn runs under
// the PR's events lock, which a slow client must not hold.
func (h *handlers) write(w http.ResponseWriter, r *http.Request, bodyErr error, fn func(*doc.Store) error) {
	pr, ok := h.pr(w, r)
	if !ok || failed(w, bodyErr) {
		return
	}
	var writeErr error
	snap, err := h.d.PRs.Write(pr, func(s *doc.Store) error {
		writeErr = fn(s)
		return writeErr
	})
	if gone(w, writeErr) || failed(w, writeErr) {
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, docEvent(snap))
}

// gone answers 404 when err says the PR's files went away after the route
// found or built its base (see doc.HasBase), and reports whether it did.
func gone(w http.ResponseWriter, err error) bool {
	if !errors.Is(err, doc.ErrNoBase) {
		return false
	}
	http.Error(w, "unknown pull request", http.StatusNotFound)
	return true
}

// failed answers err (if any) and reports whether it did.
func failed(w http.ResponseWriter, err error) bool {
	if err == nil {
		return false
	}
	var issues catalog.Issues
	if errors.As(err, &issues) {
		writeJSON(w, http.StatusUnprocessableEntity, ValidationError{Issues: issues})
		return true
	}
	http.Error(w, err.Error(), http.StatusBadRequest)
	return true
}

func position(p *int) int {
	if p == nil {
		return -1
	}
	return *p
}

func (h *handlers) putTab(w http.ResponseWriter, r *http.Request) {
	var in PutTabInput
	err := json.NewDecoder(r.Body).Decode(&in)
	if err == nil && in.ID != "" && in.ID != r.PathValue("tab") {
		err = fmt.Errorf("body id %q does not match tab %q", in.ID, r.PathValue("tab"))
	}
	h.write(w, r, err, func(s *doc.Store) error {
		return s.PutTab(doc.Tab{ID: r.PathValue("tab"), Title: in.Title, Blocks: in.Blocks}, position(in.Position))
	})
}

func (h *handlers) removeTab(w http.ResponseWriter, r *http.Request) {
	h.write(w, r, nil, func(s *doc.Store) error {
		return s.RemoveTab(r.PathValue("tab"))
	})
}

// putBlock puts the authored block in the body at ?position= among the
// tab's top-level blocks, replacing the block with the same id anywhere in
// the tab (see doc.Store.PutBlock).
func (h *handlers) putBlock(w http.ResponseWriter, r *http.Request) {
	pos := -1
	var err error
	if q := r.URL.Query().Get("position"); q != "" {
		if pos, err = strconv.Atoi(q); err != nil {
			err = errors.New("position must be an integer")
		}
	}
	var block catalog.Block
	if err == nil {
		block, err = readBlock(r)
	}
	h.write(w, r, err, func(s *doc.Store) error {
		return s.PutBlock(r.PathValue("tab"), block, pos)
	})
}

func readBlock(r *http.Request) (catalog.Block, error) {
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, catalog.Issues{{Message: "invalid block json: " + err.Error()}}
	}
	var schema string
	if s, ok := fields["$schema"]; ok {
		if err := json.Unmarshal(s, &schema); err != nil {
			return nil, catalog.Issues{{Path: "$schema", Message: "must be a string"}}
		}
		delete(fields, "$schema")
	}
	if err := checkSchema(schema, BlockSchema); err != nil {
		return nil, err
	}
	raw, _ = json.Marshal(fields)
	block, issues := catalog.UnmarshalBlock(raw)
	if len(issues) > 0 {
		return nil, issues
	}
	return block, nil
}

func (h *handlers) moveBlock(w http.ResponseWriter, r *http.Request) {
	var in MoveBlockInput
	err := decodeStrict(r.Body, &in)
	h.write(w, r, err, func(s *doc.Store) error {
		return s.MoveBlock(r.PathValue("tab"), r.PathValue("block"), in.ToTab, position(in.Position))
	})
}

func (h *handlers) removeBlock(w http.ResponseWriter, r *http.Request) {
	h.write(w, r, nil, func(s *doc.Store) error {
		return s.RemoveBlock(r.PathValue("tab"), r.PathValue("block"))
	})
}

func decodeStrict(body io.Reader, v any) error {
	dec := json.NewDecoder(body)
	dec.DisallowUnknownFields()
	return dec.Decode(v)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}
