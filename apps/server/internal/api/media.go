package api

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/Oudwins/graphvim/apps/server/internal/atomicfile"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

func registerMedia(mux *http.ServeMux, h *handlers) {
	mux.HandleFunc("POST "+prPath+"/media", h.addMedia)
	mux.HandleFunc("GET "+prPath+"/media/{media}", h.getMedia)
}

// mediaTypes are the images and videos the page's markdown shows, by file
// extension. SVG is not one: opened by itself it would run its scripts as
// the page. A MOV goes as MP4, whose container is the same: Chrome refuses
// video/quicktime in a data URL, which is what a downloaded file holds.
var mediaTypes = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".mp4":  "video/mp4",
	".webm": "video/webm",
	".mov":  "video/mp4",
}

const maxMediaBytes = 100 << 20

// mediaID is what a media file's id is: its content's sha256 and extension.
var mediaID = regexp.MustCompile(`^[0-9a-f]{64}\.[a-z0-9]+$`)

// MediaInput is the body of POST .../media: the absolute path of an image
// or video on this machine.
type MediaInput struct {
	Path string `json:"path"`
}

// Media is the answer of POST .../media: where the page loads the file.
type Media struct {
	URL string `json:"url"`
}

// addMedia keeps a copy of an image or video in the PR's folder, so the
// markdown that shows it outlives the file (the agent's worktree is reset
// and removed).
func (h *handlers) addMedia(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	var in MediaInput
	if err := decodeStrict(r.Body, &in); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	data, err := readMedia(in.Path)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	sum := sha256.Sum256(data)
	id := hex.EncodeToString(sum[:]) + strings.ToLower(filepath.Ext(in.Path))
	if err := atomicfile.Write(filepath.Join(paths.Media(h.d.PRs.Root, pr), id), data); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, Media{URL: fmt.Sprintf("/api/pr/%s/%s/%d/media/%s", pr.Owner, pr.Repo, pr.Number, id)})
}

func readMedia(path string) ([]byte, error) {
	if !filepath.IsAbs(path) {
		return nil, badInput("path must be an absolute path")
	}
	if mediaTypes[strings.ToLower(filepath.Ext(path))] == "" {
		return nil, badInput(path + " is not a PNG, JPEG, GIF or WebP image, or an MP4, WebM or MOV video")
	}
	info, err := os.Stat(path)
	switch {
	case err != nil:
		return nil, err
	case !info.Mode().IsRegular():
		return nil, badInput(path + " is not a file")
	case info.Size() == 0:
		return nil, badInput(path + " is empty")
	case info.Size() > maxMediaBytes:
		return nil, badInput(fmt.Sprintf("%s is over %d MB", path, maxMediaBytes>>20))
	}
	return os.ReadFile(path)
}

// getMedia serves a file addMedia kept, in ranges when asked, as seeking in
// a video does.
func (h *handlers) getMedia(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	id := r.PathValue("media")
	mime := mediaTypes[filepath.Ext(id)]
	if !mediaID.MatchString(id) || mime == "" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	http.ServeFile(w, r, filepath.Join(paths.Media(h.d.PRs.Root, pr), id))
}
