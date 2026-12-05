// Package httpd carries the plumbing the HTTP server needs around its API:
// the host/origin guard that blocks DNS rebinding, SSE framing helpers,
// and a helper to serve embedded SPA assets.
package httpd

import (
	"net/http"
	"strings"
)

// AllowedHostsForPort returns the two Host values a loopback listener on
// port accepts: 127.0.0.1:port and localhost:port.
func AllowedHostsForPort(port string) map[string]bool {
	return map[string]bool{
		"127.0.0.1:" + port: true,
		"localhost:" + port: true,
	}
}

// Guard keeps other sites out: the Host must be one we expect (no DNS
// rebinding); a browser request under /api/ or /export/, whatever its
// method, must come from our own page or be typed in (Sec-Fetch-Site
// same-origin or none; clients that send no Sec-Fetch-Site, like the CLI,
// pass); anything that could change state (every method but GET and HEAD)
// must come from our own origin and
// carry a Content-Type that is either JSON or an image (neither can be sent
// cross-origin without a preflight). No response may be framed by another
// site.
func Guard(allowedHosts map[string]bool, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", "frame-ancestors 'none'")
		w.Header().Set("X-Frame-Options", "DENY")
		if !allowedHosts[r.Host] {
			http.Error(w, "forbidden host", http.StatusForbidden)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/export/") {
			if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
				http.Error(w, "forbidden site", http.StatusForbidden)
				return
			}
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			ct := r.Header.Get("Content-Type")
			if r.Header.Get("Origin") != "http://"+r.Host || ct != "application/json" && !strings.HasPrefix(ct, "image/") {
				http.Error(w, "forbidden origin", http.StatusForbidden)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}
