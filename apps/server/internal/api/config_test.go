package api_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/api"
)

// readConfig reads GET /api/config and checks it answered 200.
func readConfig(t *testing.T, e *env) api.Config {
	t.Helper()
	code, body := e.do(t, "GET", "/api/config", "")
	var out api.Config
	if code != 200 || json.Unmarshal([]byte(body), &out) != nil {
		t.Fatalf("config: %d %s", code, body)
	}
	return out
}

func writeConfig(t *testing.T, dir, text string) string {
	t.Helper()
	path := filepath.Join(dir, "graphvim", "config.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestConfigMissing(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	e := newEnv(t)
	got := readConfig(t, e)
	want := api.Config{Path: filepath.Join(dir, "graphvim", "config.json")}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	// No config and no error: the page runs the defaults and says nothing.
	if _, body := e.do(t, "GET", "/api/config", ""); strings.Contains(body, `"config"`) || strings.Contains(body, `"error"`) {
		t.Fatalf("body %s", body)
	}
}

func TestConfigPassesTheFileThrough(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	e := newEnv(t)
	path := writeConfig(t, dir, `{"keys":{"inbox":{"inbox.help":["H"],"inbox.undo":[]},"nope":{"x":[1]}}}`)
	got := readConfig(t, e)
	// Whatever the file holds, as it holds it: the page checks it.
	want := map[string]any{"keys": map[string]any{
		"inbox": map[string]any{"inbox.help": []any{"H"}, "inbox.undo": []any{}},
		"nope":  map[string]any{"x": []any{float64(1)}},
	}}
	if got.Path != path || got.Error != "" || !reflect.DeepEqual(got.Config, want) {
		t.Fatalf("got %+v", got)
	}
	// Read again on every request: an edit shows without a restart.
	writeConfig(t, dir, `{"keys":{}}`)
	if got := readConfig(t, e); !reflect.DeepEqual(got.Config, map[string]any{"keys": map[string]any{}}) {
		t.Fatalf("after an edit: %+v", got)
	}
	os.Remove(path)
	if got := readConfig(t, e); got.Config != nil || got.Error != "" {
		t.Fatalf("after removing it: %+v", got)
	}
}

func TestConfigNotJSON(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	e := newEnv(t)
	path := writeConfig(t, dir, `{"keys": {"inbox": {"inbox.help": ["H"],}}}`)
	got := readConfig(t, e)
	if got.Path != path || got.Config != nil || !strings.HasPrefix(got.Error, "not valid JSON: invalid character '}'") {
		t.Fatalf("got %+v", got)
	}
	// Unreadable (a folder in its place): also an answer, not a failure.
	os.Remove(path)
	if err := os.Mkdir(path, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := readConfig(t, e); got.Config != nil || got.Error == "" {
		t.Fatalf("a folder: %+v", got)
	}
}

func TestConfigPath(t *testing.T) {
	// XDG_CONFIG_HOME wins; without it, ~/.config on every OS.
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	e := newEnv(t)
	if got := readConfig(t, e).Path; got != filepath.Join(dir, "graphvim", "config.json") {
		t.Fatalf("with XDG_CONFIG_HOME: %s", got)
	}
	home := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("HOME", home)
	writeConfig(t, filepath.Join(home, ".config"), `{"keys":{}}`)
	got := readConfig(t, e)
	if got.Path != filepath.Join(home, ".config", "graphvim", "config.json") || got.Config == nil {
		t.Fatalf("without it: %+v", got)
	}
}
