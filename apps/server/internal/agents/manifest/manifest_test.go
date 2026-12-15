package manifest

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func TestModelsReadsAFreshCache(t *testing.T) {
	cache := t.TempDir()
	t.Setenv("XDG_CACHE_HOME", cache)
	dir := filepath.Join(cache, "graphvim")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	data := `{"providers":{"claudeAgent":{"models":[{"slug":"claude-opus-5-5"},{"slug":"claude-haiku-5-5"}]},"codex":{"models":[{"slug":"gpt-6.3-astra"}]}}}`
	if err := os.WriteFile(filepath.Join(dir, "model-manifest.json"), []byte(data), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, want := Models(context.Background(), "claudeAgent"), []string{"claude-opus-5-5", "claude-haiku-5-5"}; !slices.Equal(got, want) {
		t.Errorf("Models(claudeAgent) = %v, want %v", got, want)
	}
	if got := Models(context.Background(), "cursor"); got != nil {
		t.Errorf("Models(cursor) = %v, want none", got)
	}
}

func TestModelsKeepsTheStaleCacheOverAnEmptyManifest(t *testing.T) {
	cache := t.TempDir()
	t.Setenv("XDG_CACHE_HOME", cache)
	path := filepath.Join(cache, "graphvim", "model-manifest.json")
	stale := `{"providers":{"claudeAgent":{"models":[{"slug":"claude-opus-5-5"}]}}}`
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(stale), 0o644); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-2 * ttl)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(`{}`)) }))
	defer srv.Close()
	defer func(u string) { URL = u }(URL)
	URL = srv.URL
	if got, want := Models(context.Background(), "claudeAgent"), []string{"claude-opus-5-5"}; !slices.Equal(got, want) {
		t.Errorf("Models(claudeAgent) = %v, want %v", got, want)
	}
	if data, _ := os.ReadFile(path); string(data) != stale {
		t.Errorf("the cache became %s, want the stale manifest kept", data)
	}
}
