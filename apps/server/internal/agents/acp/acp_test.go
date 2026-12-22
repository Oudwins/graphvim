package acp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
)

// The test binary run with ACP_FAKE set is a fake ACP agent (see fakeAgent);
// ACP_FAKE is the scenario.
func TestMain(m *testing.M) {
	if mode := os.Getenv("ACP_FAKE"); mode != "" {
		fakeAgent(mode)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// fakeAgent answers ACP on stdin and stdout. The prompt's text picks what a
// turn does:
//
//	stream  two message chunks, a thought, a tool call that asks for
//	        permission and completes, a plan, one more message chunk
//	wait    nothing until session/cancel, then stopReason cancelled
//	crash   writes to stderr and exits
//	model   one message chunk naming the current model
//	mode    one message chunk naming the current permission mode
//	look    one message chunk naming each image sent after the text
//
// Mode "nomodel" has no session/set_model; mode "image" takes images.
func fakeAgent(mode string) {
	out := json.NewEncoder(os.Stdout)
	var writeMu sync.Mutex
	write := func(v any) {
		writeMu.Lock()
		defer writeMu.Unlock()
		out.Encode(v)
	}
	respond := func(id json.RawMessage, result any) {
		write(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
	}
	fail := func(id json.RawMessage, code int, msg string) {
		write(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": msg}})
	}
	session := "s1"
	model := "sonnet"
	permission := "auto"
	update := func(u map[string]any) {
		write(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{"sessionId": session, "update": u}})
	}
	text := func(kind, t string) map[string]any {
		return map[string]any{"sessionUpdate": kind, "content": map[string]any{"type": "text", "text": t}}
	}
	replies := map[string]chan json.RawMessage{}
	var repliesMu sync.Mutex
	cancel := make(chan struct{}, 1)
	ask := func(id string, method string, params any) json.RawMessage {
		ch := make(chan json.RawMessage, 1)
		repliesMu.Lock()
		replies[id] = ch
		repliesMu.Unlock()
		write(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
		return <-ch
	}

	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 1<<20), 1<<20)
	for in.Scan() {
		var m struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
			Result json.RawMessage `json:"result"`
		}
		if json.Unmarshal(in.Bytes(), &m) != nil {
			continue
		}
		if m.Method == "" {
			var id string
			json.Unmarshal(m.ID, &id)
			repliesMu.Lock()
			ch := replies[id]
			repliesMu.Unlock()
			if ch != nil {
				ch <- m.Result
			}
			continue
		}
		switch m.Method {
		case "initialize":
			var p struct {
				ProtocolVersion    int `json:"protocolVersion"`
				ClientCapabilities struct {
					Terminal *bool `json:"terminal"`
				} `json:"clientCapabilities"`
			}
			json.Unmarshal(m.Params, &p)
			if p.ProtocolVersion != 1 || p.ClientCapabilities.Terminal == nil || *p.ClientCapabilities.Terminal {
				fail(m.ID, -32602, "bad initialize")
				continue
			}
			respond(m.ID, map[string]any{"protocolVersion": 1, "agentCapabilities": map[string]any{
				"loadSession": true, "promptCapabilities": map[string]bool{"image": mode == "image"},
			}})
		case "session/new":
			var p struct {
				Cwd        string `json:"cwd"`
				MCPServers []struct {
					Name    string   `json:"name"`
					Command string   `json:"command"`
					Args    []string `json:"args"`
					Env     []struct {
						Name  string `json:"name"`
						Value string `json:"value"`
					} `json:"env"`
				} `json:"mcpServers"`
			}
			json.Unmarshal(m.Params, &p)
			wd, _ := os.Getwd()
			if p.Cwd == "" || wd != p.Cwd || len(p.MCPServers) != 1 || p.MCPServers[0].Name != "graphvim" ||
				len(p.MCPServers[0].Env) != 1 || p.MCPServers[0].Env[0].Name != "GRAPHVIM_CHAT_TOKEN" || p.MCPServers[0].Args == nil {
				fail(m.ID, -32602, fmt.Sprintf("bad session/new: %s (wd %s)", m.Params, wd))
				continue
			}
			if mode == "config" {
				respond(m.ID, map[string]any{"sessionId": session, "configOptions": []map[string]any{
					{"id": "effort", "category": "thought_level", "currentValue": "medium", "options": []map[string]string{{"value": "high", "name": "High"}, {"value": "medium", "name": "Medium"}}},
					{"id": "mode", "category": "mode", "type": "select", "currentValue": permission, "options": []map[string]string{{"value": "auto", "name": "Auto"}, {"value": "bypassPermissions", "name": "Bypass permissions"}}},
					{"id": "model", "category": "model", "type": "select", "currentValue": model, "options": []map[string]any{
						{"value": "sonnet", "name": "Sonnet"},
						{"group": "more", "name": "More", "options": []map[string]string{{"value": "opus", "name": "Opus"}}},
					}},
				}})
				continue
			}
			var levels []map[string]any
			if mode == "levels" {
				levels = []map[string]any{{"id": "effort", "category": "thought_level", "currentValue": "low", "options": []map[string]string{{"value": "low"}}}}
			}
			respond(m.ID, map[string]any{"sessionId": session, "configOptions": levels, "models": map[string]any{
				"availableModels": []map[string]string{{"modelId": "opus", "name": "Opus"}, {"modelId": "sonnet", "name": "Sonnet"}},
				"currentModelId":  model,
			}})
			// As claude-agent-acp, the commands after session/new's answer.
			if mode == "commands" {
				update(map[string]any{"sessionUpdate": "available_commands_update", "availableCommands": []map[string]any{
					{"name": "review", "description": "Review a PR", "input": map[string]string{"hint": "PR number"}},
					{"name": "compact", "description": "Compact the conversation"},
				}})
			}
		case "session/load":
			var p struct {
				SessionID string `json:"sessionId"`
			}
			json.Unmarshal(m.Params, &p)
			if p.SessionID != "old" {
				fail(m.ID, -32002, "no such session")
				continue
			}
			session = "old"
			// The history, replayed before the answer.
			update(text("user_message_chunk", "earlier question"))
			update(text("agent_message_chunk", "earlier answer"))
			respond(m.ID, map[string]any{})
		case "session/set_config_option":
			var p struct {
				ConfigID string `json:"configId"`
				Value    string `json:"value"`
			}
			json.Unmarshal(m.Params, &p)
			if mode == "config" && p.ConfigID == "effort" && p.Value == "high" {
				respond(m.ID, map[string]any{"configOptions": []map[string]any{
					{"id": "effort", "category": "thought_level", "currentValue": "high", "options": []map[string]string{{"value": "high", "name": "High"}}},
				}})
				continue
			}
			if mode == "config" && p.ConfigID == "mode" {
				permission = p.Value
				respond(m.ID, map[string]any{})
				continue
			}
			if mode != "config" || p.ConfigID != "model" {
				fail(m.ID, -32602, "bad config option")
				continue
			}
			model = p.Value
			update(map[string]any{"sessionUpdate": "config_option_update", "configOptions": []map[string]any{
				{"id": "effort", "category": "thought_level", "currentValue": "max", "options": []map[string]string{{"value": "max", "name": "Max"}}},
			}})
			respond(m.ID, map[string]any{})
		case "session/set_model":
			if mode == "nomodel" || mode == "config" {
				fail(m.ID, -32601, "Method not found")
				continue
			}
			var p struct {
				ModelID string `json:"modelId"`
			}
			json.Unmarshal(m.Params, &p)
			model = p.ModelID
			respond(m.ID, map[string]any{})
		case "session/cancel":
			cancel <- struct{}{}
		case "session/prompt":
			var p struct {
				Prompt []struct {
					Type     string `json:"type"`
					Text     string `json:"text"`
					MimeType string `json:"mimeType"`
					Data     string `json:"data"`
				} `json:"prompt"`
			}
			json.Unmarshal(m.Params, &p)
			id := m.ID
			first := p.Prompt[0]
			go func() {
				switch first.Text {
				case "look":
					seen := []string{}
					for _, b := range p.Prompt[1:] {
						seen = append(seen, b.Type+" "+b.MimeType+" "+b.Data)
					}
					update(text("agent_message_chunk", strings.Join(seen, ", ")))
					respond(id, map[string]any{"stopReason": "end_turn"})
				case "stream":
					update(text("agent_message_chunk", "Hel"))
					update(text("agent_message_chunk", "lo"))
					update(text("agent_thought_chunk", "hmm"))
					update(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Read a.go", "kind": "read", "status": "pending", "rawInput": map[string]any{"path": "a.go"}})
					answer := ask("p1", "session/request_permission", map[string]any{
						"sessionId": session,
						"toolCall":  map[string]any{"toolCallId": "t1", "title": "Read a.go"},
						"options": []map[string]string{
							{"optionId": "once", "name": "Allow", "kind": "allow_once"},
							{"optionId": "always", "name": "Always", "kind": "allow_always"},
							{"optionId": "no", "name": "Reject", "kind": "reject_once"},
						},
					})
					var a struct {
						Outcome struct {
							Outcome  string `json:"outcome"`
							OptionID string `json:"optionId"`
						} `json:"outcome"`
					}
					json.Unmarshal(answer, &a)
					if a.Outcome.Outcome != "selected" || a.Outcome.OptionID != "always" {
						fail(id, -32000, "permission not granted: "+string(answer))
						return
					}
					// A request graphvim does not offer.
					fsAnswer := ask("f1", "fs/read_text_file", map[string]any{"sessionId": session, "path": "a.go"})
					_ = fsAnswer
					update(map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed",
						"content": []map[string]any{{"type": "content", "content": map[string]any{"type": "text", "text": "package a"}}}})
					update(map[string]any{"sessionUpdate": "plan", "entries": []map[string]string{{"content": "read", "status": "completed", "priority": "high"}}})
					update(text("agent_message_chunk", "Done"))
					respond(id, map[string]any{"stopReason": "end_turn"})
				case "wait":
					update(text("agent_message_chunk", "working"))
					<-cancel
					respond(id, map[string]any{"stopReason": "cancelled"})
				case "crash":
					update(text("agent_message_chunk", "about to fall"))
					fmt.Fprintln(os.Stderr, "boom: out of cheese")
					os.Exit(3)
				case "model":
					update(text("agent_message_chunk", model))
					respond(id, map[string]any{"stopReason": "end_turn"})
				case "mode":
					update(text("agent_message_chunk", permission))
					respond(id, map[string]any{"stopReason": "end_turn"})
				}
			}()
		default:
			fail(m.ID, -32601, "Method not found")
		}
	}
}

// recorder keeps the emitted events.
type recorder struct {
	mu     sync.Mutex
	events []agents.Event
}

func (r *recorder) emit(e agents.Event) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, e)
}

// wait returns once n events were emitted.
func (r *recorder) wait(t *testing.T, n int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		r.mu.Lock()
		got := len(r.events)
		r.mu.Unlock()
		if got >= n {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d events, want %d", got, n)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (r *recorder) take() []agents.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := r.events
	r.events = nil
	return out
}

func harness(t *testing.T, mode string) Harness {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return Harness{Command: []string{self}, Env: []string{"ACP_FAKE=" + mode}}
}

func options(t *testing.T) agents.StartOptions {
	return agents.StartOptions{
		Cwd: t.TempDir(),
		MCPServers: []agents.MCPServer{{
			Name: "graphvim", Command: "graphvim", Args: []string{"mcp"},
			Env: map[string]string{"GRAPHVIM_CHAT_TOKEN": "secret"},
		}},
	}
}

func startSession(t *testing.T, h Harness, o agents.StartOptions) (agents.Session, *recorder) {
	t.Helper()
	rec := &recorder{}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	s, err := h.Start(ctx, o, rec.emit)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s, rec
}

// shape is an event without the parts a test does not pin down.
func shape(e agents.Event) string {
	switch {
	case e.Item != nil:
		it := e.Item
		s := fmt.Sprintf("%s %s", e.Type, it.Kind)
		switch it.Kind {
		case agents.KindTool:
			s += fmt.Sprintf(" %s %s %q %s %q %q", it.ID, it.Tool, it.Title, it.Status, it.Input, it.Output)
		case agents.KindPlan:
			s += fmt.Sprintf(" %v", it.Steps)
		default:
			s += fmt.Sprintf(" %q", it.Text)
		}
		return s
	default:
		return fmt.Sprintf("%s %q", e.Type, e.Text)
	}
}

func TestNewSessionAndStream(t *testing.T) {
	s, rec := startSession(t, harness(t, "full"), options(t))
	if s.ID() != "s1" || s.Resumed() {
		t.Fatalf("id %q resumed %v", s.ID(), s.Resumed())
	}
	want := []agents.Model{{ID: "opus", Name: "Opus"}, {ID: "sonnet", Name: "Sonnet"}}
	if !reflect.DeepEqual(s.Models(), want) {
		t.Fatalf("models %v", s.Models())
	}
	if err := s.Prompt(context.Background(), "stream", nil); err != nil {
		t.Fatal(err)
	}
	events := rec.take()
	got := []string{}
	for _, e := range events {
		got = append(got, shape(e))
	}
	wantShapes := []string{
		`item.started text ""`,
		`item.delta "Hel"`,
		`item.delta "lo"`,
		`item.completed text "Hello"`,
		`item.started reasoning ""`,
		`item.delta "hmm"`,
		`item.completed reasoning "hmm"`,
		`item.started tool t1 read "Read a.go" pending "{\"path\":\"a.go\"}" ""`,
		`item.updated tool t1 read "Read a.go" completed "{\"path\":\"a.go\"}" "package a"`,
		`item.completed tool t1 read "Read a.go" completed "{\"path\":\"a.go\"}" "package a"`,
		`item.started plan [{read completed}]`,
		`item.updated plan [{read completed}]`,
		`item.started text ""`,
		`item.delta "Done"`,
		`item.completed text "Done"`,
		`item.completed plan [{read completed}]`,
	}
	if strings.Join(got, "\n") != strings.Join(wantShapes, "\n") {
		t.Fatalf("events:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(wantShapes, "\n"))
	}
	// Deltas name the item they stream into; two text items differ.
	if events[1].ItemID != events[0].Item.ID || events[12].Item.ID == events[0].Item.ID {
		t.Fatalf("item ids: %q %q %q", events[0].Item.ID, events[1].ItemID, events[12].Item.ID)
	}
}

func TestCancel(t *testing.T) {
	s, rec := startSession(t, harness(t, "full"), options(t))
	done := make(chan error, 1)
	go func() { done <- s.Prompt(context.Background(), "wait", nil) }()
	rec.wait(t, 1)
	s.Cancel()
	select {
	case err := <-done:
		if !errors.Is(err, agents.ErrInterrupted) {
			t.Fatalf("err %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("prompt did not return after cancel")
	}
	events := rec.take()
	if last := events[len(events)-1]; last.Type != agents.EventItemCompleted || last.Item.Text != "working" {
		t.Fatalf("last event %s", shape(last))
	}
}

func TestContextCancelsTurn(t *testing.T) {
	s, _ := startSession(t, harness(t, "full"), options(t))
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	if err := s.Prompt(ctx, "wait", nil); !errors.Is(err, agents.ErrInterrupted) {
		t.Fatalf("err %v", err)
	}
}

// Images go to an agent that takes them as image blocks after the text;
// an agent that does not take them is not sent the turn.
func TestPromptWithImages(t *testing.T) {
	images := []agents.ImageData{{MimeType: "image/png", Data: []byte("png!")}, {MimeType: "image/jpeg", Data: []byte("jpg")}}
	s, rec := startSession(t, harness(t, "image"), options(t))
	if err := s.Prompt(context.Background(), "look", images); err != nil {
		t.Fatal(err)
	}
	events := rec.take()
	got := shape(events[len(events)-1])
	if want := `item.completed text "image image/png cG5nIQ==, image image/jpeg anBn"`; got != want {
		t.Fatalf("got %s\nwant %s", got, want)
	}
	plain, _ := startSession(t, harness(t, "full"), options(t))
	if err := plain.Prompt(context.Background(), "look", images); err == nil || !strings.Contains(err.Error(), "does not take images") {
		t.Fatalf("err %v", err)
	}
}

func TestResume(t *testing.T) {
	o := options(t)
	o.Resume = "old"
	s, rec := startSession(t, harness(t, "full"), o)
	if s.ID() != "old" || !s.Resumed() {
		t.Fatalf("id %q resumed %v", s.ID(), s.Resumed())
	}
	if err := s.Prompt(context.Background(), "model", nil); err != nil {
		t.Fatal(err)
	}
	for _, e := range rec.take() {
		if strings.Contains(e.Text, "earlier") || e.Item != nil && strings.Contains(e.Item.Text, "earlier") {
			t.Fatalf("replayed history emitted: %s", shape(e))
		}
	}
}

func TestResumeFallsBackToNew(t *testing.T) {
	o := options(t)
	o.Resume = "gone"
	s, _ := startSession(t, harness(t, "full"), o)
	if s.ID() != "s1" || s.Resumed() {
		t.Fatalf("id %q resumed %v", s.ID(), s.Resumed())
	}
}

func TestCrash(t *testing.T) {
	s, rec := startSession(t, harness(t, "full"), options(t))
	err := s.Prompt(context.Background(), "crash", nil)
	if err == nil || !strings.Contains(err.Error(), "boom: out of cheese") {
		t.Fatalf("err %v", err)
	}
	events := rec.take()
	if last := events[len(events)-1]; last.Type != agents.EventItemCompleted || last.Item.Text != "about to fall" {
		t.Fatalf("last event %s", shape(last))
	}
	// The process is gone: the next turn fails at once with the same story.
	if err := s.Prompt(context.Background(), "model", nil); err == nil || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("second prompt: %v", err)
	}
}

func TestSetModel(t *testing.T) {
	o := options(t)
	o.Model = "opus"
	s, rec := startSession(t, harness(t, "full"), o)
	if err := s.Prompt(context.Background(), "model", nil); err != nil {
		t.Fatal(err)
	}
	if e := rec.take()[1]; e.Text != "opus" {
		t.Fatalf("model after start: %s", shape(e))
	}
	if err := s.SetModel(context.Background(), "sonnet"); err != nil {
		t.Fatal(err)
	}
	if err := s.Prompt(context.Background(), "model", nil); err != nil {
		t.Fatal(err)
	}
	if e := rec.take()[1]; e.Text != "sonnet" {
		t.Fatalf("model after SetModel: %s", shape(e))
	}
}

func TestModelConfigOption(t *testing.T) {
	o := options(t)
	o.Model = "opus"
	s, rec := startSession(t, harness(t, "config"), o)
	want := []agents.Model{{ID: "sonnet", Name: "Sonnet"}, {ID: "opus", Name: "Opus"}}
	if !reflect.DeepEqual(s.Models(), want) {
		t.Fatalf("models %v", s.Models())
	}
	if err := s.Prompt(context.Background(), "model", nil); err != nil {
		t.Fatal(err)
	}
	if e := rec.take()[1]; e.Text != "opus" {
		t.Fatalf("model after start: %s", shape(e))
	}
}

// A session starts in the agent's full access mode, not its default auto
// mode, whose classifier can refuse a call before graphvim is asked.
func TestFullAccessMode(t *testing.T) {
	s, rec := startSession(t, harness(t, "config"), options(t))
	if err := s.Prompt(context.Background(), "mode", nil); err != nil {
		t.Fatal(err)
	}
	if e := rec.take()[1]; e.Text != "bypassPermissions" {
		t.Fatalf("mode after start: %s", shape(e))
	}
}

func TestReasoningConfigOption(t *testing.T) {
	o := options(t)
	changed := false
	o.OptionsChanged = func() { changed = true }
	s, _ := startSession(t, harness(t, "config"), o)
	if current, levels := s.Reasoning(); current != "medium" || len(levels) != 2 || levels[0].Name != "High" {
		t.Fatalf("reasoning %q %v", current, levels)
	}
	if err := s.SetReasoning(context.Background(), "auto"); err == nil {
		t.Fatal("accepted a mode as a reasoning level")
	}
	if err := s.SetReasoning(context.Background(), "high"); err != nil {
		t.Fatal(err)
	}
	if current, levels := s.Reasoning(); current != "high" || len(levels) != 1 {
		t.Fatalf("did not refresh choices: %q %v", current, levels)
	}
	if err := s.SetModel(context.Background(), "opus"); err != nil {
		t.Fatal(err)
	}
	if current, levels := s.Reasoning(); !changed || current != "max" || len(levels) != 1 || levels[0].ID != "max" {
		t.Fatalf("idle config update: %q %v", current, levels)
	}
}

func TestAvailableCommands(t *testing.T) {
	o := options(t)
	changed := make(chan struct{}, 1)
	o.OptionsChanged = func() { changed <- struct{}{} }
	s, _ := startSession(t, harness(t, "commands"), o)
	select {
	case <-changed:
	case <-time.After(10 * time.Second):
		t.Fatal("no commands update")
	}
	want := []agents.Command{{Name: "review", Description: "Review a PR"}, {Name: "compact", Description: "Compact the conversation"}}
	if got := s.Commands(); !reflect.DeepEqual(got, want) {
		t.Fatalf("commands %v", got)
	}
}

func TestModelSwitchWithoutNewOptions(t *testing.T) {
	s, _ := startSession(t, harness(t, "levels"), options(t))
	if level, _ := s.Reasoning(); level != "low" {
		t.Fatalf("initial level %q", level)
	}
	if err := s.SetModel(context.Background(), "opus"); err != nil {
		t.Fatal(err)
	}
	if level, levels := s.Reasoning(); level != "" || len(levels) != 0 {
		t.Fatalf("previous model's options: %q %v", level, levels)
	}
}

func TestSetModelUnsupported(t *testing.T) {
	s, _ := startSession(t, harness(t, "nomodel"), options(t))
	err := s.SetModel(context.Background(), "opus")
	if err == nil || !strings.Contains(err.Error(), "cannot switch models") {
		t.Fatalf("err %v", err)
	}
}

func TestCloseStopsEmitting(t *testing.T) {
	h := harness(t, "full")
	rec := &recorder{}
	s, err := h.Start(context.Background(), options(t), rec.emit)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- s.Prompt(context.Background(), "wait", nil) }()
	rec.wait(t, 1)
	s.Close()
	s.Close()
	n := len(rec.take())
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("prompt succeeded after close")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("prompt still running after close")
	}
	if extra := rec.take(); len(extra) != 0 {
		t.Fatalf("%d events after close (had %d)", len(extra), n)
	}
}

func TestBadCommand(t *testing.T) {
	_, err := Harness{Command: []string{"/nonexistent/acp-agent"}}.Start(context.Background(), options(t), func(agents.Event) {})
	if err == nil {
		t.Fatal("no error")
	}
}
