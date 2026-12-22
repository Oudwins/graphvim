package cli

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/agents/fake"
)

// page sends a request as the page does, and returns the status and body.
func (c *testCLI) page(method, path, body string, header ...string) (int, string) {
	c.t.Helper()
	req, _ := http.NewRequest(method, "http://"+c.addr+path, strings.NewReader(body))
	if method != http.MethodGet {
		req.Header.Set("Origin", "http://"+c.addr)
		req.Header.Set("Content-Type", "application/json")
	}
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(data)
}

// mcp runs `graphvim mcp` on the given JSON-RPC calls and returns each
// answer's text by id.
func (c *testCLI) mcp(token string, calls ...string) map[int]string {
	c.t.Helper()
	c.t.Setenv("GRAPHVIM_PR", "acme/widgets#7")
	c.t.Setenv("GRAPHVIM_CHAT_TOKEN", token)
	c.stdin = strings.Join(calls, "\n") + "\n"
	code, stdout, stderr := c.run("mcp")
	if code != 0 {
		c.t.Fatalf("mcp exit %d: %s", code, stderr)
	}
	out := map[int]string{}
	sc := bufio.NewScanner(strings.NewReader(stdout))
	sc.Buffer(nil, 1<<24)
	for sc.Scan() {
		var msg struct {
			ID     int `json:"id"`
			Result struct {
				Content []struct{ Text string } `json:"content"`
				IsError bool                    `json:"isError"`
				Tools   []struct {
					Name string
					Meta map[string]any `json:"_meta"`
				} `json:"tools"`
				Instr string `json:"instructions"`
			} `json:"result"`
			Error *struct{ Message string } `json:"error"`
		}
		if err := json.Unmarshal(sc.Bytes(), &msg); err != nil {
			c.t.Fatalf("mcp answer %q: %v", sc.Text(), err)
		}
		switch {
		case msg.Error != nil:
			out[msg.ID] = "error: " + msg.Error.Message
		case msg.Result.Instr != "":
			out[msg.ID] = msg.Result.Instr
		case msg.Result.Tools != nil:
			// A tool Claude Code would defer behind tool search is left out.
			names := []string{}
			for _, t := range msg.Result.Tools {
				if t.Meta["anthropic/alwaysLoad"] == true {
					names = append(names, t.Name)
				}
			}
			out[msg.ID] = strings.Join(names, " ")
		default:
			text := ""
			if len(msg.Result.Content) > 0 {
				text = msg.Result.Content[0].Text
			}
			if msg.Result.IsError {
				text = "isError: " + text
			}
			out[msg.ID] = text
		}
	}
	return out
}

func call(id int, tool string, args string) string {
	return `{"jsonrpc":"2.0","id":` + itoa(id) + `,"method":"tools/call","params":{"name":"` + tool + `","arguments":` + args + `}}`
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

// chatEvents reads the chat's SSE stream until it holds n turn.ended
// events, returning the events.
func (c *testCLI) chatEvents(n int) []agents.Event {
	c.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		req, _ := http.NewRequest("GET", "http://"+c.addr+"/api/pr/acme/widgets/7/chat/events", nil)
		ctx, cancel := contextWithTimeout(300 * time.Millisecond)
		res, err := http.DefaultClient.Do(req.WithContext(ctx))
		if err != nil {
			cancel()
			c.t.Fatal(err)
		}
		data, _ := io.ReadAll(res.Body)
		res.Body.Close()
		cancel()
		events := []agents.Event{}
		for _, line := range strings.Split(string(data), "\n") {
			if raw, ok := strings.CutPrefix(line, "data: "); ok {
				var e agents.Event
				if err := json.Unmarshal([]byte(raw), &e); err != nil {
					c.t.Fatalf("event %s: %v", raw, err)
				}
				events = append(events, e)
			}
		}
		ended := 0
		for _, e := range events {
			if e.Type == agents.EventTurnEnded {
				ended++
			}
		}
		if ended >= n {
			return events
		}
		if time.Now().After(deadline) {
			c.t.Fatalf("timed out; %d events:\n%s", len(events), data)
		}
	}
}

// TestChatEndToEnd runs a turn through the page's routes, a scripted agent
// whose tools are the real `graphvim mcp`, and the doc store.
func TestChatEndToEnd(t *testing.T) {
	c := newTestCLI(t)
	if code, _, stderr := c.run("prepare", "7"); code != 0 {
		t.Fatal(stderr)
	}
	shot := filepath.Join(t.TempDir(), "shot [1].png")
	if err := os.WriteFile(shot, []byte("png"), 0o644); err != nil {
		t.Fatal(err)
	}
	var answers map[int]string
	var h *fake.Harness
	h = &fake.Harness{Script: func(prompt string) fake.Reply {
		return fake.Reply{Before: func() {
			answers = c.mcp(harnessToken(t, h),
				`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`,
				`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
				`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
				call(4, "diff", `{"hunks":["h1"]}`),
				call(5, "show", `{"blocks":[{"type":"prose","markdown":"The retry wraps send."}]}`),
				call(6, "show", `{"blocks":[{"type":"findings","items":[{"title":"t","severity":"urgent","note":"n","refs":[{"hunk":"h9"}]}]}]}`),
				call(7, "cite", `{"refs":[{"path":"a.go","side":"RIGHT","lines":[3,3]}]}`),
				call(8, "cite", `{"refs":[{"path":"nope.go","side":"RIGHT","lines":[1,1]}]}`),
				call(9, "tab_put", `{"tab":{"id":"flow","title":"Data flow","blocks":[{"type":"prose","markdown":"one"}]}}`),
				call(10, "block_put", `{"tab":"flow","block":{"id":"lead","type":"prose","markdown":"lead"},"position":0}`),
				call(11, "guide", `{"type":"prose"}`),
				call(12, "nope", `{}`),
				call(13, "comment", `{"path":"a.go","side":"RIGHT","lines":[2,3],"body":"Prefer a switch here."}`),
				call(14, "comment", `{"path":"a.go","side":"RIGHT","lines":[3,3],"body":" "}`),
				call(15, "reply", `{"thread":"PRRT_nope","body":"Agreed."}`),
				call(16, "screen", `{}`),
				call(17, "media", `{"path":"`+shot+`"}`),
				call(18, "media", `{"path":"`+filepath.Dir(shot)+`"}`),
			)
		}, Events: fake.Text("a1", "Done.")}
	}}
	restore := newHarness
	newHarness = func(string, agents.HarnessConfig) agents.Harness { return h }
	t.Cleanup(func() { newHarness = restore })

	// gh answers every GraphQL request with a pending review, and keeps
	// what it was sent.
	bin := t.TempDir()
	ghLog := filepath.Join(bin, "requests")
	script := "#!/bin/sh\ncat >> \"$GV_GH_LOG\"\necho >> \"$GV_GH_LOG\"\n" +
		`echo '{"data":{"repository":{"pullRequest":{"id":"PR_1","reviews":{"nodes":[{"id":"PRR_1"}]}}}}}'` + "\n"
	if err := os.WriteFile(filepath.Join(bin, "gh"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GV_GH_LOG", ghLog)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	// The page says what it shows; the agent's screen tool reads it.
	if code, body := c.page("PUT", "/api/pr/acme/widgets/7/chat/screen", `{"tab":"review","chat":"panel","blocks":["default-review"],"lines":[{"path":"a.go","side":"RIGHT","lines":[1,9],"hunks":["h1"]}],"graphs":[{"block":"g","nodes":["a","b"],"selected":"a"}]}`); code != http.StatusNoContent {
		t.Fatalf("screen: %d %s", code, body)
	}
	if code, _ := c.page("PUT", "/api/pr/acme/widgets/7/chat/screen", `{"nope":1}`); code != http.StatusBadRequest {
		t.Fatalf("a screen with an unknown field: %d", code)
	}

	if code, body := c.page("POST", "/api/pr/acme/widgets/7/chat/turns", `{"text":"what does it do?","context":{"tab":"review","path":"a.go","side":"RIGHT","lines":[3,3]}}`); code != http.StatusAccepted {
		t.Fatalf("send: %d %s", code, body)
	}
	events := c.chatEvents(1)

	checks := map[int]string{
		1:  "- prose: One short markdown section",
		2:  "diff doc threads screen guide show media cite comment reply tab_put tab_rm block_put block_rm",
		4:  "h1 a.go @@",
		5:  "shown in the chat",
		6:  "isError: refused; fix these and call it again:\nblocks[0].items[0].severity: string must be one of [high medium low]",
		7:  "shown in the chat",
		8:  "isError: refused; fix these and call it again:\nrefs[0].path: not a file the PR changes: nope.go",
		9:  `flow "Data flow"`,
		10: "lead prose",
		11: "## JSON Schema",
		12: "error: unknown tool nope",
		13: "queued for the reviewer's pending review",
		14: "isError: refused; fix these and call it again:\nbody: body is empty",
		15: `isError: refused; fix these and call it again:` + "\n" + `thread: not a thread of the PR: "PRRT_nope"`,
		16: `"selected": "a"`,
		17: `![shot \[1\].png](/api/pr/acme/widgets/7/media/`,
		18: "is not a PNG, JPEG, GIF or WebP image, or an MP4, WebM or MOV video",
	}
	for id, want := range checks {
		if !strings.Contains(answers[id], want) {
			t.Errorf("answer %d lacks %q:\n%s", id, want, answers[id])
		}
	}

	// The comment went to the pending review GitHub had, on the lines given,
	// from the outbox after the tool answered.
	want := `"body":"Prefer a switch here.","line":3,"path":"a.go","pullRequestReviewId":"PRR_1","side":"RIGHT","startLine":2,"startSide":"RIGHT"`
	sent, _ := os.ReadFile(ghLog)
	for i := 0; i < 500 && !strings.Contains(string(sent), want); i++ {
		time.Sleep(10 * time.Millisecond)
		sent, _ = os.ReadFile(ghLog)
	}
	if !strings.Contains(string(sent), want) {
		t.Fatalf("gh was sent:\n%s", sent)
	}

	kinds := []string{}
	for _, e := range events {
		if e.Type == agents.EventItemCompleted {
			kinds = append(kinds, e.Item.Kind)
		}
	}
	if got := strings.Join(kinds, " "); got != "blocks cite text" {
		t.Fatalf("items: %s", got)
	}
	if h.Starts()[0].Cwd == "" || !strings.HasSuffix(h.Starts()[0].Cwd, "worktree") {
		t.Fatalf("cwd %q", h.Starts()[0].Cwd)
	}

	// The doc writes are kept in the tab's history, and undone through the
	// version route.
	code, body := c.page("PUT", "/api/pr/acme/widgets/7/tabs/flow/version", `{"version":1}`)
	if code != http.StatusOK || !strings.Contains(body, `"shown":1`) || strings.Contains(body, `"markdown":"lead"}],"stale"`) {
		t.Fatalf("undo: %d %s", code, body)
	}
	if _, stdout, _ := c.run("show", "7", "--tab", "flow"); strings.Contains(stdout, "lead") {
		t.Fatalf("undo left the block:\n%s", stdout)
	}

	// gP puts an answer's blocks as a tab, ids given by the store.
	code, body = c.page("PUT", "/api/pr/acme/widgets/7/chat/pins/chat-t1", `{"title":"Pinned","blocks":[{"id":"","type":"prose","markdown":"pinned"}]}`)
	if code != http.StatusOK || !strings.Contains(body, `"title":"Pinned"`) {
		t.Fatalf("pin: %d %s", code, body)
	}

	// Another token, or none, reaches no chat.
	for _, auth := range []string{"", "Bearer nope"} {
		if code, _ := c.page("GET", "/api/mcp/threads", "", "Authorization", auth); code != http.StatusForbidden {
			t.Fatalf("threads with %q: %d", auth, code)
		}
	}
	// Outside a turn the agent shows nothing.
	if code, _ := c.page("POST", "/api/mcp/show", `{"blocks":[{"type":"prose","markdown":"late"}]}`, "Authorization", "Bearer "+harnessToken(t, h)); code != http.StatusConflict {
		t.Fatalf("show outside a turn: %d", code)
	}

	// The page's other chat routes.
	if code, body := c.page("GET", "/api/agents", ""); code != 200 || !strings.Contains(body, `"harnesses":["claude","codex","cursor"]`) {
		t.Fatalf("agents: %d %s", code, body)
	}
	if code, _ := c.page("PUT", "/api/pr/acme/widgets/7/chat/agent", `{"harness":"nope","model":""}`); code != http.StatusBadRequest {
		t.Fatalf("unknown harness: %d", code)
	}
	if code, body := c.page("PUT", "/api/pr/acme/widgets/7/chat/agent", `{"harness":"codex","model":"gpt-5"}`); code != http.StatusNoContent {
		t.Fatalf("set agent: %d %s", code, body)
	}
	if code, _ := c.page("POST", "/api/pr/acme/widgets/7/chat/interrupt", `{}`); code != http.StatusNoContent {
		t.Fatalf("interrupt: %d", code)
	}
	// A message that does not wait for its turn cannot be taken back or
	// hurried.
	if code, _ := c.page("DELETE", "/api/pr/acme/widgets/7/chat/turns/nope", `{}`); code != http.StatusConflict {
		t.Fatalf("unqueue: %d", code)
	}
	if code, _ := c.page("POST", "/api/pr/acme/widgets/7/chat/turns/nope/now", `{}`); code != http.StatusConflict {
		t.Fatalf("send now: %d", code)
	}
	if code, _ := c.page("POST", "/api/pr/acme/widgets/7/chat/turns", `{"text":"  ","context":{}}`); code != http.StatusBadRequest {
		t.Fatalf("empty message: %d", code)
	}
	// Another site's page cannot post to the chat.
	req, _ := http.NewRequest("POST", "http://"+c.addr+"/api/pr/acme/widgets/7/chat/turns", strings.NewReader(`{"text":"x","context":{}}`))
	req.Header.Set("Origin", "http://evil.example")
	req.Header.Set("Content-Type", "application/json")
	if res, err := http.DefaultClient.Do(req); err != nil || res.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-site post: %v %v", res, err)
	}
	// A reconnecting stream gets only what came after its Last-Event-ID.
	last := events[len(events)-1].Seq
	ctx, cancel := contextWithTimeout(200 * time.Millisecond)
	defer cancel()
	sreq, _ := http.NewRequestWithContext(ctx, "GET", "http://"+c.addr+"/api/pr/acme/widgets/7/chat/events", nil)
	sreq.Header.Set("Last-Event-ID", itoa(last-1))
	res, err := http.DefaultClient.Do(sreq)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := io.ReadAll(res.Body)
	if n := bytes.Count(data, []byte("\ndata: ")); n < 1 || !bytes.Contains(data, []byte("id: "+itoa(last))) || bytes.Contains(data, []byte("id: 1\n")) {
		t.Fatalf("replay after %d:\n%s", last-1, data)
	}
}

func contextWithTimeout(d time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), d)
}

// harnessToken is the token the harness's first session was started with.
func harnessToken(t *testing.T, h *fake.Harness) string {
	t.Helper()
	starts := h.Starts()
	if len(starts) == 0 {
		t.Fatal("no session started")
	}
	return starts[0].MCPServers[0].Env["GRAPHVIM_CHAT_TOKEN"]
}
