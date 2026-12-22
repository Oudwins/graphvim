package api_test

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/api"
)

func TestMedia(t *testing.T) {
	e := newEnv(t)
	e.prepare(t)
	dir := t.TempDir()
	file := func(name, content string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	put := func(path string) (int, string) {
		body, _ := json.Marshal(api.MediaInput{Path: path})
		return e.do(t, "POST", pr+"/media", string(body))
	}

	clip := file("clip.MP4", "0123456789")
	code, body := put(clip)
	var media api.Media
	json.Unmarshal([]byte(body), &media)
	if code != 200 || !strings.HasPrefix(media.URL, pr+"/media/") || !strings.HasSuffix(media.URL, ".mp4") {
		t.Fatalf("put: %d %s", code, body)
	}
	// The page's copy outlives the file, and is served in ranges.
	os.Remove(clip)
	req, _ := http.NewRequest("GET", e.srv.URL+media.URL, nil)
	req.Header.Set("Range", "bytes=2-4")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	got, _ := io.ReadAll(res.Body)
	if res.StatusCode != http.StatusPartialContent || string(got) != "234" || res.Header.Get("Content-Type") != "video/mp4" {
		t.Fatalf("get: %d %q %q", res.StatusCode, got, res.Header.Get("Content-Type"))
	}

	os.Mkdir(filepath.Join(dir, "dir.png"), 0o755)
	for path, want := range map[string]string{
		"rel.png":                       "absolute",
		file("page.svg", "<svg/>"):      "is not a PNG",
		file("empty.png", ""):           "is empty",
		filepath.Join(dir, "dir.png"):   "is not a file",
		filepath.Join(dir, "none.webm"): "no such file",
	} {
		if code, body := put(path); code != 400 || !strings.Contains(body, want) {
			t.Errorf("put %s: %d %s", path, code, body)
		}
	}
	for _, id := range []string{"..%2Fbase.json", "x.png", strings.Repeat("a", 64) + ".json", strings.Repeat("a", 64) + ".png"} {
		if code, _ := e.do(t, "GET", pr+"/media/"+id, ""); code != 404 {
			t.Errorf("get %s: %d", id, code)
		}
	}
}
