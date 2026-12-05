// Package assets embeds the web build (apps/web, built by Vite into dist)
// and serves it, falling back to a "not built" page on a fresh clone.
package assets

import (
	"embed"
	"io/fs"
	"net/http"

	"github.com/Oudwins/graphvim/apps/server/internal/httpd"
)

// dist always holds graphvim-embed.txt (committed, and re-copied by Vite
// from apps/web/public), so the embed compiles before the web is built.
//
//go:embed all:dist
var dist embed.FS

const notBuilt = `<!doctype html>
<meta charset="utf-8">
<title>graphvim</title>
<p>The graphvim web UI is not built. Run <code>pnpm build</code> at the repo root, then rebuild the binary.</p>
`

// Handler serves the SPA, or the "not built" page when dist has no
// index.html.
func Handler() http.Handler {
	sub, err := fs.Sub(dist, "dist")
	if err == nil {
		if _, err = fs.Stat(sub, "index.html"); err == nil {
			return httpd.Assets(sub)
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusServiceUnavailable)
		w.Write([]byte(notBuilt))
	})
}
