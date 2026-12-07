package httpd

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestFrame(t *testing.T) {
	got := string(Frame("snapshot", []byte(`{"x":1}`)))
	want := "event: snapshot\ndata: {\"x\":1}\n\n"
	if got != want {
		t.Fatalf("Frame = %q, want %q", got, want)
	}
}

func TestGuard(t *testing.T) {
	allowed := AllowedHostsForPort("7457")
	handler := Guard(allowed, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	cases := []struct {
		name        string
		method      string
		host        string
		origin      string
		contentType string
		want        int
	}{
		{"get from allowed host passes", "GET", "127.0.0.1:7457", "", "", http.StatusOK},
		{"get from localhost passes", "GET", "localhost:7457", "", "", http.StatusOK},
		{"head passes like get", "HEAD", "127.0.0.1:7457", "", "", http.StatusOK},
		{"head from bad host blocked", "HEAD", "evil.example:7457", "", "", http.StatusForbidden},
		{"bad host blocked", "GET", "evil.example:7457", "", "", http.StatusForbidden},
		{"wrong-port host blocked", "GET", "127.0.0.1:9999", "", "", http.StatusForbidden},
		{"post with right origin and json passes", "POST", "127.0.0.1:7457", "http://127.0.0.1:7457", "application/json", http.StatusOK},
		{"post with right origin and image passes", "POST", "127.0.0.1:7457", "http://127.0.0.1:7457", "image/png", http.StatusOK},
		{"post with cross origin blocked", "POST", "127.0.0.1:7457", "http://evil.example", "application/json", http.StatusForbidden},
		{"post with wrong content-type blocked", "POST", "127.0.0.1:7457", "http://127.0.0.1:7457", "text/plain", http.StatusForbidden},
		{"post with no content-type blocked", "POST", "127.0.0.1:7457", "http://127.0.0.1:7457", "", http.StatusForbidden},
		{"delete with right origin and json passes", "DELETE", "127.0.0.1:7457", "http://127.0.0.1:7457", "application/json", http.StatusOK},
		{"delete with bad origin blocked", "DELETE", "127.0.0.1:7457", "http://evil.example", "application/json", http.StatusForbidden},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := httptest.NewRequest(c.method, "/x", nil)
			r.Host = c.host
			if c.origin != "" {
				r.Header.Set("Origin", c.origin)
			}
			if c.contentType != "" {
				r.Header.Set("Content-Type", c.contentType)
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != c.want {
				t.Fatalf("status = %d, want %d", w.Code, c.want)
			}
			if w.Header().Get("Content-Security-Policy") != "frame-ancestors 'none'" || w.Header().Get("X-Frame-Options") != "DENY" {
				t.Fatalf("frame headers = %v", w.Header())
			}
		})
	}
}

func TestGuardFetchSite(t *testing.T) {
	handler := Guard(AllowedHostsForPort("7457"), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	cases := []struct {
		name, method, path, site string
		want                     int
	}{
		{"api get from another site blocked", "GET", "/api/pr/a/b/1/doc", "cross-site", http.StatusForbidden},
		{"events from a sibling site blocked", "GET", "/api/pr/a/b/1/events", "same-site", http.StatusForbidden},
		{"export from another site blocked", "GET", "/export/review.js", "cross-site", http.StatusForbidden},
		{"api post from another site blocked", "POST", "/api/pr/a/b/1/comments", "cross-site", http.StatusForbidden},
		{"api get from our page passes", "GET", "/api/pr/a/b/1/doc", "same-origin", http.StatusOK},
		{"api get typed in passes", "GET", "/api/pr/a/b/1/doc", "none", http.StatusOK},
		{"api get without fetch metadata passes", "GET", "/api/pr/a/b/1/doc", "", http.StatusOK},
		{"page link from another site passes", "GET", "/pr/a/b/1", "cross-site", http.StatusOK},
		{"asset from another site passes", "GET", "/assets/x.js", "cross-site", http.StatusOK},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := httptest.NewRequest(c.method, c.path, nil)
			r.Host = "127.0.0.1:7457"
			r.Header.Set("Origin", "http://127.0.0.1:7457")
			r.Header.Set("Content-Type", "application/json")
			if c.site != "" {
				r.Header.Set("Sec-Fetch-Site", c.site)
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != c.want {
				t.Fatalf("status = %d, want %d", w.Code, c.want)
			}
		})
	}
}

func TestAssetsServesFileWhenPresent(t *testing.T) {
	fsys := fstest.MapFS{
		"index.html":     {Data: []byte("<html>index</html>")},
		"assets/x.js":    {Data: []byte("console.log(1)")},
		"assets/app.css": {Data: []byte("body {}")},
	}
	handler := Assets(fsys)
	r := httptest.NewRequest("GET", "/assets/x.js", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d", w.Code)
	}
	body, _ := io.ReadAll(w.Body)
	if string(body) != "console.log(1)" {
		t.Fatalf("body = %q", body)
	}
}

func TestAssetsFallsBackToIndexForClientRoute(t *testing.T) {
	fsys := fstest.MapFS{
		"index.html": {Data: []byte("<html>index</html>")},
	}
	handler := Assets(fsys)
	r := httptest.NewRequest("GET", "/pr/acme/widgets/42", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d", w.Code)
	}
	body, _ := io.ReadAll(w.Body)
	if !strings.Contains(string(body), "index") {
		t.Fatalf("body = %q", body)
	}
}

func TestAssetsRoot(t *testing.T) {
	fsys := fstest.MapFS{
		"index.html": {Data: []byte("<html>index</html>")},
	}
	handler := Assets(fsys)
	r := httptest.NewRequest("GET", "/", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d", w.Code)
	}
}

func TestAssetsMissingAsset404(t *testing.T) {
	fsys := fstest.MapFS{
		"index.html": {Data: []byte("<html>index</html>")},
	}
	handler := Assets(fsys)
	r := httptest.NewRequest("GET", "/assets/missing.js", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", w.Code)
	}
}

func TestOpenSSE(t *testing.T) {
	w := httptest.NewRecorder()
	sse, ok := OpenSSE(w)
	if !ok {
		t.Fatal("OpenSSE failed on recorder")
	}
	sse.Send("snapshot", []byte(`"hello"`))
	got := w.Body.String()
	if !strings.Contains(got, ": connected\n\n") {
		t.Fatalf("no connected line: %q", got)
	}
	if !strings.Contains(got, "event: snapshot\ndata: \"hello\"\n\n") {
		t.Fatalf("no event: %q", got)
	}
	if ct := w.Header().Get("Content-Type"); ct != "text/event-stream" {
		t.Fatalf("content-type = %q", ct)
	}
}

type nonFlusher struct {
	h http.Header
}

func (n *nonFlusher) Header() http.Header       { return n.h }
func (n *nonFlusher) Write([]byte) (int, error) { return 0, nil }
func (n *nonFlusher) WriteHeader(int)           {}

func TestOpenSSERejectsNonFlusher(t *testing.T) {
	w := &nonFlusher{h: http.Header{}}
	if _, ok := OpenSSE(w); ok {
		t.Fatal("OpenSSE should reject a non-flushing writer")
	}
}
