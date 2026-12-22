package cli

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/Oudwins/graphvim/apps/server/internal/api"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

// The `mcp` command is the agent's graphvim tools: an MCP server on stdin
// and stdout that the harness runs for a chat's session, with the PR and
// the session's token in its environment (GRAPHVIM_PR, GRAPHVIM_CHAT_TOKEN;
// see newAgents). Reading tools and document writes run this CLI's own
// commands, so the agent reads and writes what `graphvim diff`, `show` and
// `tab put` would; the chat's tools (threads, screen, show, cite, comment, reply) go to
// the daemon with the token, which names the PR.
func setupMCP(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		if err := want(pos, 0, "no arguments"); err != nil {
			return err
		}
		pr, token := os.Getenv("GRAPHVIM_PR"), os.Getenv("GRAPHVIM_CHAT_TOKEN")
		if pr == "" || token == "" {
			return errors.New("the agent's harness runs this with GRAPHVIM_PR and GRAPHVIM_CHAT_TOKEN set; it is not for people")
		}
		return a.serveMCP(pr, token)
	}
}

type rpcMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type mcpTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	Meta        alwaysLoad     `json:"_meta"`
	run         func(a *app, pr, token string, in json.RawMessage) (string, bool)
}

// alwaysLoad is a tool's _meta asking Claude Code to put its schema in the
// prompt rather than defer it behind tool search, where an agent calls the
// tool before loading it, with no arguments.
type alwaysLoad struct{}

func (alwaysLoad) MarshalJSON() ([]byte, error) {
	return []byte(`{"anthropic/alwaysLoad":true}`), nil
}

type mcpContent struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type mcpCallResult struct {
	Content []mcpContent `json:"content"`
	IsError bool         `json:"isError,omitempty"`
}

// serveMCP answers MCP's JSON-RPC, one message per line, until stdin ends.
func (a *app) serveMCP(pr, token string) error {
	in := bufio.NewScanner(a.stdin)
	in.Buffer(nil, 64<<20)
	enc := json.NewEncoder(a.stdout)
	for in.Scan() {
		var msg rpcMessage
		if err := json.Unmarshal(in.Bytes(), &msg); err != nil {
			enc.Encode(rpcMessage{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{Code: -32700, Message: err.Error()}})
			continue
		}
		if msg.ID == nil {
			continue // a notification: initialized, cancelled
		}
		result, rerr := a.mcpAnswer(pr, token, msg)
		enc.Encode(rpcMessage{JSONRPC: "2.0", ID: msg.ID, Result: result, Error: rerr})
	}
	return in.Err()
}

func (a *app) mcpAnswer(pr, token string, msg rpcMessage) (any, *rpcError) {
	switch msg.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		json.Unmarshal(msg.Params, &p)
		version := p.ProtocolVersion
		if version == "" {
			version = "2025-06-18"
		}
		return map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "graphvim", "version": Version},
			"instructions":    mcpInstructions(pr),
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		return map[string]any{"tools": mcpTools}, nil
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(msg.Params, &p); err != nil {
			return nil, &rpcError{Code: -32602, Message: err.Error()}
		}
		for _, t := range mcpTools {
			if t.Name == p.Name {
				if len(p.Arguments) == 0 {
					p.Arguments = json.RawMessage("{}")
				}
				text, failed := t.run(a, pr, token, p.Arguments)
				return mcpCallResult{Content: []mcpContent{{Type: "text", Text: text}}, IsError: failed}, nil
			}
		}
		return nil, &rpcError{Code: -32602, Message: "unknown tool " + p.Name}
	}
	return nil, &rpcError{Code: -32601, Message: "method not found: " + msg.Method}
}

// mcpInstructions names the PR and every block type with the first line
// of its guide, from the catalog.
func mcpInstructions(pr string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "graphvim's review page for the pull request %s. A message starts with where the reviewer's cursor is when it has moved since the message before. Read the PR with diff, doc and threads, and what the reviewer's page shows now with screen; answer in the chat with show (blocks) and cite (lines); comment on the PR with comment and reply, which go to the reviewer's pending review; write the review document with tab_put, block_put, block_rm and tab_rm. Every block is checked against the PR's diff; a refused one comes back as `path: message` lines to fix. Call guide with a type for its fields and JSON Schema before using it.\n\nBlock types:\n", pr)
	for _, t := range catalog.Types() {
		fmt.Fprintf(&b, "- %s: %s\n", t, guideSummary(catalog.Get(t).Guide))
	}
	return b.String()
}

// guideSummary is the first sentence of a guide's first paragraph.
func guideSummary(guide string) string {
	for _, line := range strings.Split(guide, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if i := strings.Index(line, ". "); i > 0 {
			return line[:i+1]
		}
		return line
	}
	return ""
}

// cli runs this CLI's command args (with stdin) as a tool: its output, and
// whether it failed.
func (a *app) cli(stdin string, args ...string) (string, bool) {
	var out bytes.Buffer
	sub := &app{
		stdin: strings.NewReader(stdin), stdout: &out, stderr: &out,
		client: a.client, startDaemon: a.startDaemon, repoOf: a.repoOf, getwd: a.getwd,
	}
	code := sub.run(append([]string{"--addr", a.addr}, args...))
	if a.client == nil {
		a.client = sub.client
	}
	text := strings.TrimRight(out.String(), "\n")
	if text == "" {
		text = "done"
	}
	return text, code != 0
}

// daemon sends one chat tool's request with the session's token; done is
// the answer when the daemon's has no body.
func (a *app) daemon(method, path, token string, body any, done string) (string, bool) {
	c, err := a.ensure()
	if err != nil {
		return err.Error(), true
	}
	var data []byte
	if body != nil {
		data, _ = json.Marshal(body)
	}
	var out json.RawMessage
	if err := c.doWith(method, path, data, &out, map[string]string{"Authorization": "Bearer " + token}); err != nil {
		var ie issuesError
		if errors.As(err, &ie) {
			lines := []string{"refused; fix these and call it again:"}
			for _, iss := range ie {
				lines = append(lines, iss.Error())
			}
			return strings.Join(lines, "\n"), true
		}
		return err.Error(), true
	}
	if len(out) == 0 {
		return done, false
	}
	pretty, _ := json.MarshalIndent(out, "", "  ")
	return string(pretty), false
}

// withSchema is a tab or block the agent wrote as the CLI takes its file:
// with the "$schema" key that file needs, which is for editors and not
// for the agent to know. Anything that is not an object goes as it is,
// for the CLI to refuse.
func withSchema(raw json.RawMessage, schema api.FileSchema) string {
	var v map[string]json.RawMessage
	if json.Unmarshal(raw, &v) != nil || v == nil {
		return string(raw)
	}
	if _, ok := v["$schema"]; !ok {
		v["$schema"], _ = json.Marshal(schema.ID)
	}
	out, _ := json.Marshal(v)
	return string(out)
}

// args decodes a tool's arguments into v, failing the call when they do
// not fit.
func args[T any](in json.RawMessage, run func(T) (string, bool)) (string, bool) {
	var v T
	if err := json.Unmarshal(in, &v); err != nil {
		return "bad arguments: " + err.Error(), true
	}
	return run(v)
}

func object(props map[string]any, required ...string) map[string]any {
	s := map[string]any{"type": "object", "properties": props}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

var (
	str     = map[string]any{"type": "string"}
	integer = map[string]any{"type": "integer"}
	anyObj  = map[string]any{"type": "object"}
)

// pending is what comment and reply answer.
const pending = "queued for the reviewer's pending review: graphvim sends it to GitHub in the background, and the reviewer's page shows it at once, then GitHub's refusal if there is one; it reaches GitHub's PR page when they submit the review"

var mcpTools = []mcpTool{
	{
		Name:        "diff",
		Description: "The PR's hunks with old and new line numbers: every hunk, or the ids given (from doc or an earlier diff).",
		InputSchema: object(map[string]any{"hunks": map[string]any{"type": "array", "items": str}}),
		run: func(a *app, pr, _ string, in json.RawMessage) (string, bool) {
			return args(in, func(v struct{ Hunks []string }) (string, bool) {
				return a.cli("", append([]string{"diff", pr}, v.Hunks...)...)
			})
		},
	},
	{
		Name:        "doc",
		Description: "The review document: its tabs and their blocks with ids, and validation issues. With tab, that tab's JSON, as tab_put takes it.",
		InputSchema: object(map[string]any{"tab": str}),
		run: func(a *app, pr, _ string, in json.RawMessage) (string, bool) {
			return args(in, func(v struct{ Tab string }) (string, bool) {
				if v.Tab != "" {
					return a.cli("", "show", pr, "--tab", v.Tab)
				}
				return a.cli("", "show", pr)
			})
		},
	},
	{
		Name:        "threads",
		Description: "The PR's review threads, with their comments, as the page last read them from GitHub.",
		InputSchema: object(map[string]any{}),
		run: func(a *app, _, token string, _ json.RawMessage) (string, bool) {
			return a.daemon("GET", "/api/mcp/threads", token, nil, "")
		},
	},
	{
		Name:        "screen",
		Description: "What the reviewer's page shows now: the tab, whether the chat hides it (full screen), and in view the blocks (ids, as doc names them), the diff lines of each file and side, and each graph's nodes with the one selected and the one under the cursor. Read what they hold with doc and diff.",
		InputSchema: object(map[string]any{}),
		run: func(a *app, _, token string, _ json.RawMessage) (string, bool) {
			return a.daemon("GET", "/api/mcp/screen", token, nil, "")
		},
	},
	{
		Name:        "guide",
		Description: "With no type, the block types; with a type, its guide and JSON Schema. Read a type's guide before writing one.",
		InputSchema: object(map[string]any{"type": str}),
		run: func(a *app, _, _ string, in json.RawMessage) (string, bool) {
			return args(in, func(v struct{ Type string }) (string, bool) {
				if v.Type != "" {
					return a.cli("", "guide", v.Type)
				}
				return a.cli("", "guide")
			})
		},
	},
	{
		Name:        "show",
		Description: "Show blocks in the chat as your answer: a graph, a table, an excerpt, a diff, findings, html and the rest (see guide). They are checked against the PR's diff as a tab's are.",
		InputSchema: object(map[string]any{"blocks": map[string]any{"type": "array", "items": anyObj}}, "blocks"),
		run: func(a *app, _, token string, in json.RawMessage) (string, bool) {
			return args(in, func(v struct {
				Blocks []json.RawMessage `json:"blocks"`
			}) (string, bool) {
				return a.daemon("POST", "/api/mcp/show", token, v, "shown in the chat")
			})
		},
	},
	{
		Name:        "media",
		Description: "Keep an image (PNG, JPEG, GIF, WebP) or video (MP4, WebM, MOV) on this machine for the page, such as a screenshot or a recording you made; path is absolute. Answers the markdown that shows it: put that in your answer, or in any markdown field of a block. A path of this machine in markdown shows nothing.",
		InputSchema: object(map[string]any{"path": str}, "path"),
		run: func(a *app, pr, _ string, in json.RawMessage) (string, bool) {
			return args(in, func(v struct{ Path string }) (string, bool) {
				return a.cli("", "media", "put", pr, v.Path)
			})
		},
	},
	{
		Name:        "cite",
		Description: `Point at lines of the files the PR changes (the files diff lists); the reviewer can jump to them. Any other file is refused, as the page shows only the diff: quote other code in your answer instead. side is "RIGHT" (the new file) or "LEFT" (the old one), lines is [start, end].`,
		InputSchema: object(map[string]any{"refs": map[string]any{"type": "array", "items": object(map[string]any{
			"path": str, "side": map[string]any{"type": "string", "enum": []string{"RIGHT", "LEFT"}},
			"lines": map[string]any{"type": "array", "items": integer, "minItems": 2, "maxItems": 2},
		}, "path", "side", "lines")}}, "refs"),
		run: func(a *app, _, token string, in json.RawMessage) (string, bool) {
			return args(in, func(v api.CiteInput) (string, bool) {
				return a.daemon("POST", "/api/mcp/cite", token, v, "shown in the chat")
			})
		},
	},
	{
		Name:        "comment",
		Description: `Comment on lines of the PR's diff: a new review thread in the reviewer's pending review on GitHub, as their own comment on the page would be. side is "RIGHT" (the new file) or "LEFT" (the old one), lines is [start, end]; body is markdown. The reviewer reads it on the page and submits the review.`,
		InputSchema: object(map[string]any{
			"path": str, "side": map[string]any{"type": "string", "enum": []string{"RIGHT", "LEFT"}},
			"lines": map[string]any{"type": "array", "items": integer, "minItems": 2, "maxItems": 2},
			"body":  str,
		}, "path", "side", "lines", "body"),
		run: func(a *app, _, token string, in json.RawMessage) (string, bool) {
			return args(in, func(v api.CommentInput) (string, bool) {
				return a.daemon("POST", "/api/mcp/comment", token, v, pending)
			})
		},
	},
	{
		Name:        "reply",
		Description: "Reply to a review thread (its id, from threads), in the reviewer's pending review on GitHub; body is markdown.",
		InputSchema: object(map[string]any{"thread": str, "body": str}, "thread", "body"),
		run: func(a *app, _, token string, in json.RawMessage) (string, bool) {
			return args(in, func(v api.ReplyInput) (string, bool) {
				return a.daemon("POST", "/api/mcp/reply", token, v, pending)
			})
		},
	},
	{
		Name:        "tab_put",
		Description: "Create or replace a tab of the review document: {id, title, blocks, position?}. The reviewer can undo a change to an existing tab, not a tab's creation.",
		InputSchema: object(map[string]any{"tab": object(map[string]any{
			"id": str, "title": str, "blocks": map[string]any{"type": "array", "items": anyObj}, "position": integer,
		}, "id", "title", "blocks")}, "tab"),
		run: func(a *app, pr, _ string, in json.RawMessage) (string, bool) {
			return args(in, func(v struct {
				Tab json.RawMessage `json:"tab"`
			}) (string, bool) {
				return a.cli(withSchema(v.Tab, api.TabSchema), "tab", "put", pr, "-")
			})
		},
	},
	{
		Name:        "tab_rm",
		Description: "Remove a tab of the review document. This cannot be undone from the page: remove a tab only when the reviewer asks.",
		InputSchema: object(map[string]any{"tab": str}, "tab"),
		run: func(a *app, pr, _ string, in json.RawMessage) (string, bool) {
			return args(in, func(v struct{ Tab string }) (string, bool) {
				return a.cli("", "tab", "rm", pr, v.Tab)
			})
		},
	},
	{
		Name:        "block_put",
		Description: "Put a block into a tab, replacing the block with the same id anywhere in it; at position among its top-level blocks, else where it was or last.",
		InputSchema: object(map[string]any{"tab": str, "block": anyObj, "position": integer}, "tab", "block"),
		run: func(a *app, pr, _ string, in json.RawMessage) (string, bool) {
			return args(in, func(v struct {
				Tab      string          `json:"tab"`
				Block    json.RawMessage `json:"block"`
				Position *int            `json:"position"`
			}) (string, bool) {
				cmd := []string{"block", "put", pr, v.Tab, "-"}
				if v.Position != nil {
					cmd = append(cmd, "--position", strconv.Itoa(*v.Position))
				}
				return a.cli(withSchema(v.Block, api.BlockSchema), cmd...)
			})
		},
	},
	{
		Name:        "block_rm",
		Description: "Remove a block from a tab.",
		InputSchema: object(map[string]any{"tab": str, "block": str}, "tab", "block"),
		run: func(a *app, pr, _ string, in json.RawMessage) (string, bool) {
			return args(in, func(v struct{ Tab, Block string }) (string, bool) {
				return a.cli("", "block", "rm", pr, v.Tab, v.Block)
			})
		},
	},
}
