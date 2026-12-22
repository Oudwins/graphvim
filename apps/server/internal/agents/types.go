// Package agents owns the one agent chat of each PR: its log of events
// (chat.jsonl in the PR's folder), the harness process that answers it, the
// turns queued for it, and the page's view of it as a stream of events. The
// harnesses (Claude Code, Codex, Cursor) are child processes behind the
// Harness interface; agents/acp speaks to them, agents/fake stands in for
// them in tests.
package agents

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
)

// Event types: one chat per PR, a turn per message sent, items inside a
// turn. The log is the chat: the page folds the events into its state, and
// a reload replays them.
const (
	// The harness, model or status changed. Chat is set.
	EventChat = "chat.updated"
	// A message was sent while another turn runs, and waits for it: the
	// fields of EventTurnStarted, which follows when its turn comes.
	EventTurnQueued = "turn.queued"
	// A queued message was taken back before its turn came: Turn.
	EventTurnRemoved = "turn.removed"
	// A message's turn began: Turn, Text and Context are set, and Images
	// when it carries any.
	EventTurnStarted = "turn.started"
	// An item began. Turn and Item are set.
	EventItemStarted = "item.started"
	// Text for an item (assistant text or reasoning): Turn, ItemID, Text.
	EventItemDelta = "item.delta"
	// An item changed (a tool's status or output, a plan's steps): Turn,
	// Item, which replaces the item.
	EventItemUpdated = "item.updated"
	// An item ended: Turn, Item, the whole item; its deltas are not needed
	// to show it.
	EventItemCompleted = "item.completed"
	// A turn ended: Turn, Status (one of the Turn* statuses), Error when it
	// failed.
	EventTurnEnded = "turn.ended"
)

// Chat statuses.
const (
	StatusIdle    = "idle"
	StatusRunning = "running"
	StatusFailed  = "failed"
)

// How a turn ended.
const (
	TurnCompleted   = "completed"
	TurnInterrupted = "interrupted"
	TurnFailed      = "failed"
)

// Item kinds.
const (
	KindText      = "text"
	KindReasoning = "reasoning"
	KindPlan      = "plan"
	KindTool      = "tool"
	KindBlocks    = "blocks"
	KindCite      = "cite"
)

// Tool item statuses, as ACP names them.
const (
	ToolPending    = "pending"
	ToolInProgress = "in_progress"
	ToolCompleted  = "completed"
	ToolFailed     = "failed"
)

// Event is one line of a PR's chat log and one message of its stream. Seq
// numbers the PR's events from 1 and is the SSE id, so a page that
// reconnects is sent what it missed. At is RFC 3339. Which other fields are
// set depends on Type (see the Event* constants).
type Event struct {
	Seq     int          `json:"seq"`
	At      string       `json:"at"`
	Type    string       `json:"type"`
	Chat    *ChatState   `json:"chat,omitempty"`
	Turn    string       `json:"turn,omitempty"`
	Text    string       `json:"text,omitempty"`
	Context *TurnContext `json:"context,omitempty"`
	Images  []Image      `json:"images,omitempty"`
	Item    *Item        `json:"item,omitempty"`
	ItemID  string       `json:"itemId,omitempty"`
	Status  string       `json:"status,omitempty"`
	Error   string       `json:"error,omitempty"`
}

// ChatState is the chat's agent and what it is doing. Harness is a key of
// the config's harnesses, Model one of Models (empty until a session
// started: then the model the harness's own config chose). Models is what the harness offered when its session started.
// Session is the harness's own id for the conversation, used to resume it
// after a restart; empty until a session started. Commands is the slash
// commands (skills among them) the running session offers, for the
// composer's / menu.
type ChatState struct {
	Harness   string    `json:"harness"`
	Model     string    `json:"model,omitempty"`
	Models    []Model   `json:"models,omitempty"`
	Reasoning string    `json:"reasoning,omitempty"`
	Levels    []Model   `json:"levels,omitempty"`
	Commands  []Command `json:"commands,omitempty"`
	Status    string    `json:"status"`
	Session   string    `json:"session,omitempty"`
}

// Model names a choice in the model or reasoning selector.
type Model struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Command is a slash command the agent offers, as ACP's
// available_commands_update names it: sent as /Name.
type Command struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
}

// Screen is what the reviewer's page shows, as it last said: the tab, how
// the chat is open ("closed", "panel" or "full", which hides the page), and
// in view on the page the blocks (their ids), the diff lines of each file's
// side and the nodes of each graph.
type Screen struct {
	Tab    string        `json:"tab,omitempty"`
	Chat   string        `json:"chat"`
	Blocks []string      `json:"blocks"`
	Lines  []ScreenLines `json:"lines"`
	Graphs []ScreenGraph `json:"graphs"`
}

// ScreenLines is the lines in view of one side of a file, [first, last],
// and the hunks they are in.
type ScreenLines struct {
	Path  string   `json:"path"`
	Side  string   `json:"side"`
	Lines []int    `json:"lines"`
	Hunks []string `json:"hunks"`
}

// ScreenGraph is a graph block in view: its nodes in view, the one the
// inspector shows and the one under the cursor.
type ScreenGraph struct {
	Block    string   `json:"block"`
	Nodes    []string `json:"nodes"`
	Selected string   `json:"selected,omitempty"`
	Cursor   string   `json:"cursor,omitempty"`
}

// TurnContext is where the page's cursor was when the message was sent:
// the tab shown, the block under the cursor, and the diff line or visual
// selection (path, side, lines as [start, end]) when there was one, plus
// the files, hunks and tabs the message mentions with @.
type TurnContext struct {
	Tab      string   `json:"tab,omitempty"`
	Block    string   `json:"block,omitempty"`
	Hunk     string   `json:"hunk,omitempty"`
	Path     string   `json:"path,omitempty"`
	Side     string   `json:"side,omitempty"`
	Lines    []int    `json:"lines,omitempty"`
	Mentions []string `json:"mentions,omitempty"`
}

// Image is an image sent with a message, kept in the PR's folder (see
// Manager.ImageFile): ID is its file's name, its content's hash and an
// extension of its type.
type Image struct {
	ID       string `json:"id"`
	MimeType string `json:"mimeType"`
}

// ImageData is an image's bytes and type, as a message brings it and a
// session is sent it.
type ImageData struct {
	MimeType string
	Data     []byte
}

// Item is one thing a turn shows: text or reasoning (Text), a plan (Steps),
// a tool call (Tool, Title, Input, Output, Status), blocks the agent showed
// with the show tool (Blocks, plus the excerpt lines they need in Sources,
// keyed as doc.SourceKey keys them), or citations (Refs).
type Item struct {
	ID      string              `json:"id"`
	Kind    string              `json:"kind"`
	Text    string              `json:"text,omitempty"`
	Steps   []PlanStep          `json:"steps,omitempty"`
	Tool    string              `json:"tool,omitempty"`
	Title   string              `json:"title,omitempty"`
	Input   string              `json:"input,omitempty"`
	Output  string              `json:"output,omitempty"`
	Status  string              `json:"status,omitempty"`
	Blocks  []catalog.Block     `json:"blocks,omitempty"`
	Sources map[string][]string `json:"sources,omitempty"`
	Refs    []Cite              `json:"refs,omitempty"`
}

// UnmarshalJSON dispatches Blocks through the catalog, as a tab's are.
func (it *Item) UnmarshalJSON(data []byte) error {
	type plain Item
	var raw struct {
		plain
		Blocks []json.RawMessage `json:"blocks"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*it = Item(raw.plain)
	it.Blocks = nil
	if raw.Blocks != nil {
		blocks, issues := catalog.UnmarshalBlocks(raw.Blocks)
		if len(issues) > 0 {
			return issues
		}
		it.Blocks = blocks
	}
	return nil
}

// PlanStep is one entry of an agent's plan.
type PlanStep struct {
	Content string `json:"content"`
	Status  string `json:"status"`
}

// Cite is a place in the PR an answer points at: a file, the side of the
// diff (RIGHT for the new file, LEFT for the old), and lines [start, end].
type Cite struct {
	Path  string `json:"path"`
	Side  string `json:"side"`
	Lines []int  `json:"lines"`
}

// Harness starts sessions of one agent: Claude Code, Codex or Cursor
// through ACP, or a fake in tests.
type Harness interface {
	// Start runs the agent for one chat. emit is called with the items of
	// every turn (Type, Item or ItemID and Text set; the Manager numbers
	// them and adds the turn) from any goroutine, never after Close returns.
	Start(ctx context.Context, o StartOptions, emit func(Event)) (Session, error)
}

// StartOptions is what a session starts with. Resume is the harness's
// session id to continue, when there is one; Started reports whether the
// session could be resumed.
type StartOptions struct {
	Cwd        string
	MCPServers []MCPServer
	Model      string
	Resume     string
	// OptionsChanged reports a provider update (reasoning levels, slash
	// commands), even between prompts.
	OptionsChanged func()
}

// MCPServer is a stdio MCP server the agent runs, as ACP's session/new
// names one. Env is passed to it only, never on its command line.
type MCPServer struct {
	Name    string
	Command string
	Args    []string
	Env     map[string]string
}

// Session is one running agent.
type Session interface {
	// ID is the harness's id for the conversation, to resume it later.
	ID() string
	// Resumed is true when Start continued StartOptions.Resume.
	Resumed() bool
	// Models is what the agent offers; may be empty.
	Models() []Model
	// Model is the model the session runs: at start, the one the agent's
	// own config chose; "" when the agent does not say.
	Model() string
	// Reasoning returns the active level and the choices offered by the agent.
	Reasoning() (string, []Model)
	SetReasoning(ctx context.Context, level string) error
	// Commands is the slash commands the agent offers; it may say them only
	// after Start, then StartOptions.OptionsChanged is called.
	Commands() []Command
	// Prompt sends one message, its text and images, and returns when the
	// agent's turn ends: nil when it completed, ErrInterrupted after
	// Cancel.
	Prompt(ctx context.Context, text string, images []ImageData) error
	// SetModel switches the model for the next turns.
	SetModel(ctx context.Context, model string) error
	// Cancel stops the running turn, if any.
	Cancel()
	// Close stops the agent.
	Close() error
}

// ErrInterrupted is what Session.Prompt returns for a turn stopped by
// Cancel.
var ErrInterrupted = errors.New("agents: turn interrupted")
