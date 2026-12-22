package agents_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/agents/fake"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

var pr = paths.NewPR("acme", "api", 128)

type env struct {
	m      *agents.Manager
	h      map[string]*fake.Harness
	dir    string
	tokens []string
}

func newEnv(t *testing.T, dir string, h map[string]*fake.Harness) *env {
	t.Helper()
	e := &env{h: h, dir: dir}
	e.m = &agents.Manager{
		Dir: func(paths.PR) string { return dir },
		Config: func() (agents.Config, error) {
			return agents.Config{Default: "claude", Harnesses: map[string]agents.HarnessConfig{
				"claude": {Command: []string{"claude-agent-acp"}},
				"codex":  {Command: []string{"codex-acp"}},
			}}, nil
		},
		NewHarness: func(name string, _ agents.HarnessConfig) agents.Harness { return h[name] },
		Workdir: func(context.Context, paths.PR) (string, error) {
			return filepath.Join(dir, "worktree"), nil
		},
		MCP: func(_ paths.PR, token string) agents.MCPServer {
			e.tokens = append(e.tokens, token)
			return agents.MCPServer{Name: "graphvim", Command: "graphvim", Args: []string{"mcp"}, Env: map[string]string{"GRAPHVIM_CHAT_TOKEN": token}}
		},
		CoalesceDeltas: 20 * time.Millisecond,
	}
	t.Cleanup(e.m.Close)
	return e
}

// wait returns pr's events once ok holds for them.
func (e *env) wait(t *testing.T, ok func([]agents.Event) bool) []agents.Event {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		events, err := e.m.Events(pr, 0)
		if err != nil {
			t.Fatal(err)
		}
		if ok(events) {
			return events
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out; events: %s", types(events))
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func ended(n int) func([]agents.Event) bool {
	return func(events []agents.Event) bool {
		count := 0
		for _, e := range events {
			if e.Type == agents.EventTurnEnded {
				count++
			}
		}
		return count >= n
	}
}

func types(events []agents.Event) string {
	out := []string{}
	for _, e := range events {
		s := e.Type
		switch {
		case e.Chat != nil:
			s += ":" + e.Chat.Status
		case e.Status != "":
			s += ":" + e.Status
		case e.Text != "" && e.Type == agents.EventItemDelta:
			s += ":" + e.Text
		}
		out = append(out, s)
	}
	return strings.Join(out, " ")
}

func TestTurnStreamsAndIsLogged(t *testing.T) {
	dir := t.TempDir()
	claude := &fake.Harness{Script: func(string) fake.Reply {
		return fake.Reply{Events: fake.Text("a1", "It retries.")}
	}}
	e := newEnv(t, dir, map[string]*fake.Harness{"claude": claude})
	if err := e.m.Send(pr, "", "does send() retry?", agents.TurnContext{Tab: "review", Path: "api/retry.go", Lines: []int{42, 42}}); err != nil {
		t.Fatal(err)
	}
	events := e.wait(t, func(ev []agents.Event) bool {
		return ended(1)(ev) && ev[len(ev)-1].Type == agents.EventChat && ev[len(ev)-1].Chat.Status == agents.StatusIdle
	})
	want := "turn.started chat.updated:running chat.updated:running item.started item.completed chat.updated:running turn.ended:completed chat.updated:idle"
	if got := types(events); got != want {
		t.Fatalf("events:\n got %s\nwant %s", got, want)
	}
	for i, ev := range events {
		if i > 0 && ev.Seq <= events[i-1].Seq {
			t.Fatalf("event %d has seq %d after %d", i, ev.Seq, events[i-1].Seq)
		}
	}
	prompt := claude.Prompts()[0]
	for _, part := range []string{"acme/api#128", `tab "review"`, "api/retry.go:42", "does send() retry?"} {
		if !strings.Contains(prompt, part) {
			t.Errorf("prompt lacks %q:\n%s", part, prompt)
		}
	}
	start := claude.Starts()[0]
	if start.Cwd != filepath.Join(dir, "worktree") || start.MCPServers[0].Env["GRAPHVIM_CHAT_TOKEN"] != e.tokens[0] {
		t.Fatalf("start options: %+v", start)
	}

	// A daemon started again reads the log back, and numbers on from the
	// last event the page may have seen, a delta included.
	all, _ := e.m.Events(pr, -1)
	again := newEnv(t, dir, map[string]*fake.Harness{"claude": claude})
	reread, err := again.m.Events(pr, 0)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := types(reread), types(events); got != want {
		t.Fatalf("reread:\n got %s\nwant %s", got, want)
	}
	last := 0
	for _, ev := range all {
		last = max(last, ev.Seq)
	}
	// Its next turn resumes the harness's session.
	claude.Resumable = true
	if err := again.m.Send(pr, "", "and on 429?", agents.TurnContext{}); err != nil {
		t.Fatal(err)
	}
	next := again.wait(t, ended(2))
	for _, ev := range next {
		if ev.Type == agents.EventTurnStarted && ev.Text == "and on 429?" && ev.Seq <= last {
			t.Fatalf("seq %d handed out again after %d", ev.Seq, last)
		}
	}
	if starts := claude.Starts(); starts[1].Resume != "fake-1" {
		t.Fatalf("resume: %+v", starts[1])
	}
	if p := claude.Prompts()[1]; strings.Contains(p, "acme/api#128") {
		t.Fatalf("a resumed session got the preamble again:\n%s", p)
	}
}

func TestCursorIsSentWhenItMoves(t *testing.T) {
	claude := &fake.Harness{Script: func(string) fake.Reply {
		return fake.Reply{Events: fake.Text("a1", "ok")}
	}}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	line10 := agents.TurnContext{Tab: "review", Path: "api/retry.go", Lines: []int{10, 10}}
	line12 := agents.TurnContext{Tab: "review", Path: "api/retry.go", Lines: []int{12, 12}}
	sends := []agents.TurnContext{line10, line10, {Tab: "review", Path: "api/retry.go", Lines: []int{10, 10}, Mentions: []string{"api/http.go"}}, line12}
	for i, tc := range sends {
		if err := e.m.Send(pr, "", "message", tc); err != nil {
			t.Fatal(err)
		}
		e.wait(t, ended(i+1))
	}
	got := claude.Prompts()
	for i, want := range []string{"[The reviewer's cursor: tab \"review\", api/retry.go:10]", "", "[The reviewer mentions: api/http.go]", "[The reviewer's cursor: tab \"review\", api/retry.go:12]"} {
		if hasCursor := strings.Contains(got[i], "cursor:"); want == "" && hasCursor || want != "" && !strings.Contains(got[i], want) {
			t.Errorf("prompt %d, want %q:\n%s", i, want, got[i])
		}
	}
	if strings.Contains(got[2], "cursor:") {
		t.Errorf("a mention sent the unmoved cursor again:\n%s", got[2])
	}
}

func TestSlashCommandIsSentAlone(t *testing.T) {
	claude := &fake.Harness{Resumable: true, Script: func(string) fake.Reply {
		return fake.Reply{Events: fake.Text("a1", "ok")}
	}}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	at := agents.TurnContext{Tab: "review", Path: "api/retry.go", Lines: []int{10, 10}, Mentions: []string{"api/http.go"}}
	e.m.Send(pr, "", "/review-doc focus on retries", at)
	e.wait(t, ended(1))
	if state, _ := e.m.State(pr); state.Session != "" {
		t.Fatalf("kept session %q that never had the preamble", state.Session)
	}
	e.m.Send(pr, "", "and on 429?", at)
	e.wait(t, ended(2))
	p := claude.Prompts()
	if p[0] != "/review-doc focus on retries" {
		t.Fatalf("slash command sent as %q", p[0])
	}
	if !strings.Contains(p[1], "acme/api#128") {
		t.Fatalf("the message after a slash command lacks the preamble:\n%s", p[1])
	}
	// The cursor moved with a command is sent with the message after it.
	moved := agents.TurnContext{Tab: "review", Path: "api/retry.go", Lines: []int{20, 20}}
	e.m.Send(pr, "", "/review-doc", moved)
	e.m.Send(pr, "", "and here?", moved)
	e.wait(t, ended(4))
	if p := claude.Prompts(); !strings.Contains(p[3], "api/retry.go:20") {
		t.Fatalf("the message after a command lacks the moved cursor:\n%s", p[3])
	}
}

func TestDeltasCoalesce(t *testing.T) {
	claude := &fake.Harness{Script: func(string) fake.Reply {
		return fake.Reply{Events: fake.Text("a1", "It retries.")[:3], Hold: true}
	}}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	e.m.Send(pr, "", "hi", agents.TurnContext{})
	events := e.wait(t, func(ev []agents.Event) bool { return strings.Contains(types(ev), "item.delta") })
	// The two deltas, close together, go out as one.
	if got := types(events); !strings.HasSuffix(got, "item.started item.delta:It retries.") {
		t.Fatalf("events %s", got)
	}
	e.m.Interrupt(pr)
	e.wait(t, ended(1))
}

func TestEventsAfterSkipsCompletedDeltas(t *testing.T) {
	claude := &fake.Harness{Script: func(string) fake.Reply { return fake.Reply{Events: fake.Text("a1", "hello there")} }}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	e.m.CoalesceDeltas = time.Hour
	e.m.Send(pr, "", "hi", agents.TurnContext{})
	all := e.wait(t, ended(1))
	if strings.Contains(types(all), "item.delta") {
		t.Fatalf("a delta of a completed item was replayed: %s", types(all))
	}
	after, _ := e.m.Events(pr, all[2].Seq)
	if after[0].Seq != all[3].Seq {
		t.Fatalf("after %d starts at %d", all[2].Seq, after[0].Seq)
	}
}

func TestQueueAndInterrupt(t *testing.T) {
	claude := &fake.Harness{Script: func(p string) fake.Reply {
		return fake.Reply{Events: fake.Text("x", "working"), Hold: strings.HasSuffix(p, "slow")}
	}}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	e.m.Send(pr, "", "slow", agents.TurnContext{})
	e.wait(t, func(ev []agents.Event) bool { return strings.Contains(types(ev), "item.completed") })
	e.m.Send(pr, "", "then this", agents.TurnContext{})
	e.m.Send(pr, "", "and this", agents.TurnContext{})
	if n := len(claude.Prompts()); n != 1 {
		t.Fatalf("%d prompts while the first runs", n)
	}
	if err := e.m.Interrupt(pr); err != nil {
		t.Fatal(err)
	}
	events := e.wait(t, ended(3))
	statuses := []string{}
	for _, ev := range events {
		if ev.Type == agents.EventTurnEnded {
			statuses = append(statuses, ev.Status)
		}
	}
	if strings.Join(statuses, ",") != "interrupted,interrupted,interrupted" {
		t.Fatalf("statuses %v", statuses)
	}
	if n := len(claude.Prompts()); n != 1 {
		t.Fatalf("queued turns ran: %v", claude.Prompts())
	}
	// A message after the stop runs.
	e.m.Send(pr, "", "fast", agents.TurnContext{})
	e.wait(t, ended(4))
}

func TestQueuedTurnRunsAfter(t *testing.T) {
	release := make(chan struct{})
	claude := &fake.Harness{Script: func(p string) fake.Reply {
		if strings.HasSuffix(p, "first") {
			return fake.Reply{Before: func() { <-release }}
		}
		return fake.Reply{}
	}}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	e.m.Send(pr, "", "first", agents.TurnContext{})
	e.m.Send(pr, "", "second", agents.TurnContext{})
	time.Sleep(20 * time.Millisecond)
	if n := len(claude.Prompts()); n != 1 {
		t.Fatalf("%d prompts while the first runs", n)
	}
	close(release)
	e.wait(t, ended(2))
	if p := claude.Prompts(); !strings.HasSuffix(p[1], "second") {
		t.Fatalf("prompts %q", p)
	}
}

// turns is the events that say when each turn was queued, began and ended,
// as "type id".
func turns(events []agents.Event) string {
	out := []string{}
	for _, e := range events {
		if strings.HasPrefix(e.Type, "turn.") {
			out = append(out, strings.TrimPrefix(e.Type, "turn.")+" "+e.Turn)
		}
	}
	return strings.Join(out, ", ")
}

func TestUnqueuedMessageNeverRuns(t *testing.T) {
	release := make(chan struct{})
	claude := &fake.Harness{Script: func(p string) fake.Reply {
		if strings.HasSuffix(p, "first") {
			return fake.Reply{Before: func() { <-release }}
		}
		return fake.Reply{}
	}}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	for _, text := range []string{"first", "second", "third"} {
		e.m.Send(pr, text, text, agents.TurnContext{})
	}
	if err := e.m.Unqueue(pr, "second"); err != nil {
		t.Fatal(err)
	}
	for _, turn := range []string{"first", "second", "nope"} {
		if err := e.m.Unqueue(pr, turn); !errors.Is(err, agents.ErrNotQueued) {
			t.Fatalf("unqueue %s: %v", turn, err)
		}
	}
	close(release)
	events := e.wait(t, ended(2))
	if got := turns(events); got != "started first, queued second, queued third, removed second, ended first, started third, ended third" {
		t.Fatalf("turns: %s", got)
	}
	if p := claude.Prompts(); len(p) != 2 || !strings.HasSuffix(p[1], "third") {
		t.Fatalf("prompts %q", p)
	}
}

func TestSendNowRunsAheadOfTheQueue(t *testing.T) {
	claude := &fake.Harness{Script: func(p string) fake.Reply { return fake.Reply{Hold: strings.HasSuffix(p, "slow")} }}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	e.m.Send(pr, "slow", "slow", agents.TurnContext{})
	e.wait(t, func([]agents.Event) bool { return len(claude.Prompts()) == 1 })
	e.m.Send(pr, "second", "second", agents.TurnContext{})
	e.m.Send(pr, "third", "third", agents.TurnContext{})
	if err := e.m.SendNow(pr, "slow"); !errors.Is(err, agents.ErrNotQueued) {
		t.Fatalf("send the running turn now: %v", err)
	}
	if err := e.m.SendNow(pr, "third"); err != nil {
		t.Fatal(err)
	}
	events := e.wait(t, ended(3))
	if got := turns(events); got != "started slow, queued second, queued third, ended slow, started third, ended third, started second, ended second" {
		t.Fatalf("turns: %s", got)
	}
	statuses := []string{}
	for _, ev := range events {
		if ev.Type == agents.EventTurnEnded {
			statuses = append(statuses, ev.Status)
		}
	}
	if got := strings.Join(statuses, ","); got != "interrupted,completed,completed" {
		t.Fatalf("statuses %s", got)
	}
}

func TestFailureEndsTurnAndNextResumes(t *testing.T) {
	prompts := 0
	claude := &fake.Harness{Resumable: true, Script: func(string) fake.Reply {
		prompts++
		if prompts == 2 {
			return fake.Reply{Err: errors.New("the agent exited")}
		}
		return fake.Reply{}
	}}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	e.m.Send(pr, "", "one", agents.TurnContext{})
	e.wait(t, ended(1))
	e.m.Send(pr, "", "two", agents.TurnContext{})
	events := e.wait(t, func(ev []agents.Event) bool {
		return ended(2)(ev) && ev[len(ev)-1].Type == agents.EventChat
	})
	last := events[len(events)-1]
	end := events[len(events)-2]
	if end.Status != agents.TurnFailed || end.Error != "the agent exited" || last.Chat.Status != agents.StatusFailed {
		t.Fatalf("end %+v, state %+v", end, last.Chat)
	}
	if claude.Closed() != 1 {
		t.Fatal("the failed session was not closed")
	}
	// The next turn resumes the session that had answered before.
	e.m.Send(pr, "", "three", agents.TurnContext{})
	e.wait(t, ended(3))
	if s := claude.Starts(); len(s) != 2 || s[1].Resume != "fake-1" {
		t.Fatalf("starts %+v", s)
	}
}

func TestHarnessChangeHandsOver(t *testing.T) {
	claude := &fake.Harness{Script: func(string) fake.Reply {
		return fake.Reply{Events: append(fake.Text("a1", "The retry loop is in upload."), agents.Event{
			Type: agents.EventItemCompleted, Item: &agents.Item{ID: "c1", Kind: agents.KindTool, Title: "graphvim tab_put", Status: agents.ToolCompleted},
		})}
	}}
	codex := &fake.Harness{}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude, "codex": codex})
	e.m.Send(pr, "", "where is the retry?", agents.TurnContext{})
	e.wait(t, ended(1))
	if err := e.m.SetAgent(pr, "nope", ""); err == nil {
		t.Fatal("an unknown harness was taken")
	}
	if err := e.m.SetAgent(pr, "codex", "gpt-5"); err != nil {
		t.Fatal(err)
	}
	if claude.Closed() == 0 {
		time.Sleep(50 * time.Millisecond)
	}
	if claude.Closed() != 1 {
		t.Fatal("the old harness's session was not closed")
	}
	e.m.Send(pr, "", "and the backoff?", agents.TurnContext{})
	e.wait(t, ended(2))
	p := codex.Prompts()[0]
	for _, part := range []string{"Reviewer: where is the retry?", "Agent: The retry loop is in upload.", "graphvim tab_put", "and the backoff?"} {
		if !strings.Contains(p, part) {
			t.Errorf("the handover lacks %q:\n%s", part, p)
		}
	}
	if strings.Count(p, "and the backoff?") != 1 {
		t.Errorf("the new message is in the handover too:\n%s", p)
	}
	if s := codex.Starts()[0]; s.Model != "gpt-5" || s.Resume != "" {
		t.Fatalf("codex start %+v", s)
	}
	state, _ := e.m.State(pr)
	if state.Harness != "codex" || state.Model != "gpt-5" {
		t.Fatalf("state %+v", state)
	}
	// A model change reaches the session before its next turn.
	if err := e.m.SetAgent(pr, "codex", "gpt-5-mini"); err != nil {
		t.Fatal(err)
	}
	if m := codex.SetModels(); len(m) != 0 {
		t.Fatalf("switched before a turn: %v", m)
	}
	e.m.Send(pr, "", "and now?", agents.TurnContext{})
	e.wait(t, ended(3))
	if m := codex.SetModels(); len(m) != 1 || m[0] != "gpt-5-mini" {
		t.Fatalf("set models %v", m)
	}
}

func TestHandoverLeavesOutLaterMessages(t *testing.T) {
	release := make(chan struct{})
	claude := &fake.Harness{Script: func(string) fake.Reply { return fake.Reply{Events: fake.Text("a1", "Claude's answer.")} }}
	codex := &fake.Harness{Script: func(p string) fake.Reply {
		if strings.HasSuffix(p, "second") {
			return fake.Reply{Before: func() { <-release }}
		}
		return fake.Reply{}
	}}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude, "codex": codex})
	e.m.Send(pr, "", "first", agents.TurnContext{})
	e.wait(t, ended(1))
	e.m.SetAgent(pr, "codex", "")
	e.m.Send(pr, "", "second", agents.TurnContext{})
	e.m.Send(pr, "", "third", agents.TurnContext{})
	close(release)
	e.wait(t, ended(3))
	p := codex.Prompts()[0]
	if !strings.Contains(p, "Reviewer: first") || strings.Contains(p, "third") {
		t.Fatalf("handover:\n%s", p)
	}
}

func TestStopEndsATurnTheAgentIgnores(t *testing.T) {
	claude := &fake.Harness{Script: func(string) fake.Reply {
		return fake.Reply{Hold: true, Deaf: true}
	}}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	e.m.StopGrace = 20 * time.Millisecond
	e.m.Send(pr, "", "hang", agents.TurnContext{})
	e.wait(t, func([]agents.Event) bool { return len(claude.Prompts()) == 1 })
	e.m.Interrupt(pr)
	events := e.wait(t, ended(1))
	if end := events[len(events)-2]; end.Type != agents.EventTurnEnded || end.Status != agents.TurnInterrupted {
		t.Fatalf("events %s", types(events))
	}
	if claude.Closed() != 1 {
		t.Fatal("the agent was not stopped")
	}
}

func TestStopBeforeTheFirstPromptKeepsThePreamble(t *testing.T) {
	var e *env
	claude := &fake.Harness{Resumable: true}
	claude.Script = func(string) fake.Reply { return fake.Reply{} }
	e = newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	// The stop lands while the worktree is prepared for the first turn.
	workdir := e.m.Workdir
	e.m.Workdir = func(ctx context.Context, p paths.PR) (string, error) {
		if len(claude.Starts()) == 0 {
			e.m.Interrupt(pr)
		}
		return workdir(ctx, p)
	}
	e.m.Send(pr, "", "one", agents.TurnContext{})
	e.wait(t, ended(1))
	// The session never had a prompt, so its id is not kept: a daemon
	// started again does not resume it without the preamble.
	if state, _ := e.m.State(pr); state.Session != "" {
		t.Fatalf("kept the unprompted session %q", state.Session)
	}
	e.m.Send(pr, "", "two", agents.TurnContext{})
	e.wait(t, ended(2))
	if p := claude.Prompts(); len(p) != 1 || !strings.Contains(p[0], "acme/api#128") {
		t.Fatalf("prompts %q", p)
	}
	if state, _ := e.m.State(pr); state.Session != "fake-1" {
		t.Fatalf("session %q after its first prompt", state.Session)
	}
	e.m.SetAgent(pr, "claude", "opus")
	if err := e.m.SetAgent(pr, "claude", ""); err == nil {
		t.Fatal("an empty model was taken for a running harness")
	}
}

func TestFailedFirstPromptIsNotResumed(t *testing.T) {
	fail := true
	claude := &fake.Harness{Resumable: true, Script: func(string) fake.Reply {
		if fail {
			fail = false
			return fake.Reply{Err: errors.New("the agent refused the prompt")}
		}
		return fake.Reply{}
	}}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	e.m.Send(pr, "", "one", agents.TurnContext{})
	e.wait(t, ended(1))
	if state, _ := e.m.State(pr); state.Session != "" {
		t.Fatalf("kept session %q whose first prompt failed", state.Session)
	}
	e.m.Send(pr, "", "two", agents.TurnContext{})
	e.wait(t, ended(2))
	starts, prompts := claude.Starts(), claude.Prompts()
	if starts[1].Resume != "" || !strings.Contains(prompts[1], "acme/api#128") {
		t.Fatalf("second start %+v, prompt %q", starts[1], prompts[1])
	}
}

func TestReasoningIsAppliedBeforeTheNextPrompt(t *testing.T) {
	h := &fake.Harness{Models: []agents.Model{{ID: "opus"}}, Model: "opus", Levels: []agents.Model{{ID: "high"}, {ID: "low"}}, Reasoning: "low"}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": h})
	e.m.Send(pr, "", "first", agents.TurnContext{})
	e.wait(t, ended(1))
	if err := e.m.SetReasoning(pr, "claude", "opus", "invalid"); err == nil {
		t.Fatal("accepted an unavailable level")
	}
	if err := e.m.SetReasoning(pr, "claude", "opus", "high"); err != nil {
		t.Fatal(err)
	}
	// A provider refresh before send must preserve a still-valid choice.
	h.Starts()[0].OptionsChanged()
	if state, _ := e.m.State(pr); state.Reasoning != "high" || h.Reasoning != "low" {
		t.Fatalf("before next prompt: %+v, session %q", state, h.Reasoning)
	}
	e.m.Send(pr, "", "second", agents.TurnContext{})
	e.wait(t, ended(2))
	if h.Reasoning != "high" {
		t.Fatalf("session reasoning %q", h.Reasoning)
	}
	if err := e.m.SetAgent(pr, "codex", ""); err != nil {
		t.Fatal(err)
	}
	if state, _ := e.m.State(pr); state.Reasoning != "" || len(state.Levels) != 0 {
		t.Fatal("carried reasoning across providers")
	}
}

func TestWarmRefreshesReasoningBeforePrompt(t *testing.T) {
	h := &fake.Harness{Models: []agents.Model{{ID: "sonnet"}, {ID: "opus"}}, Levels: []agents.Model{{ID: "low"}}, Reasoning: "low"}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": h})
	e.m.Send(pr, "", "first", agents.TurnContext{})
	e.wait(t, ended(1))
	if err := e.m.SetAgent(pr, "claude", "opus"); err != nil {
		t.Fatal(err)
	}
	if err := e.m.SetReasoning(pr, "claude", "opus", "low"); err == nil {
		t.Fatal("accepted the previous model's level")
	}
	h.Reasoning, h.Levels = "high", []agents.Model{{ID: "high"}, {ID: "max"}}
	if err := e.m.Warm(pr); err != nil {
		t.Fatal(err)
	}
	e.wait(t, func([]agents.Event) bool {
		s, _ := e.m.State(pr)
		return s.Model == "opus" && s.Reasoning == "high" && len(s.Levels) == 2
	})
	if err := e.m.SetReasoning(pr, "claude", "opus", "max"); err != nil {
		t.Fatal(err)
	}
	e.m.Send(pr, "", "second", agents.TurnContext{})
	e.wait(t, ended(2))
	if h.Reasoning != "max" {
		t.Fatal("first prompt on opus did not use max")
	}
	h.Reasoning, h.Levels = "auto", []agents.Model{{ID: "auto"}}
	h.Starts()[0].OptionsChanged()
	if s, _ := e.m.State(pr); s.Reasoning != "auto" || len(s.Levels) != 1 || s.Levels[0].ID != "auto" {
		t.Fatalf("idle update: %+v", s)
	}
}

func TestWarmStartsTheAgentWithAModel(t *testing.T) {
	models := []agents.Model{{ID: "sonnet", Name: "Sonnet"}, {ID: "opus", Name: "Opus"}}
	claude := &fake.Harness{Models: models, Model: "opus"}
	codex := &fake.Harness{Models: models, Model: "sonnet"}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude, "codex": codex})
	// Opening the panel starts the agent: its models, and the one its own
	// config chose, show before any message, without switching it.
	if err := e.m.Warm(pr); err != nil {
		t.Fatal(err)
	}
	e.wait(t, func([]agents.Event) bool {
		state, _ := e.m.State(pr)
		return state.Model == "opus" && len(state.Models) == 2
	})
	if m := claude.SetModels(); len(m) != 0 {
		t.Fatalf("set models %v", m)
	}
	// A second warm-up and the first message share the one session, which
	// still gets the preamble.
	e.m.Warm(pr)
	e.m.Send(pr, "", "hi", agents.TurnContext{})
	e.wait(t, ended(1))
	if n := len(claude.Starts()); n != 1 {
		t.Fatalf("%d starts", n)
	}
	if p := claude.Prompts(); !strings.Contains(p[0], "acme/api#128") {
		t.Fatalf("prompt %q", p[0])
	}
	// Another harness starts on the model its own config chose.
	e.m.SetAgent(pr, "codex", "")
	e.m.Warm(pr)
	e.wait(t, func([]agents.Event) bool {
		state, _ := e.m.State(pr)
		return state.Harness == "codex" && state.Model == "sonnet"
	})
	if m := codex.SetModels(); len(m) != 0 {
		t.Fatalf("codex set models %v", m)
	}
}

// The agent's slash commands show once it started, and again when it says
// new ones; a harness switch drops them.
func TestCommandsShowForTheComposer(t *testing.T) {
	claude := &fake.Harness{Commands: []agents.Command{{Name: "review"}}}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude, "codex": {}})
	if err := e.m.Warm(pr); err != nil {
		t.Fatal(err)
	}
	e.wait(t, func([]agents.Event) bool {
		state, _ := e.m.State(pr)
		return len(state.Commands) == 1
	})
	claude.Commands = []agents.Command{{Name: "review"}, {Name: "compact"}}
	claude.Starts()[0].OptionsChanged()
	if state, _ := e.m.State(pr); len(state.Commands) != 2 || state.Commands[1].Name != "compact" {
		t.Fatalf("commands %v", state.Commands)
	}
	e.m.SetAgent(pr, "codex", "")
	if state, _ := e.m.State(pr); state.Commands != nil {
		t.Fatalf("commands after switch %v", state.Commands)
	}
}

// A harness switched to while the one before starts (the panel warming
// it) gets the next message; the one before is closed unprompted.
func TestHarnessSwitchedWhileStarting(t *testing.T) {
	claude := &fake.Harness{Hold: make(chan struct{})}
	codex := &fake.Harness{}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude, "codex": codex})
	if err := e.m.Warm(pr); err != nil {
		t.Fatal(err)
	}
	e.wait(t, func([]agents.Event) bool { return len(claude.Starts()) == 1 })
	if err := e.m.SetAgent(pr, "codex", ""); err != nil {
		t.Fatal(err)
	}
	close(claude.Hold)
	e.m.Send(pr, "", "hi", agents.TurnContext{})
	e.wait(t, ended(1))
	if len(claude.Prompts()) != 0 || len(codex.Prompts()) != 1 {
		t.Fatalf("claude %q, codex %q", claude.Prompts(), codex.Prompts())
	}
	e.wait(t, func([]agents.Event) bool { return claude.Closed() == 1 })
}

// Switched away and back while it starts, the harness starts again: the
// session it was starting is of the choice before.
func TestHarnessSwitchedBackWhileStarting(t *testing.T) {
	claude := &fake.Harness{Hold: make(chan struct{})}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude, "codex": {}})
	e.m.Warm(pr)
	e.wait(t, func([]agents.Event) bool { return len(claude.Starts()) == 1 })
	e.m.SetAgent(pr, "codex", "")
	e.m.SetAgent(pr, "claude", "opus")
	close(claude.Hold)
	e.m.Send(pr, "", "hi", agents.TurnContext{})
	e.wait(t, ended(1))
	if n := len(claude.Starts()); n != 2 {
		t.Fatalf("%d starts", n)
	}
	e.wait(t, func([]agents.Event) bool { return claude.Closed() == 1 })
}

func TestHarnessChangeRefusedWhileRunning(t *testing.T) {
	claude := &fake.Harness{Script: func(string) fake.Reply { return fake.Reply{Hold: true} }}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude, "codex": {}})
	e.m.Send(pr, "", "slow", agents.TurnContext{})
	e.wait(t, func(ev []agents.Event) bool { return len(claude.Prompts()) == 1 })
	if err := e.m.SetAgent(pr, "codex", ""); !errors.Is(err, agents.ErrBusy) {
		t.Fatalf("err %v", err)
	}
	e.m.Interrupt(pr)
	e.wait(t, ended(1))
}

func TestRestartEndsAnOpenTurn(t *testing.T) {
	dir := t.TempDir()
	// A turn running, one queued after it, and a line the crash cut short.
	line := `{"seq":1,"at":"2026-01-01T00:00:00Z","type":"turn.started","turn":"t1","text":"hi","context":{}}` + "\n" +
		`{"seq":2,"at":"2026-01-01T00:00:00Z","type":"turn.queued","turn":"t2","text":"and","context":{}}` + "\n" +
		`{"seq":3,"at":"2026`
	if err := os.WriteFile(filepath.Join(dir, "chat.jsonl"), []byte(line), 0o600); err != nil {
		t.Fatal(err)
	}
	e := newEnv(t, dir, map[string]*fake.Harness{"claude": {}})
	events, err := e.m.Events(pr, 0)
	if err != nil {
		t.Fatal(err)
	}
	if got := types(events); got != "turn.started turn.queued turn.ended:failed turn.ended:failed" || events[3].Seq != 4 {
		t.Fatalf("events %s", got)
	}
	// The recovery's lines are whole: a daemon started again reads them.
	again := newEnv(t, dir, map[string]*fake.Harness{"claude": {}})
	if reread, _ := again.m.Events(pr, 0); len(reread) != 4 {
		t.Fatalf("reread %s", types(reread))
	}
}

func TestMCPTokenAndShow(t *testing.T) {
	var e *env
	shown := make(chan error, 1)
	claude := &fake.Harness{Script: func(string) fake.Reply {
		return fake.Reply{Before: func() {
			got, ok := e.m.PROf(e.tokens[0])
			if !ok || got != pr {
				shown <- errors.New("the session's token does not name its PR")
				return
			}
			shown <- e.m.Show(pr, agents.Item{Kind: agents.KindCite, Refs: []agents.Cite{{Path: "api/retry.go", Side: "RIGHT", Lines: []int{42, 42}}}})
		}}
	}}
	e = newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude, "codex": {}})
	if _, ok := e.m.PROf("nope"); ok {
		t.Fatal("an unknown token names a PR")
	}
	if err := e.m.Show(pr, agents.Item{Kind: agents.KindCite}); !errors.Is(err, agents.ErrNoTurn) {
		t.Fatalf("show outside a turn: %v", err)
	}
	e.m.Send(pr, "", "cite it", agents.TurnContext{Tab: "review"})
	if err := <-shown; err != nil {
		t.Fatal(err)
	}
	events := e.wait(t, ended(1))
	if !strings.Contains(types(events), "item.completed chat.updated:running turn.ended") {
		t.Fatalf("events %s", types(events))
	}
	// A new harness's session gets a new token; the old one names nothing.
	e.m.SetAgent(pr, "codex", "")
	if _, ok := e.m.PROf(e.tokens[0]); ok {
		t.Fatal("the closed session's token still names the PR")
	}
}

// Release lets a PR's worktree go: not while a turn runs; after, it stops
// the agent, and the next message starts another.
func TestReleaseStopsAnIdleAgent(t *testing.T) {
	claude := &fake.Harness{Script: func(p string) fake.Reply { return fake.Reply{Hold: strings.HasSuffix(p, "slow")} }}
	e := newEnv(t, t.TempDir(), map[string]*fake.Harness{"claude": claude})
	if !e.m.Release(pr) {
		t.Fatal("a PR with no chat open is not released")
	}
	e.m.Send(pr, "", "slow", agents.TurnContext{})
	e.wait(t, func([]agents.Event) bool { return len(claude.Prompts()) == 1 })
	if e.m.Release(pr) {
		t.Fatal("released while a turn runs")
	}
	e.m.Interrupt(pr)
	e.wait(t, ended(1))
	if !e.m.Release(pr) {
		t.Fatal("an idle agent is not released")
	}
	e.m.Send(pr, "", "fast", agents.TurnContext{})
	e.wait(t, ended(2))
	if n := len(claude.Starts()); n != 2 {
		t.Fatalf("%d starts", n)
	}
}
