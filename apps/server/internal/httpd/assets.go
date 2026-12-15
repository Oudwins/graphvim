package httpd

import (
	"io"
	"io/fs"
	"net/http"
	"path"
	"strings"
)

// Assets serves files from fsys, falling back to index.html for paths the
// SPA router should handle. Missing files with a dot in the final segment
// stay 404s so a missing asset is obvious.
func Assets(fsys fs.FS) http.Handler {
	fileServer := http.FileServer(http.FS(fsys))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clean := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if clean == "" {
			clean = "index.html"
		}
		if f, err := fsys.Open(clean); err == nil {
			f.Close()
			// Vite names every file under assets/ by its content hash, so
			// the browser keeps them; embedded files have no modification
			// time to revalidate by.
			if strings.HasPrefix(clean, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			fileServer.ServeHTTP(w, r)
			return
		}
		if strings.Contains(path.Base(clean), ".") {
			http.NotFound(w, r)
			return
		}
		index, err := fsys.Open("index.html")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer index.Close()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		io.Copy(w, index)
	})
}
