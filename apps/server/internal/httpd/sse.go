package httpd

import (
	"fmt"
	"net/http"
)

// Frame formats one SSE message.
func Frame(event string, data []byte) []byte {
	return fmt.Appendf(nil, "event: %s\ndata: %s\n\n", event, data)
}

// SSE wraps a response writer that supports flushing. OpenSSE sets the
// right headers and emits the ": connected" line clients watch for.
type SSE struct {
	w       http.ResponseWriter
	flusher http.Flusher
}

// OpenSSE converts w into an SSE stream. Returns false and a 500 on w if
// the writer does not support flushing, so the caller just returns.
func OpenSSE(w http.ResponseWriter) (*SSE, bool) {
	f, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return nil, false
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprint(w, ": connected\n\n")
	f.Flush()
	return &SSE{w: w, flusher: f}, true
}

// Send writes one SSE event and flushes.
func (s *SSE) Send(event string, data []byte) {
	s.w.Write(Frame(event, data))
	s.flusher.Flush()
}

// SendID writes one SSE event with an id, which the browser sends back as
// Last-Event-ID when it reconnects, and flushes.
func (s *SSE) SendID(id int, event string, data []byte) {
	fmt.Fprintf(s.w, "id: %d\n", id)
	s.Send(event, data)
}
