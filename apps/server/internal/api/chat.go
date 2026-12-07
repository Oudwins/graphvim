package api

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/httpd"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

func registerChat(mux *http.ServeMux, h *handlers) {
	mux.HandleFunc("GET /api/agents", h.agents)
	mux.HandleFunc("GET "+prPath+"/chat/events", h.chatEvents)
	mux.HandleFunc("POST "+prPath+"/chat/turns", h.chatTurn)
	mux.HandleFunc("POST "+prPath+"/chat/interrupt", h.chatInterrupt)
	mux.HandleFunc("POST "+prPath+"/chat/warm", h.chatWarm)
	mux.HandleFunc("PUT "+prPath+"/chat/agent", h.chatAgent)
	mux.HandleFunc("PUT "+prPath+"/tabs/{tab}/version", h.tabVersion)
	mux.HandleFunc("PUT "+prPath+"/chat/pins/{tab}", h.pin)
	// What the agent's graphvim MCP server asks: the PR is the one its
	// session's token names.
	mux.HandleFunc("GET /api/mcp/context", h.mcpContext)
	mux.HandleFunc("GET /api/mcp/threads", h.mcpThreads)
	mux.HandleFunc("POST /api/mcp/show", h.mcpShow)
	mux.HandleFunc("POST /api/mcp/cite", h.mcpCite)
}

// Agents is GET /api/agents: the harnesses the config names, the default
// first, and why the config's agents setting could not be used.
type Agents struct {
	Harnesses []string `json:"harnesses"`
	Error     string   `json:"error,omitempty"`
}

func (h *handlers) agents(w http.ResponseWriter, _ *http.Request) {
	cfg, err := h.d.Agents.Config()
	out := Agents{Harnesses: cfg.Names()}
	if err != nil {
		out.Error = err.Error()
	}
	writeJSON(w, http.StatusOK, out)
}

// chatEvents streams the PR's chat as "chat" events, each an agents.Event
// with its seq as the SSE id: from the start, or after the Last-Event-ID
// the browser sends when it reconnects.
func (h *handlers) chatEvents(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	after, _ := strconv.Atoi(r.Header.Get("Last-Event-ID"))
	ready, stop, err := h.d.Agents.Subscribe(pr)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	defer stop()
	sse, ok := httpd.OpenSSE(w)
	if !ok {
		return
	}
	for {
		events, err := h.d.Agents.Events(pr, after)
		if err != nil {
			log.Printf("chat events %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
			return
		}
		for _, e := range events {
			data, err := json.Marshal(e)
			if err != nil {
				log.Printf("chat event: %v", err)
				continue
			}
			sse.SendID(e.Seq, "chat", data)
			after = e.Seq
		}
		select {
		case <-r.Context().Done():
			return
		case <-ready:
		}
	}
}

// TurnInput is the body of POST .../chat/turns: a message and where the
// page's cursor was.
type TurnInput struct {
	Text    string             `json:"text"`
	Context agents.TurnContext `json:"context"`
}

func (h *handlers) chatTurn(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	var in TurnInput
	if err := decodeStrict(r.Body, &in); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if err := h.d.Agents.Send(pr, in.Text, in.Context); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

func (h *handlers) chatInterrupt(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	if err := h.d.Agents.Interrupt(pr); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// chatWarm starts the PR's agent ahead of the first message (the panel
// opened), so its models come in a chat.updated event.
func (h *handlers) chatWarm(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	if err := h.d.Agents.Warm(pr); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

// AgentInput is the body of PUT .../chat/agent: the harness (a name from
// GET /api/agents) and model (empty: the harness's default) to use.
type AgentInput struct {
	Harness string `json:"harness"`
	Model   string `json:"model"`
}

func (h *handlers) chatAgent(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	var in AgentInput
	if err := decodeStrict(r.Body, &in); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	err := h.d.Agents.SetAgent(pr, in.Harness, in.Model)
	switch {
	case errors.Is(err, agents.ErrBusy):
		http.Error(w, "the agent is answering; stop it or wait before changing harness", http.StatusConflict)
	case err != nil:
		http.Error(w, err.Error(), http.StatusBadRequest)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// VersionInput is the body of PUT .../tabs/{tab}/version: the version of
// the tab's history to put back (see doc.Store.ShowVersion).
type VersionInput struct {
	Version int `json:"version"`
}

func (h *handlers) tabVersion(w http.ResponseWriter, r *http.Request) {
	var in VersionInput
	err := decodeStrict(r.Body, &in)
	h.write(w, r, err, func(s *doc.Store) error {
		return s.ShowVersion(r.PathValue("tab"), in.Version)
	})
}

// PinInput is the body of PUT .../chat/pins/{tab}: an answer of the chat
// put as a tab (gP). It is the page's write, not a file an editor checks,
// so it has no "$schema".
type PinInput struct {
	Title  string          `json:"title"`
	Blocks []catalog.Block `json:"blocks"`
}

// UnmarshalJSON dispatches blocks through the catalog.
func (in *PinInput) UnmarshalJSON(data []byte) error {
	var raw struct {
		Title  string            `json:"title"`
		Blocks []json.RawMessage `json:"blocks"`
	}
	if err := catalog.DecodeStrict(data, &raw); err != nil {
		return err
	}
	blocks, issues := catalog.UnmarshalBlocks(raw.Blocks)
	if len(issues) > 0 {
		for i := range issues {
			issues[i].Path = "blocks" + issues[i].Path
		}
		return issues
	}
	in.Title, in.Blocks = raw.Title, blocks
	return nil
}

func (h *handlers) pin(w http.ResponseWriter, r *http.Request) {
	var in PinInput
	err := json.NewDecoder(r.Body).Decode(&in)
	h.write(w, r, err, func(s *doc.Store) error {
		return s.PutTab(doc.Tab{ID: r.PathValue("tab"), Title: in.Title, Blocks: in.Blocks}, -1)
	})
}

// mcpPR is the PR the request's bearer token names, or a 403.
func (h *handlers) mcpPR(w http.ResponseWriter, r *http.Request) (paths.PR, bool) {
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if ok {
		if pr, found := h.d.Agents.PROf(token); found {
			return pr, true
		}
	}
	http.Error(w, "no agent session holds this token", http.StatusForbidden)
	return paths.PR{}, false
}

// MCPContext is GET /api/mcp/context: the PR and where the reviewer's
// cursor was when they sent the running turn.
type MCPContext struct {
	PR      paths.PR           `json:"pr"`
	Context agents.TurnContext `json:"context"`
}

func (h *handlers) mcpContext(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.mcpPR(w, r)
	if !ok {
		return
	}
	tc, err := h.d.Agents.Context(pr)
	if err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	writeJSON(w, http.StatusOK, MCPContext{PR: pr, Context: tc})
}

// mcpThreads answers the PR's review threads as the page last read them
// from GitHub (an empty list before any read).
func (h *handlers) mcpThreads(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.mcpPR(w, r)
	if !ok {
		return
	}
	live := github.Snapshot{Threads: []github.Thread{}}
	if data, err := os.ReadFile(paths.Snapshot(h.d.PRs.Root, pr)); err == nil {
		if err := json.Unmarshal(data, &live); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
	}
	writeJSON(w, http.StatusOK, live.Threads)
}

// ShowInput is the body of POST /api/mcp/show: blocks for the chat.
type ShowInput struct {
	Blocks []catalog.Block `json:"blocks"`
}

// UnmarshalJSON dispatches blocks through the catalog.
func (in *ShowInput) UnmarshalJSON(data []byte) error {
	var raw struct {
		Blocks []json.RawMessage `json:"blocks"`
	}
	if err := catalog.DecodeStrict(data, &raw); err != nil {
		return err
	}
	blocks, issues := catalog.UnmarshalBlocks(raw.Blocks)
	if len(issues) > 0 {
		for i := range issues {
			issues[i].Path = "blocks" + issues[i].Path
		}
		return issues
	}
	in.Blocks = blocks
	return nil
}

// mcpShow checks the blocks against the PR's base, as a tab write would,
// and shows them in the running turn: 422 with the issues, else 204.
func (h *handlers) mcpShow(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.mcpPR(w, r)
	if !ok {
		return
	}
	var in ShowInput
	if err := json.NewDecoder(r.Body).Decode(&in); failed(w, err) {
		return
	}
	if len(in.Blocks) == 0 {
		failed(w, errors.New("blocks is empty"))
		return
	}
	issues, sources, err := h.d.PRs.CheckBlocks(pr, in.Blocks)
	if gone(w, err) || failed(w, err) {
		return
	}
	if len(issues) > 0 {
		failed(w, issues)
		return
	}
	h.show(w, pr, agents.Item{Kind: agents.KindBlocks, Blocks: in.Blocks, Sources: sources})
}

// CiteInput is the body of POST /api/mcp/cite.
type CiteInput struct {
	Refs []agents.Cite `json:"refs"`
}

// mcpCite checks each citation names a file of the PR, a side and a line
// range, and shows them in the running turn.
func (h *handlers) mcpCite(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.mcpPR(w, r)
	if !ok {
		return
	}
	var in CiteInput
	if err := decodeStrict(r.Body, &in); failed(w, err) {
		return
	}
	snap, err := h.d.PRs.Snapshot(pr)
	if gone(w, err) || failed(w, err) {
		return
	}
	files := map[string]bool{}
	for _, f := range snap.Files {
		files[f.Path] = true
	}
	issues := catalog.Issues{}
	for i, c := range in.Refs {
		at := "refs[" + strconv.Itoa(i) + "]"
		switch {
		case !files[c.Path]:
			issues = append(issues, catalog.Issue{Path: at + ".path", Message: "not a file the PR changes: " + c.Path})
		case c.Side != "LEFT" && c.Side != "RIGHT":
			issues = append(issues, catalog.Issue{Path: at + ".side", Message: `side is "RIGHT" (the new file) or "LEFT" (the old one)`})
		case len(c.Lines) != 2 || c.Lines[0] < 1 || c.Lines[0] > c.Lines[1]:
			issues = append(issues, catalog.Issue{Path: at + ".lines", Message: "lines is [start, end], from 1"})
		}
	}
	if len(in.Refs) == 0 {
		issues = append(issues, catalog.Issue{Path: "refs", Message: "refs is empty"})
	}
	if len(issues) > 0 {
		failed(w, issues)
		return
	}
	h.show(w, pr, agents.Item{Kind: agents.KindCite, Refs: in.Refs})
}

func (h *handlers) show(w http.ResponseWriter, pr paths.PR, item agents.Item) {
	if err := h.d.Agents.Show(pr, item); err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
