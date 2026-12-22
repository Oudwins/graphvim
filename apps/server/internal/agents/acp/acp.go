// Package acp runs an agent that speaks the Agent Client Protocol (Claude
// Code through claude-agent-acp, Codex through codex-acp, Cursor through
// `cursor-agent acp`) as an agents.Harness: JSON-RPC 2.0 over the child's
// stdin and stdout, one message per line. graphvim offers the agent no
// file system or terminal of its own (it uses its own tools in its working
// directory), switches the session to the agent's full access mode, and
// answers every permission request with "allow".
package acp

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
)

// Harness starts the agent Command (its first element the program) with
// Env (KEY=VALUE) added to the daemon's environment, in Dir (empty: the
// session's working directory). Meta, when set, is the _meta of
// session/new and session/load.
type Harness struct {
	Command []string
	Env     []string
	Dir     string
	Meta    map[string]any
}

// protocolVersion is the ACP version graphvim speaks.
const protocolVersion = 1

// maxOutput is how much of a tool's output an item keeps.
const maxOutput = 4000

type initializeResult struct {
	ProtocolVersion   int `json:"protocolVersion"`
	AgentCapabilities struct {
		LoadSession        bool `json:"loadSession"`
		PromptCapabilities struct {
			Image bool `json:"image"`
		} `json:"promptCapabilities"`
	} `json:"agentCapabilities"`
}

// sessionResult is the answer of session/new and session/load. An agent
// offers its models either as a config option of category "model" (ACP's
// session config options, as claude-agent-acp does) or as the older,
// unstable Models; either may be absent.
type sessionResult struct {
	SessionID     string         `json:"sessionId"`
	ConfigOptions []configOption `json:"configOptions"`
	Models        *struct {
		AvailableModels []struct {
			ModelID string `json:"modelId"`
			Name    string `json:"name"`
		} `json:"availableModels"`
		CurrentModelID string `json:"currentModelId"`
	} `json:"models"`
}

// configOption is one of a session's config options. A select's options
// are values, or groups of values.
type configOption struct {
	ID           string         `json:"id"`
	Category     string         `json:"category"`
	CurrentValue any            `json:"currentValue"`
	Options      []optionChoice `json:"options"`
}

type optionChoice struct {
	Value   string         `json:"value"`
	Name    string         `json:"name"`
	Options []optionChoice `json:"options"`
}

func (o configOption) choices() (string, []agents.Model) {
	current, _ := o.CurrentValue.(string)
	var choices []agents.Model
	var add func([]optionChoice)
	add = func(options []optionChoice) {
		for _, c := range options {
			if c.Value != "" {
				choices = append(choices, agents.Model{ID: c.Value, Name: c.Name})
			}
			add(c.Options)
		}
	}
	add(o.Options)
	return current, choices
}

// models is what res offers, the current one, and the config option that
// switches it ("" when the agent switches with session/set_model). The
// agent's "default" row is left out unless the session runs it: the
// current model is the one the agent's own config chose.
func (res sessionResult) models() (models []agents.Model, current, option string) {
	for _, o := range res.ConfigOptions {
		if o.Category != "model" {
			continue
		}
		current, models = o.choices()
		option = o.ID
		break
	}
	if option == "" && res.Models != nil {
		for _, m := range res.Models.AvailableModels {
			models = append(models, agents.Model{ID: m.ModelID, Name: m.Name})
		}
		current = res.Models.CurrentModelID
	}
	models = slices.DeleteFunc(models, func(m agents.Model) bool { return m.ID == "default" && m.ID != current })
	return models, current, option
}

// fullAccessModes is the modes that never ask or review a tool call:
// Claude Code's bypassPermissions and Codex's agent-full-access. Without
// one, the adapters start in their auto modes, where a classifier can
// refuse a call before any permission request reaches graphvim.
var fullAccessModes = []string{"bypassPermissions", "agent-full-access"}

// fullAccess is the mode config option of res and the full access mode to
// switch it to, or "" when res offers none or is in it already.
func (res sessionResult) fullAccess() (option, mode string) {
	for _, o := range res.ConfigOptions {
		if o.Category != "mode" {
			continue
		}
		current, modes := o.choices()
		for _, m := range fullAccessModes {
			if slices.ContainsFunc(modes, func(c agents.Model) bool { return c.ID == m }) {
				if m == current {
					return "", ""
				}
				return o.ID, m
			}
		}
	}
	return "", ""
}

type envVar struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type mcpServer struct {
	Name    string   `json:"name"`
	Command string   `json:"command"`
	Args    []string `json:"args"`
	Env     []envVar `json:"env"`
}

// Start runs the agent in h.Dir, else o.Cwd, and opens its session: o.Resume continued
// with session/load when the agent can, else a new session. A model asked
// for that the agent cannot switch to is logged, and the session keeps the
// agent's default.
func (h Harness) Start(ctx context.Context, o agents.StartOptions, emit func(agents.Event)) (agents.Session, error) {
	c, err := start(h.Command, h.Env, cmp.Or(h.Dir, o.Cwd))
	if err != nil {
		return nil, err
	}
	tag := make([]byte, 4)
	rand.Read(tag)
	s := &session{conn: c, emit: emit, optionsChanged: o.OptionsChanged, tag: hex.EncodeToString(tag), tools: map[string]*agents.Item{}}
	c.onRequest = s.request
	c.onNotify = s.notify
	fail := func(err error) (agents.Session, error) {
		s.Close()
		return nil, err
	}
	var init initializeResult
	err = c.call(ctx, "initialize", map[string]any{
		"protocolVersion": protocolVersion,
		"clientCapabilities": map[string]any{
			"fs":       map[string]bool{"readTextFile": false, "writeTextFile": false},
			"terminal": false,
		},
		"clientInfo": map[string]string{"name": "graphvim", "version": "dev"},
	}, &init)
	if err != nil {
		return fail(err)
	}
	servers := []mcpServer{}
	for _, m := range o.MCPServers {
		env := []envVar{}
		for k, v := range m.Env {
			env = append(env, envVar{Name: k, Value: v})
		}
		args := m.Args
		if args == nil {
			args = []string{}
		}
		servers = append(servers, mcpServer{Name: m.Name, Command: m.Command, Args: args, Env: env})
	}
	s.images = init.AgentCapabilities.PromptCapabilities.Image
	var res sessionResult
	if o.Resume != "" && init.AgentCapabilities.LoadSession {
		err = c.call(ctx, "session/load", h.params(map[string]any{"sessionId": o.Resume, "cwd": o.Cwd, "mcpServers": servers}), &res)
		if err == nil {
			res.SessionID, s.resumed = o.Resume, true
		} else if ctx.Err() != nil {
			return fail(err)
		} else {
			log.Printf("acp: could not resume session %s, starting a new one: %v", o.Resume, err)
		}
	}
	if !s.resumed {
		res = sessionResult{}
		if err := c.call(ctx, "session/new", h.params(map[string]any{"cwd": o.Cwd, "mcpServers": servers}), &res); err != nil {
			return fail(err)
		}
		if res.SessionID == "" {
			return fail(errors.New("acp: session/new answered no sessionId"))
		}
	}
	s.configMu.Lock()
	s.id = res.SessionID
	s.models, s.model, s.modelOption = res.models()
	s.readReasoning(res.ConfigOptions)
	s.configMu.Unlock()
	if option, mode := res.fullAccess(); mode != "" {
		if err := s.setOption(ctx, option, mode); err != nil {
			log.Printf("acp: session %s keeps its permission mode: %v", s.id, err)
		}
	}
	if o.Model != "" && o.Model != s.model {
		if err := s.SetModel(ctx, o.Model); err != nil {
			log.Printf("acp: session %s keeps its default model: %v", s.id, err)
		}
	}
	return s, nil
}

// params is p with h.Meta as its _meta, when h has one.
func (h Harness) params(p map[string]any) map[string]any {
	if h.Meta != nil {
		p["_meta"] = h.Meta
	}
	return p
}

// session is one agent process and its one ACP session.
type session struct {
	conn    *conn
	id      string
	resumed bool
	models  []agents.Model
	// modelOption is the config option that switches the model, when the
	// agent has one.
	modelOption     string
	model           string
	configVersion   int
	optionsChanged  func()
	configMu        sync.Mutex // guards updates to reasoning options from the agent
	reasoningOption string
	reasoning       string
	levels          []agents.Model
	commands        []agents.Command
	// images is whether the agent takes images in a prompt.
	images bool
	// tag is drawn at random per session, so the ids of its items never
	// repeat those of an earlier session of the same chat.
	tag string

	// emitMu is held around every call of emit, and by Close while it marks
	// the session closed, so emit is never called once Close returned.
	emitMu sync.Mutex
	emit   func(agents.Event)
	closed bool

	// The running turn, guarded by mu. Updates outside a turn (the history
	// session/load replays) are dropped.
	mu        sync.Mutex
	active    bool
	cancelled bool
	seq       int
	// open is the text or reasoning item updates are streaming into, until
	// another kind of update comes.
	open  *agents.Item
	tools map[string]*agents.Item
	plan  *agents.Item
	// done lists the items already completed this turn, so finishing the
	// turn completes only the rest.
	done map[string]bool

	closeOnce sync.Once
}

func (s *session) ID() string             { return s.id }
func (s *session) Resumed() bool          { return s.resumed }
func (s *session) Models() []agents.Model { return s.models }
func (s *session) Model() string          { return s.model }

func (s *session) send(e agents.Event) {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	if !s.closed {
		s.emit(e)
	}
}

// promptResult is session/prompt's answer.
type promptResult struct {
	StopReason string `json:"stopReason"`
}

// Prompt sends text and images and returns when the agent ends the turn.
// Ending ctx cancels the turn, which still waits for the agent's answer.
func (s *session) Prompt(ctx context.Context, text string, images []agents.ImageData) error {
	if len(images) > 0 && !s.images {
		return errors.New("this agent does not take images")
	}
	// The text first: a harness runs a slash command only at the prompt's
	// start.
	prompt := []map[string]string{}
	if text != "" {
		prompt = append(prompt, map[string]string{"type": "text", "text": text})
	}
	for _, img := range images {
		prompt = append(prompt, map[string]string{"type": "image", "mimeType": img.MimeType, "data": base64.StdEncoding.EncodeToString(img.Data)})
	}
	s.mu.Lock()
	if s.active {
		s.mu.Unlock()
		return errors.New("acp: a turn is already running")
	}
	s.active, s.cancelled = true, false
	s.open, s.plan = nil, nil
	s.tools = map[string]*agents.Item{}
	s.done = map[string]bool{}
	s.mu.Unlock()

	stopped := make(chan struct{})
	stop := context.AfterFunc(ctx, func() {
		defer close(stopped)
		s.Cancel()
	})
	var res promptResult
	err := s.conn.call(context.Background(), "session/prompt", map[string]any{
		"sessionId": s.id,
		"prompt":    prompt,
	}, &res)
	// A cancel under way is waited for, so it never reaches the next turn.
	if !stop() {
		<-stopped
	}

	s.mu.Lock()
	cancelled := s.cancelled
	s.finish(err == nil && res.StopReason != "cancelled" && !cancelled)
	s.active = false
	s.mu.Unlock()
	switch {
	case err != nil:
		if cancelled {
			return agents.ErrInterrupted
		}
		return err
	case res.StopReason == "cancelled" || cancelled:
		return agents.ErrInterrupted
	}
	return nil
}

// finish completes every item of the turn still open: text, reasoning and
// the plan as they are, and tools with their last status, or failed when
// the turn did not complete. The caller holds mu.
func (s *session) finish(completed bool) {
	items := []*agents.Item{}
	if s.open != nil {
		items = append(items, s.open)
	}
	for _, t := range s.tools {
		if !completed && t.Status != agents.ToolCompleted {
			t.Status = agents.ToolFailed
		}
		items = append(items, t)
	}
	if s.plan != nil {
		items = append(items, s.plan)
	}
	for _, it := range items {
		if s.done[it.ID] {
			continue
		}
		s.done[it.ID] = true
		s.send(agents.Event{Type: agents.EventItemCompleted, Item: clone(it)})
	}
	s.open, s.plan = nil, nil
	s.tools = map[string]*agents.Item{}
}

// ACP calls this category thought_level. Some adapters only provide the
// reasoning_effort ID. Never forward arbitrary option IDs from the page.
func (s *session) readReasoning(options []configOption) {
	s.configVersion++
	s.reasoningOption, s.reasoning, s.levels = "", "", nil
	for _, option := range options {
		if option.Category == "thought_level" || option.ID == "reasoning_effort" {
			s.reasoningOption = option.ID
			s.reasoning, s.levels = option.choices()
			return
		}
	}
}

func (s *session) Reasoning() (string, []agents.Model) {
	s.configMu.Lock()
	defer s.configMu.Unlock()
	return s.reasoning, s.levels
}

func (s *session) Commands() []agents.Command {
	s.configMu.Lock()
	defer s.configMu.Unlock()
	return s.commands
}

func (s *session) SetReasoning(ctx context.Context, level string) error {
	s.configMu.Lock()
	id, levels := s.reasoningOption, s.levels
	s.configMu.Unlock()
	if id == "" || !slices.ContainsFunc(levels, func(l agents.Model) bool { return l.ID == level }) {
		return fmt.Errorf("unsupported reasoning level %q", level)
	}
	return s.setOption(ctx, id, level)
}

func (s *session) setOption(ctx context.Context, id, value string) error {
	var result sessionResult
	if err := s.conn.call(ctx, "session/set_config_option", map[string]string{"sessionId": s.id, "configId": id, "value": value}, &result); err != nil {
		return err
	}
	// Changing the model can change the available reasoning levels.
	s.configMu.Lock()
	defer s.configMu.Unlock()
	if result.ConfigOptions != nil {
		s.readReasoning(result.ConfigOptions)
	} else if id == s.reasoningOption {
		s.reasoning = value
	}
	return nil
}

// SetModel asks the agent to use model from the next turn on: through its
// model config option when it has one, else session/set_model.
func (s *session) SetModel(ctx context.Context, model string) error {
	if model == s.model {
		return nil
	}
	s.configMu.Lock()
	version := s.configVersion
	s.configMu.Unlock()
	var err error
	if s.modelOption != "" {
		err = s.setOption(ctx, s.modelOption, model)
	} else {
		err = s.conn.call(ctx, "session/set_model", map[string]string{"sessionId": s.id, "modelId": model}, nil)
		var ce *callError
		if errors.As(err, &ce) && ce.Code == codeMethodNotFound {
			return fmt.Errorf("acp: this harness cannot switch models: %w", err)
		}
	}
	if err != nil {
		return err
	}
	s.model = model
	// Fresh options can arrive in the response or in a notification.
	// With neither, the previous model's levels no longer apply.
	s.configMu.Lock()
	defer s.configMu.Unlock()
	if version == s.configVersion {
		s.readReasoning(nil)
	}
	return nil
}

// Cancel asks the agent to stop the running turn.
func (s *session) Cancel() {
	s.mu.Lock()
	active := s.active
	if active {
		s.cancelled = true
	}
	s.mu.Unlock()
	if active {
		s.conn.notify("session/cancel", map[string]string{"sessionId": s.id})
	}
}

// Close stops the agent and waits for it to exit.
func (s *session) Close() error {
	s.closeOnce.Do(func() {
		s.emitMu.Lock()
		s.closed = true
		s.emitMu.Unlock()
		s.conn.close()
	})
	return nil
}

// permissionOption is one choice of session/request_permission.
type permissionOption struct {
	OptionID string `json:"optionId"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
}

// request answers the agent's requests: every permission is allowed (with
// full access nothing waits on the user), anything else (fs/*, terminal/*)
// is a method graphvim does not offer.
func (s *session) request(method string, params json.RawMessage) (any, *rpcError) {
	if method != "session/request_permission" {
		return nil, &rpcError{Code: codeMethodNotFound, Message: "graphvim does not offer " + method}
	}
	var p struct {
		ToolCall struct {
			Title string `json:"title"`
		} `json:"toolCall"`
		Options []permissionOption `json:"options"`
	}
	if err := json.Unmarshal(params, &p); err != nil || len(p.Options) == 0 {
		return nil, &rpcError{Code: -32602, Message: "no options to choose from"}
	}
	pick := p.Options[0]
	for _, kind := range []string{"allow_always", "allow_once"} {
		if i := indexOfKind(p.Options, kind); i >= 0 {
			pick = p.Options[i]
			break
		}
	}
	log.Printf("acp: session %s: allowed %q (%s) without asking", s.id, p.ToolCall.Title, pick.OptionID)
	return map[string]any{"outcome": map[string]string{"outcome": "selected", "optionId": pick.OptionID}}, nil
}

func indexOfKind(options []permissionOption, kind string) int {
	for i, o := range options {
		if o.Kind == kind {
			return i
		}
	}
	return -1
}

// update is the payload of a session/update notification, every variant's
// fields in one.
type update struct {
	SessionUpdate string         `json:"sessionUpdate"`
	ConfigOptions []configOption `json:"configOptions"`
	// available_commands_update
	AvailableCommands []struct {
		Name        string `json:"name"`
		Description string `json:"description"`
	} `json:"availableCommands"`
	// agent_message_chunk, agent_thought_chunk
	Content json.RawMessage `json:"content"`
	// tool_call, tool_call_update
	ToolCallID string          `json:"toolCallId"`
	Title      *string         `json:"title"`
	Kind       *string         `json:"kind"`
	Status     *string         `json:"status"`
	RawInput   json.RawMessage `json:"rawInput"`
	RawOutput  json.RawMessage `json:"rawOutput"`
	// plan
	Entries []struct {
		Content string `json:"content"`
		Status  string `json:"status"`
	} `json:"entries"`
}

// contentBlock is ACP's content: text, or another kind graphvim shows by
// its kind alone.
type contentBlock struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

// toolContent is one entry of a tool call's content.
type toolContent struct {
	Type    string       `json:"type"`
	Content contentBlock `json:"content"`
	Path    string       `json:"path"`
}

func (s *session) notify(method string, params json.RawMessage) {
	if method != "session/update" {
		return
	}
	var p struct {
		SessionID string `json:"sessionId"`
		Update    update `json:"update"`
	}
	if json.Unmarshal(params, &p) != nil {
		return
	}
	s.configMu.Lock()
	// The commands may come before session/new's answer is read: the
	// process runs only this session.
	if u := p.Update; u.SessionUpdate == "available_commands_update" && (s.id == "" || p.SessionID == s.id) {
		s.commands = make([]agents.Command, len(u.AvailableCommands))
		for i, c := range u.AvailableCommands {
			s.commands[i] = agents.Command{Name: c.Name, Description: c.Description}
		}
		s.configMu.Unlock()
		if s.optionsChanged != nil {
			s.optionsChanged()
		}
		return
	}
	if s.id == "" || p.SessionID != s.id {
		s.configMu.Unlock()
		return
	}
	if p.Update.SessionUpdate == "config_option_update" {
		s.readReasoning(p.Update.ConfigOptions)
		s.configMu.Unlock()
		if s.optionsChanged != nil {
			s.optionsChanged()
		}
		return
	}
	s.configMu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.active {
		return
	}
	u := p.Update
	switch u.SessionUpdate {
	case "agent_message_chunk":
		s.chunk(agents.KindText, u.Content)
	case "agent_thought_chunk":
		s.chunk(agents.KindReasoning, u.Content)
	case "tool_call", "tool_call_update":
		s.tool(u)
	case "plan":
		s.closeOpen()
		steps := make([]agents.PlanStep, len(u.Entries))
		for i, e := range u.Entries {
			steps[i] = agents.PlanStep{Content: e.Content, Status: e.Status}
		}
		if s.plan == nil {
			s.plan = &agents.Item{ID: s.nextID("plan"), Kind: agents.KindPlan, Steps: steps}
			s.send(agents.Event{Type: agents.EventItemStarted, Item: clone(s.plan)})
		}
		s.plan.Steps = steps
		s.send(agents.Event{Type: agents.EventItemUpdated, Item: clone(s.plan)})
	}
}

// chunk streams text into the open item of kind, starting one when the
// open item is of another kind or there is none. The caller holds mu.
func (s *session) chunk(kind string, raw json.RawMessage) {
	var c contentBlock
	if json.Unmarshal(raw, &c) != nil || c.Type != "text" || c.Text == "" {
		return
	}
	if s.open != nil && s.open.Kind != kind {
		s.closeOpen()
	}
	if s.open == nil {
		s.open = &agents.Item{ID: s.nextID(kind), Kind: kind}
		s.send(agents.Event{Type: agents.EventItemStarted, Item: clone(s.open)})
	}
	s.open.Text += c.Text
	s.send(agents.Event{Type: agents.EventItemDelta, ItemID: s.open.ID, Text: c.Text})
}

// closeOpen completes the text or reasoning item being streamed, if any.
// The caller holds mu.
func (s *session) closeOpen() {
	if s.open == nil {
		return
	}
	s.done[s.open.ID] = true
	s.send(agents.Event{Type: agents.EventItemCompleted, Item: clone(s.open)})
	s.open = nil
}

// tool starts or updates the tool call's item, and completes it when its
// status is final. The caller holds mu.
func (s *session) tool(u update) {
	s.closeOpen()
	if u.ToolCallID == "" {
		return
	}
	it, known := s.tools[u.ToolCallID]
	if !known {
		it = &agents.Item{ID: u.ToolCallID, Kind: agents.KindTool, Tool: "other", Status: agents.ToolPending}
		s.tools[u.ToolCallID] = it
	}
	if u.Title != nil {
		it.Title = *u.Title
	}
	if u.Kind != nil && *u.Kind != "" {
		it.Tool = *u.Kind
	}
	if u.Status != nil && *u.Status != "" {
		it.Status = *u.Status
	}
	if len(u.RawInput) > 0 && string(u.RawInput) != "null" {
		it.Input = compact(u.RawInput)
	}
	if out := output(u); out != "" {
		it.Output = truncate(out, maxOutput)
	}
	if !known {
		s.send(agents.Event{Type: agents.EventItemStarted, Item: clone(it)})
	} else {
		s.send(agents.Event{Type: agents.EventItemUpdated, Item: clone(it)})
	}
	if it.Status == agents.ToolCompleted || it.Status == agents.ToolFailed {
		s.done[it.ID] = true
		delete(s.tools, it.ID)
		s.send(agents.Event{Type: agents.EventItemCompleted, Item: clone(it)})
	}
}

// output is what a tool update says it produced: its text content (a diff
// or a terminal named by what it is), else its raw output.
func output(u update) string {
	var content []toolContent
	if len(u.Content) > 0 && json.Unmarshal(u.Content, &content) == nil && len(content) > 0 {
		parts := []string{}
		for _, c := range content {
			switch c.Type {
			case "content":
				if c.Content.Type == "text" {
					parts = append(parts, c.Content.Text)
				}
			case "diff":
				parts = append(parts, "diff "+c.Path)
			case "terminal":
				parts = append(parts, "terminal")
			}
		}
		return strings.Join(parts, "\n")
	}
	if len(u.RawOutput) > 0 && string(u.RawOutput) != "null" {
		var text string
		if json.Unmarshal(u.RawOutput, &text) == nil {
			return text
		}
		return compact(u.RawOutput)
	}
	return ""
}

func (s *session) nextID(kind string) string {
	s.seq++
	return fmt.Sprintf("%s-%s-%d", kind, s.tag, s.seq)
}

func compact(raw json.RawMessage) string {
	var b strings.Builder
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return string(raw)
	}
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	enc.Encode(v)
	return strings.TrimSpace(b.String())
}

// truncate cuts s to at most n bytes on a rune boundary, marking the cut.
func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	cut := n
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + "…"
}

// clone copies an item for an event, so later updates of the turn's state
// do not change what was emitted.
func clone(it *agents.Item) *agents.Item {
	c := *it
	c.Steps = append([]agents.PlanStep(nil), it.Steps...)
	return &c
}
