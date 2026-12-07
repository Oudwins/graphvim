package api

import (
	"errors"
	"log"
	"net/http"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
)

func registerInbox(mux *http.ServeMux, h *handlers) {
	mux.HandleFunc("GET /api/inbox", h.getInbox)
	mux.HandleFunc("PUT "+prPath+"/snooze", h.snooze)
	mux.HandleFunc("DELETE "+prPath+"/snooze", h.wake)
	mux.HandleFunc("POST "+prPath+"/close", h.setClosed(true))
	mux.HandleFunc("POST "+prPath+"/reopen", h.setClosed(false))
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

// setClosed closes the PR on GitHub (see inbox.Service.Close), or reopens one
// it closed (inbox.Service.Reopen), and answers 200 with the inbox; 404 for
// a PR in no group of the last read of GitHub, 403 for one GitHub does not
// let the viewer close, 409 for a reopen of a PR this daemon did not close,
// 502 when GitHub refuses or cannot be reached. Nothing is written to GitHub
// before those checks pass.
func (h *handlers) setClosed(closed bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		pr, ok := parsePR(w, r)
		if !ok {
			return
		}
		run := h.d.Inbox.Reopen
		if closed {
			run = h.d.Inbox.Close
		}
		out, err := run(r.Context(), pr)
		switch {
		case errors.Is(err, inbox.ErrNotInInbox):
			http.Error(w, err.Error(), http.StatusNotFound)
		case errors.Is(err, inbox.ErrNotAllowed):
			http.Error(w, err.Error(), http.StatusForbidden)
		case errors.Is(err, inbox.ErrNotClosedHere):
			http.Error(w, err.Error(), http.StatusConflict)
		case errors.Is(err, github.ErrNotFound), errors.Is(err, github.ErrUnavailable):
			log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
			http.Error(w, err.Error(), http.StatusBadGateway)
		case err != nil:
			http.Error(w, err.Error(), http.StatusInternalServerError)
		default:
			writeJSON(w, http.StatusOK, out)
		}
	}
}
