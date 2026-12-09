package cli

import (
	"path/filepath"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/outbox"
)

// testOutbox is an outbox in dir, sending through the gh on PATH.
func testOutbox(t *testing.T, dir string) *outbox.Outbox {
	t.Helper()
	ob, err := outbox.Open(t.Context(), filepath.Join(dir, "outbox.json"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(ob.Wait)
	return ob
}
