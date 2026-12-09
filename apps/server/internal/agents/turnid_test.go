package agents_test

import (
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
