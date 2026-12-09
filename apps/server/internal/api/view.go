package api

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"

	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/watch"
)

func registerView(mux *http.ServeMux, h *handlers) {
	mux.HandleFunc("PATCH "+prPath+"/view", h.patchView)
}

// ViewInput is the body of PATCH .../view: the entries of the page's view
// state that changed, for the generation the page has (see doc.View). Each
// map is merged entry by entry into the stored one; a tab replaces it.
type ViewInput struct {
	Generation string `json:"generation"`
	doc.ViewState
}

// patchView answers 200 with the view written, once it is on disk, and sends
// it to every open page of the PR as a "view" event. It runs to the end
// whether or not the page is still there to read the answer: a page writes
// its last changes as it closes. A write for another generation is
// answered 409.
func (h *handlers) patchView(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	var in ViewInput
	if err := decodeStrict(r.Body, &in); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	v, err := h.d.PRs.WriteView(pr, in.Generation, in.ViewState, func(v doc.View) {
		data, err := json.Marshal(v)
		if err != nil {
			log.Printf("view event %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
			return
		}
		h.d.Watch.Broadcast(pr, watch.Event{Name: "view", Data: data})
	})
	if gone(w, err) {
		return
	}
	if errors.Is(err, doc.ErrGeneration) {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	if err != nil {
		log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, v)
}
