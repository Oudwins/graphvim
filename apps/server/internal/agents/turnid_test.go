package agents_test

import (
	"os"
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/agents/fake"
)

// The page's id for a message is its turn's, so the page tells the turn it
// already shows; an id that is not one is refused.
func TestSendKeepsTheClientsTurnID(t *testing.T) {
	claude := &fake.Harness{Script: func(string) fake.Reply { return fake.Reply{Events: fake.Text("a1", "ok")} }}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	if err := e.m.Send(pr, "a/b", "hi", agents.TurnContext{}); err == nil {
		t.Fatal("a bad turn id was taken")
	}
	if err := e.m.Send(pr, "page-1", "hi", agents.TurnContext{}); err != nil {
		t.Fatal(err)
	}
	for _, ev := range e.wait(t, ended(1)) {
		if ev.Type == agents.EventTurnStarted && ev.Turn != "page-1" {
			t.Fatalf("turn %q", ev.Turn)
		}
	}
}

// A message's images are kept in the PR's folder, named in its turn, and
// sent to the agent; a message of images alone is one.
func TestSendKeepsImages(t *testing.T) {
	claude := &fake.Harness{Script: func(string) fake.Reply { return fake.Reply{Events: fake.Text("a1", "ok")} }}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	png := agents.ImageData{MimeType: "image/png", Data: []byte("\x89PNG")}
	if err := e.m.Send(pr, "", "hi", agents.TurnContext{}, agents.ImageData{MimeType: "text/html", Data: []byte("<b>")}); err == nil {
		t.Fatal("an HTML image was taken")
	}
	if err := e.m.Send(pr, "", "", agents.TurnContext{}, png); err != nil {
		t.Fatal(err)
	}
	var images []agents.Image
	for _, ev := range e.wait(t, ended(1)) {
		if ev.Type == agents.EventTurnStarted {
			images = ev.Images
		}
	}
	if len(images) != 1 || images[0].MimeType != "image/png" || !strings.HasSuffix(images[0].ID, ".png") {
		t.Fatalf("images %+v", images)
	}
	file, ok := e.m.ImageFile(pr, images[0].ID)
	if data, err := os.ReadFile(file); !ok || err != nil || string(data) != string(png.Data) {
		t.Fatalf("file %q ok %v: %q %v", file, ok, data, err)
	}
	if _, ok := e.m.ImageFile(pr, "../chat.jsonl"); ok {
		t.Fatal("an id outside the images was taken")
	}
	sent := claude.Images()
	if len(sent) != 1 || len(sent[0]) != 1 || string(sent[0][0].Data) != string(png.Data) {
		t.Fatalf("sent %+v", sent)
	}
}
