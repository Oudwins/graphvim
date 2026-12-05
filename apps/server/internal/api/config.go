package api

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"

	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

func registerConfig(mux *http.ServeMux, h *handlers) {
	mux.HandleFunc("GET /api/config", h.config)
}

// Config is GET /api/config: the user's config file, read again on every
// request, so an edit shows on the page's next load. The daemon does not
// know what the file holds; the page checks it.
type Config struct {
	// Where the file is (see paths.Config).
	Path string `json:"path"`
	// The file's JSON, parsed. Absent when there is no file.
	Config any `json:"config,omitempty"`
	// Why the file could not be read or is not JSON.
	Error string `json:"error,omitempty"`
}

// config answers 200 whatever the file holds: a file that cannot be read or
// is not JSON is the page's to report, with every key at its default.
func (h *handlers) config(w http.ResponseWriter, _ *http.Request) {
	out := Config{Path: paths.Config()}
	data, err := os.ReadFile(out.Path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		out.Error = err.Error()
	default:
		if err := json.Unmarshal(data, &out.Config); err != nil {
			out.Error = "not valid JSON: " + err.Error()
		}
	}
	writeJSON(w, http.StatusOK, out)
}
