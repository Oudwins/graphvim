package api

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/httpd"
	"github.com/Oudwins/graphvim/apps/server/internal/outbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

func registerChat(mux *http.ServeMux, h *handlers) {
	mux.HandleFunc("GET /api/agents", h.agents)
	mux.HandleFunc("GET "+prPath+"/chat/events", h.chatEvents)
	mux.HandleFunc("POST "+prPath+"/chat/turns", h.chatTurn)
	mux.HandleFunc("DELETE "+prPath+"/chat/turns/{turn}", h.queuedTurn((*agents.Manager).Unqueue))
	mux.HandleFunc("POST "+prPath+"/chat/turns/{turn}/now", h.queuedTurn((*agents.Manager).SendNow))
	mux.HandleFunc("GET "+prPath+"/chat/images/{image}", h.chatImage)
	mux.HandleFunc("POST "+prPath+"/chat/interrupt", h.chatInterrupt)
	mux.HandleFunc("POST "+prPath+"/chat/warm", h.chatWarm)
	mux.HandleFunc("PUT "+prPath+"/chat/agent", h.chatAgent)
	mux.HandleFunc("PUT "+prPath+"/tabs/{tab}/version", h.tabVersion)
	mux.HandleFunc("PUT "+prPath+"/chat/pins/{tab}", h.pin)
	mux.HandleFunc("PUT "+prPath+"/chat/screen", h.chatScreen)
	// What the agent's graphvim MCP server asks: the PR is the one its
	// session's token names.
	mux.HandleFunc("GET /api/mcp/threads", h.mcpThreads)
	mux.HandleFunc("GET /api/mcp/screen", h.mcpScreen)
	mux.HandleFunc("POST /api/mcp/show", h.mcpShow)
	mux.HandleFunc("POST /api/mcp/cite", h.mcpCite)
	mux.HandleFunc("POST /api/mcp/comment", h.mcpComment)
	mux.HandleFunc("POST /api/mcp/reply", h.mcpReply)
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

// TurnInput is the body of POST .../chat/turns: a message, where the
// page's cursor was, the images pasted in it, and the turn's id, the
// page's (see agents.Manager.Send).
type TurnInput struct {
	ID      string             `json:"id"`
	Text    string             `json:"text"`
	Context agents.TurnContext `json:"context"`
	Images  []ImageInput       `json:"images,omitempty"`
}

// ImageInput is an image of a message: its type and its bytes in base64.
type ImageInput struct {
	MimeType string `json:"mimeType"`
	Data     []byte `json:"data"`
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
	images := []agents.ImageData{}
	for _, img := range in.Images {
		images = append(images, agents.ImageData{MimeType: img.MimeType, Data: img.Data})
	}
	if err := h.d.Agents.Send(pr, in.ID, in.Text, in.Context, images...); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

// queuedTurn handles a request on a message that waits for its turn, with
// what act does to it.
func (h *handlers) queuedTurn(act func(*agents.Manager, paths.PR, string) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		pr, ok := h.pr(w, r)
		if !ok {
			return
		}
		err := act(h.d.Agents, pr, r.PathValue("turn"))
		switch {
		case errors.Is(err, agents.ErrNotQueued):
			http.Error(w, "the message is not queued any more", http.StatusConflict)
		case err != nil:
			http.Error(w, err.Error(), http.StatusInternalServerError)
		default:
			w.WriteHeader(http.StatusNoContent)
		}
	}
}

// chatImage serves an image sent in the PR's chat.
func (h *handlers) chatImage(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	file, ok := h.d.Agents.ImageFile(pr, r.PathValue("image"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	http.ServeFile(w, r, file)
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
	Harness   string `json:"harness"`
	Model     string `json:"model"`
	Reasoning string `json:"reasoning,omitempty"`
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
	var err error
	if in.Reasoning != "" {
		err = h.d.Agents.SetReasoning(pr, in.Harness, in.Model, in.Reasoning)
	} else {
		err = h.d.Agents.SetAgent(pr, in.Harness, in.Model)
	}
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

// chatScreen keeps what the page shows, for the agent's screen tool.
func (h *handlers) chatScreen(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.pr(w, r)
	if !ok {
		return
	}
	var in agents.Screen
	if err := decodeStrict(r.Body, &in); failed(w, err) {
		return
	}
	if err := h.d.Agents.SetScreen(pr, in); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// MCPScreen is GET /api/mcp/screen: what the page last said it shows, and
// how many seconds ago.
type MCPScreen struct {
	Screen  agents.Screen `json:"screen"`
	Seconds int           `json:"seconds"`
}

func (h *handlers) mcpScreen(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.mcpPR(w, r)
	if !ok {
		return
	}
	s, at, err := h.d.Agents.Screen(pr)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if at.IsZero() {
		http.Error(w, "the reviewer's page has not said what it shows: it is not open", http.StatusConflict)
		return
	}
	writeJSON(w, http.StatusOK, MCPScreen{Screen: s, Seconds: int(time.Since(at).Seconds())})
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

// mcpThreads answers the PR's review threads as the page last read them
// from GitHub (an empty list before any read).
func (h *handlers) mcpThreads(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.mcpPR(w, r)
	if !ok {
		return
	}
	threads, err := h.threads(pr)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, threads)
}

func (h *handlers) threads(pr paths.PR) ([]github.Thread, error) {
	live := github.Snapshot{Threads: []github.Thread{}}
	if data, err := os.ReadFile(paths.Snapshot(h.d.PRs.Root, pr)); err == nil {
		if err := json.Unmarshal(data, &live); err != nil {
			return nil, err
		}
	}
	return live.Threads, nil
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
	issues := catalog.Issues{}
	for i, c := range in.Refs {
		issues = append(issues, checkCite(snap, "refs["+strconv.Itoa(i)+"].", c)...)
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

// checkCite is what is wrong with c, a place in snap's files, its fields'
// paths starting with at.
func checkCite(snap doc.Snapshot, at string, c agents.Cite) catalog.Issues {
	known := false
	for _, f := range snap.Files {
		known = known || f.Path == c.Path
	}
	switch {
	case !known:
		return catalog.Issues{{Path: at + "path", Message: "not a file the PR changes: " + c.Path}}
	case c.Side != "LEFT" && c.Side != "RIGHT":
		return catalog.Issues{{Path: at + "side", Message: `side is "RIGHT" (the new file) or "LEFT" (the old one)`}}
	case len(c.Lines) != 2 || c.Lines[0] < 1 || c.Lines[0] > c.Lines[1]:
		return catalog.Issues{{Path: at + "lines", Message: "lines is [start, end], from 1"}}
	}
	return nil
}

// CommentInput is the body of POST /api/mcp/comment: a comment on lines of
// the diff, which starts a thread.
type CommentInput struct {
	agents.Cite
	Body string `json:"body"`
}

// mcpComment queues a thread on the lines for the reviewer's pending
// review, as the page's comment does, on the commit of the diff the agent
// read.
func (h *handlers) mcpComment(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.mcpPR(w, r)
	if !ok {
		return
	}
	var in CommentInput
	if err := decodeStrict(r.Body, &in); failed(w, err) {
		return
	}
	snap, err := h.d.PRs.Snapshot(pr)
	if gone(w, err) || failed(w, err) {
		return
	}
	issues := checkCite(snap, "", in.Cite)
	if len(issues) == 0 && git.RealPath(in.Path) != in.Path {
		issues = catalog.Issues{{Path: "path", Message: "the name is shown escaped, and graphvim does not send escaped names to GitHub"}}
	}
	if strings.TrimSpace(in.Body) == "" {
		issues = append(issues, catalog.Issue{Path: "body", Message: "body is empty"})
	}
	if len(issues) > 0 {
		failed(w, issues)
		return
	}
	thread := outbox.Write{Kind: outbox.KindThread, CommitOid: snap.Pr.HeadOid, Path: in.Path, Line: in.Lines[1], Side: in.Side, Body: in.Body}
	if in.Lines[0] != in.Lines[1] {
		thread.StartLine, thread.StartSide = &in.Lines[0], &in.Side
	}
	h.review(w, pr, thread)
}

// ReplyInput is the body of POST /api/mcp/reply: a reply to one of the
// PR's review threads.
type ReplyInput struct {
	Thread string `json:"thread"`
	Body   string `json:"body"`
}

// mcpReply queues the reply for the reviewer's pending review, as the
// page's reply does.
func (h *handlers) mcpReply(w http.ResponseWriter, r *http.Request) {
	pr, ok := h.mcpPR(w, r)
	if !ok {
		return
	}
	var in ReplyInput
	if err := decodeStrict(r.Body, &in); failed(w, err) {
		return
	}
	snap, err := h.d.PRs.Snapshot(pr)
	if gone(w, err) || failed(w, err) {
		return
	}
	threads, err := h.threads(pr)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	issues := catalog.Issues{}
	if !slices.ContainsFunc(threads, func(t github.Thread) bool { return t.ID == in.Thread }) {
		issues = append(issues, catalog.Issue{Path: "thread", Message: fmt.Sprintf("not a thread of the PR: %q (threads lists them)", in.Thread)})
	}
	if strings.TrimSpace(in.Body) == "" {
		issues = append(issues, catalog.Issue{Path: "body", Message: "body is empty"})
	}
	if len(issues) > 0 {
		failed(w, issues)
		return
	}
	h.review(w, pr, outbox.Write{Kind: outbox.KindReply, CommitOid: snap.Pr.HeadOid, Thread: in.Thread, Body: in.Body})
}

// review queues a write to the reviewer's pending review in the outbox, as
// the page's writes are, and answers 202 with no body: the reviewer's page
// shows it as being sent, then GitHub's refusal if any.
func (h *handlers) review(w http.ResponseWriter, pr paths.PR, write outbox.Write) {
	id := make([]byte, 12)
	rand.Read(id)
	if _, err := h.d.Outbox.Add("agent-"+hex.EncodeToString(id), pr, write); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

func (h *handlers) show(w http.ResponseWriter, pr paths.PR, item agents.Item) {
	if err := h.d.Agents.Show(pr, item); err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
