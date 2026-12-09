package api

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/httpd"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/outbox"
)

func registerInbox(mux *http.ServeMux, h *handlers) {
	mux.HandleFunc("GET /api/inbox", h.getInbox)
	mux.HandleFunc("PUT "+prPath+"/snooze", h.snooze)
	mux.HandleFunc("DELETE "+prPath+"/snooze", h.wake)
	mux.HandleFunc("POST "+prPath+"/close", h.setClosed(true))
	mux.HandleFunc("POST "+prPath+"/reopen", h.setClosed(false))
	mux.HandleFunc("GET /api/inbox/events", h.inboxEvents)
}

// inboxEvents streams the inbox. It sends an "inbox" event at once with the
// inbox as GET /api/inbox answers it, so GitHub is read again in the
// background when the last read is old. It then sends the whole inbox again
// after every change (see inbox.Service.Subscribe), and reads the inbox as
// GET /api/inbox does every inbox.Reuse while open, so the list follows
// GitHub and snoozes end on time. With no good read of GitHub to show, a
// "failure" event carries why, as a JSON string.
func (h *handlers) inboxEvents(w http.ResponseWriter, r *http.Request) {
	changes, cancel := h.d.Inbox.Subscribe()
	defer cancel()
	sse, ok := httpd.OpenSSE(w)
	if !ok {
		return
	}
	// The version or failure last sent: a change that left the inbox as it
	// was is not sent again.
	var sent int64
	var failed string
	send := func(out inbox.Inbox, err error) {
		switch {
		case errors.Is(err, inbox.ErrNoRead), gaveUp(r):
		case err != nil:
			if err.Error() == failed {
				return
			}
			failed = err.Error()
			data, _ := json.Marshal(failed)
			sse.Send("failure", data)
		case out.Version != sent:
			sent, failed = out.Version, ""
			data, _ := json.Marshal(out)
			sse.Send("inbox", data)
		}
	}
	send(h.d.Inbox.Read(r.Context(), false))
	tick := time.NewTicker(inbox.Reuse)
	defer tick.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-changes:
			send(h.d.Inbox.Stored())
		case <-tick.C:
			send(h.d.Inbox.Read(r.Context(), false))
		}
	}
}

// getInbox answers the inbox (see inbox.Service.Read); ?fresh=1 reads GitHub
// again whatever the age of the last read. With no good read to serve, a
// failed read of GitHub answers 502 with its message, and a failure of the
// inbox's store 500.
func (h *handlers) getInbox(w http.ResponseWriter, r *http.Request) {
	out, err := h.d.Inbox.Read(r.Context(), r.URL.Query().Get("fresh") == "1")
	if err != nil {
		if gaveUp(r) {
			return
		}
		status := http.StatusBadGateway
		if errors.Is(err, inbox.ErrStore) {
			status = http.StatusInternalServerError
		}
		log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
		http.Error(w, err.Error(), status)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// snooze answers 200 with the inbox from the last read of GitHub (see
// inbox.Service.Snooze), 400 for a bad body, 404 for a PR in no group of
// that read.
func (h *handlers) snooze(w http.ResponseWriter, r *http.Request) {
	pr, ok := parsePR(w, r)
	if !ok {
		return
	}
	var in inbox.SnoozeInput
	if err := decodeStrict(r.Body, &in); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	out, err := h.d.Inbox.Snooze(r.Context(), pr, in)
	switch {
	case errors.Is(err, inbox.ErrBadSnooze):
		http.Error(w, err.Error(), http.StatusBadRequest)
	case errors.Is(err, inbox.ErrNotInInbox):
		http.Error(w, err.Error(), http.StatusNotFound)
	case err != nil:
		http.Error(w, err.Error(), http.StatusInternalServerError)
	default:
		writeJSON(w, http.StatusOK, out)
	}
}

// wake ends a snooze by hand and answers 200 with the inbox, also for a PR
// not snoozed.
func (h *handlers) wake(w http.ResponseWriter, r *http.Request) {
	pr, ok := parsePR(w, r)
	if !ok {
		return
	}
	out, err := h.d.Inbox.Wake(r.Context(), pr)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// CloseInput is the body of POST .../close and .../reopen: the client's id
// for the write's outbox entry, made by the daemon when empty.
type CloseInput struct {
	ID string `json:"id"`
}

// setClosed closes the PR on GitHub (see inbox.Service.Close), or reopens one
// it closed (inbox.Service.Reopen), and answers 200 with the inbox; 404 for
// a PR in no group of the last read of GitHub, 403 for one GitHub does not
// let the viewer close, 409 for a reopen of a PR this daemon did not close,
// 400 for a bad id. Nothing is queued for GitHub before those checks pass;
// the write is in the outbox when it answers, and GitHub's refusal shows
// there (see queue).
func (h *handlers) setClosed(closed bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		pr, ok := parsePR(w, r)
		if !ok {
			return
		}
		var in CloseInput
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil && !errors.Is(err, io.EOF) {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if in.ID == "" {
			id := make([]byte, 12)
			rand.Read(id)
			in.ID = "inbox-" + hex.EncodeToString(id)
		}
		run := h.d.Inbox.Reopen
		if closed {
			run = h.d.Inbox.Close
		}
		out, err := run(r.Context(), pr, in.ID)
		switch {
		case errors.Is(err, inbox.ErrNotInInbox):
			http.Error(w, err.Error(), http.StatusNotFound)
		case errors.Is(err, inbox.ErrNotAllowed):
			http.Error(w, err.Error(), http.StatusForbidden)
		case errors.Is(err, inbox.ErrNotClosedHere):
			http.Error(w, err.Error(), http.StatusConflict)
		case errors.Is(err, outbox.ErrBadWrite):
			http.Error(w, err.Error(), http.StatusBadRequest)
		case err != nil:
			http.Error(w, err.Error(), http.StatusInternalServerError)
		default:
			writeJSON(w, http.StatusOK, out)
		}
	}
}
