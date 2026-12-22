package agents

import (
	"bufio"
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/atomicfile"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// ErrBusy is the error of a harness change while a turn runs.
var ErrBusy = errors.New("agents: a turn is running")

// ErrNotQueued is the error of taking back or hurrying a message that does
// not wait: its turn came, or it was taken back.
var ErrNotQueued = errors.New("agents: the message is not queued")

// ErrNoTurn is the error of a show or cite with no turn running: the agent
// can only answer in a turn.
var ErrNoTurn = errors.New("agents: no turn is running")

// Manager runs the one chat of each PR. The function fields are its
// dependencies, set before first use.
type Manager struct {
	// Dir is the PR's folder, where chat.jsonl lives.
	Dir func(pr paths.PR) string
	// Config reads the agents setting, again for each session started.
	Config func() (Config, error)
	// NewHarness makes the harness a config entry names.
	NewHarness func(name string, h HarnessConfig) Harness
	// Workdir is the agent's working directory for the PR, moved to the
	// PR's head when it is a checkout of it (see prs.Stores.Worktree).
	Workdir func(ctx context.Context, pr paths.PR) (dir string, err error)
	// MCP is the graphvim MCP server a session of pr runs, holding token.
	MCP func(pr paths.PR, token string) MCPServer
	// IdleAfter stops a session nobody prompted for that long; it resumes
	// on the next message. Zero: 30 minutes.
	IdleAfter time.Duration
	// CoalesceDeltas is how long text deltas gather before they go out as
	// one event. Zero: 100 ms.
	CoalesceDeltas time.Duration
	// StopGrace is how long a stopped turn may take to end before its
	// agent is stopped. Zero: 10 seconds.
	StopGrace time.Duration
	// Now is the clock events are stamped with; nil: time.Now.
	Now func() time.Time

	mu     sync.Mutex
	chats  map[paths.PR]*chat
	tokens map[string]paths.PR
}

// chat is one PR's chat. Everything in it is guarded by mu.
type chat struct {
	m    *Manager
	pr   paths.PR
	file string

	mu     sync.Mutex
	events []Event
	seq    int
	state  ChatState
	subs   map[chan struct{}]bool

	queue   []queued
	running *running
	session Session
	// model is the one the session runs; unprompted is set while a new
	// session has not had its first prompt. starting serialises starts.
	model        string
	levelPending bool // the user chose a level for the next prompt
	unprompted   bool
	starting     sync.Mutex
	token        string
	// handover is set when the next session must be told the earlier
	// turns: the harness changed, or the old session could not be resumed.
	handover bool
	// switches counts the harness switches, so a start knows whether its
	// harness is still the one chosen.
	switches int
	idle     *time.Timer
	// What the page last said it shows, and when.
	screen   Screen
	screenAt time.Time
	// The text delta gathering for the item it names.
	delta      Event
	deltaTimer *time.Timer
}

type queued struct {
	turn    string
	text    string
	context TurnContext
	images  []Image
}

type running struct {
	queued
	cancel context.CancelFunc
	// interrupted is set by Interrupt, so the turn ends as interrupted even
	// if the harness reports it differently.
	interrupted bool
}

func (m *Manager) now() time.Time {
	if m.Now != nil {
		return m.Now()
	}
	return time.Now()
}

// get returns pr's chat, read from its log the first time.
func (m *Manager) get(pr paths.PR) (*chat, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if c, ok := m.chats[pr]; ok {
		return c, nil
	}
	if m.chats == nil {
		m.chats = map[paths.PR]*chat{}
		m.tokens = map[string]paths.PR{}
	}
	c := &chat{m: m, pr: pr, file: filepath.Join(m.Dir(pr), "chat.jsonl"), subs: map[chan struct{}]bool{}}
	if err := c.load(); err != nil {
		return nil, err
	}
	m.chats[pr] = c
	return c, nil
}

// load reads the log. A turn the log leaves running ended when the daemon
// stopped, so it is ended as failed; the harness's session id in the log
// lets the next session resume the conversation.
func (c *chat) load() error {
	cfg, err := c.m.Config()
	if err != nil {
		log.Printf("agents config: %v", err)
	}
	c.state = ChatState{Harness: cfg.Default, Status: StatusIdle}
	f, err := os.Open(c.file)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(nil, 64<<20)
	// The turns sent and not ended, in order: a crash can leave the one
	// running and the ones queued after it.
	open := []string{}
	for sc.Scan() {
		var e Event
		if err := json.Unmarshal(sc.Bytes(), &e); err != nil {
			// A line cut short by a crash is the last one; anything else
			// is skipped too rather than losing the chat.
			log.Printf("%s: skip a line: %v", c.file, err)
			continue
		}
		c.events = append(c.events, e)
		c.seq = max(c.seq, e.Seq)
		switch e.Type {
		case EventChat:
			c.state = *e.Chat
		case EventTurnQueued, EventTurnStarted:
			if !slices.Contains(open, e.Turn) {
				open = append(open, e.Turn)
			}
		case EventTurnEnded, EventTurnRemoved:
			open = slices.DeleteFunc(open, func(t string) bool { return t == e.Turn })
		}
	}
	if err := sc.Err(); err != nil {
		return err
	}
	// A line cut short by a crash would swallow the next one written.
	if info, err := f.Stat(); err == nil && info.Size() > 0 {
		last := make([]byte, 1)
		if _, err := f.ReadAt(last, info.Size()-1); err == nil && last[0] != '\n' {
			if err := c.writeRaw([]byte("\n")); err != nil {
				return err
			}
		}
	}
	c.state.Status = StatusIdle
	for _, turn := range open {
		c.add(Event{Type: EventTurnEnded, Turn: turn, Status: TurnFailed, Error: "graphvim stopped during this turn"})
	}
	return nil
}

// add numbers e, keeps it, writes it to the log and tells every
// subscriber. Deltas are written too, so a seq the page saw is never
// handed out again after a restart. The caller holds c.mu, except in load.
func (c *chat) add(e Event) Event {
	if e.Type != EventItemDelta {
		c.flushDelta()
	}
	c.seq++
	e.Seq = c.seq
	e.At = c.m.now().UTC().Format(time.RFC3339Nano)
	c.events = append(c.events, e)
	if err := c.write(e); err != nil {
		log.Printf("%s: %v", c.file, err)
	}
	for ch := range c.subs {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
	return e
}

func (c *chat) write(e Event) error {
	line, err := json.Marshal(e)
	if err != nil {
		return err
	}
	return c.writeRaw(append(line, '\n'))
}

func (c *chat) writeRaw(data []byte) error {
	if err := os.MkdirAll(filepath.Dir(c.file), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(c.file, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	return err
}

// setState announces the chat's new state.
func (c *chat) setState(update func(*ChatState)) {
	update(&c.state)
	state := c.state
	c.add(Event{Type: EventChat, Chat: &state})
}

// Events returns pr's events after seq, skipping the deltas of items that
// completed since (the completion has their text), and the chat's state.
func (m *Manager) Events(pr paths.PR, after int) ([]Event, error) {
	c, err := m.get(pr)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	completed := map[string]bool{}
	for _, e := range c.events {
		if e.Seq > after && e.Type == EventItemCompleted {
			completed[e.Item.ID] = true
		}
	}
	out := []Event{}
	for _, e := range c.events {
		if e.Seq <= after || e.Type == EventItemDelta && completed[e.ItemID] {
			continue
		}
		out = append(out, e)
	}
	return out, nil
}

// State is pr's chat state: its harness, model and status.
func (m *Manager) State(pr paths.PR) (ChatState, error) {
	c, err := m.get(pr)
	if err != nil {
		return ChatState{}, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.state, nil
}

// Subscribe returns a channel that receives a value whenever pr's chat has
// new events (read them with Events), and the function that stops it.
func (m *Manager) Subscribe(pr paths.PR) (<-chan struct{}, func(), error) {
	c, err := m.get(pr)
	if err != nil {
		return nil, nil, err
	}
	ch := make(chan struct{}, 1)
	c.mu.Lock()
	c.subs[ch] = true
	c.mu.Unlock()
	return ch, func() {
		c.mu.Lock()
		delete(c.subs, ch)
		c.mu.Unlock()
	}, nil
}

// turnID is what a client's turn id may be.
var turnID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,100}$`)

// imageTypes are the image types a message may carry, as the agents take
// them, and their files' extensions.
var imageTypes = map[string]string{
	"image/png":  ".png",
	"image/jpeg": ".jpg",
	"image/gif":  ".gif",
	"image/webp": ".webp",
}

// Limits of a message's images: the agents refuse bigger ones.
const (
	maxImages     = 10
	maxImageBytes = 5 << 20
)

// imageID is what an image's id is: its content's sha256 and extension.
var imageID = regexp.MustCompile(`^[0-9a-f]{64}\.(png|jpg|gif|webp)$`)

// Send adds a message to pr's chat as the turn id, the client's so its
// page tells the turn it shows before the daemon has it (empty: the daemon
// makes one). Its images are kept in the PR's folder. It runs now, or after
// the turns queued before it.
func (m *Manager) Send(pr paths.PR, id, text string, tc TurnContext, images ...ImageData) error {
	if strings.TrimSpace(text) == "" && len(images) == 0 {
		return errors.New("agents: the message is empty")
	}
	if id == "" {
		id = newID("t")
	}
	if !turnID.MatchString(id) {
		return fmt.Errorf("agents: the turn id %q is not 1 to 100 letters, digits, '-' or '_'", id)
	}
	kept, err := m.keepImages(pr, images)
	if err != nil {
		return err
	}
	c, err := m.get(pr)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	q := queued{turn: id, text: text, context: tc, images: kept}
	c.queue = append(c.queue, q)
	if c.running == nil {
		c.next()
	} else {
		c.add(q.event(EventTurnQueued))
	}
	return nil
}

// event is the event of type typ that carries the message.
func (q queued) event(typ string) Event {
	return Event{Type: typ, Turn: q.turn, Text: q.text, Context: &q.context, Images: q.images}
}

// take takes turn off the queue. The caller holds c.mu.
func (c *chat) take(turn string) (queued, error) {
	i := slices.IndexFunc(c.queue, func(q queued) bool { return q.turn == turn })
	if i < 0 {
		return queued{}, ErrNotQueued
	}
	q := c.queue[i]
	c.queue = slices.Delete(c.queue, i, i+1)
	return q, nil
}

// Unqueue takes back a queued message of pr's chat: the agent never sees it.
func (m *Manager) Unqueue(pr paths.PR, turn string) error {
	c, err := m.get(pr)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, err := c.take(turn); err != nil {
		return err
	}
	c.add(Event{Type: EventTurnRemoved, Turn: turn})
	return nil
}

// SendNow stops pr's running turn and runs the queued one named next, ahead
// of the others, which stay queued.
func (m *Manager) SendNow(pr paths.PR, turn string) error {
	c, err := m.get(pr)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	q, err := c.take(turn)
	if err != nil {
		return err
	}
	c.queue = slices.Insert(c.queue, 0, q)
	// Only the turn's own context stops it: Session.Cancel stops whichever
	// turn runs when it is called, which may be this message's by then.
	c.stopRunning()
	return nil
}

// keepImages writes images to the PR's folder, each named by its id.
func (m *Manager) keepImages(pr paths.PR, images []ImageData) ([]Image, error) {
	if len(images) > maxImages {
		return nil, fmt.Errorf("agents: a message carries at most %d images", maxImages)
	}
	kept := []Image{}
	for i, img := range images {
		ext, ok := imageTypes[img.MimeType]
		switch {
		case !ok:
			return nil, fmt.Errorf("agents: image %d is %q, not PNG, JPEG, GIF or WebP", i+1, img.MimeType)
		case len(img.Data) == 0:
			return nil, fmt.Errorf("agents: image %d is empty", i+1)
		case len(img.Data) > maxImageBytes:
			return nil, fmt.Errorf("agents: image %d is over %d MB", i+1, maxImageBytes>>20)
		}
		sum := sha256.Sum256(img.Data)
		id := hex.EncodeToString(sum[:]) + ext
		if err := atomicfile.Write(filepath.Join(m.Dir(pr), "images", id), img.Data); err != nil {
			return nil, err
		}
		kept = append(kept, Image{ID: id, MimeType: img.MimeType})
	}
	return kept, nil
}

// ImageFile is the file of the image id sent in pr's chat, when id is one.
func (m *Manager) ImageFile(pr paths.PR, id string) (string, bool) {
	if !imageID.MatchString(id) {
		return "", false
	}
	return filepath.Join(m.Dir(pr), "images", id), true
}

// readImages reads the images a message carries from the PR's folder.
func (m *Manager) readImages(pr paths.PR, images []Image) ([]ImageData, error) {
	out := []ImageData{}
	for _, img := range images {
		file, ok := m.ImageFile(pr, img.ID)
		if !ok {
			return nil, fmt.Errorf("agents: no image %q", img.ID)
		}
		data, err := os.ReadFile(file)
		if err != nil {
			return nil, fmt.Errorf("read the image %s: %w", img.ID, err)
		}
		out = append(out, ImageData{MimeType: img.MimeType, Data: data})
	}
	return out, nil
}

// Interrupt stops pr's running turn and drops the queued ones.
func (m *Manager) Interrupt(pr paths.PR) error {
	c, err := m.get(pr)
	if err != nil {
		return err
	}
	c.mu.Lock()
	for _, q := range c.queue {
		c.add(Event{Type: EventTurnEnded, Turn: q.turn, Status: TurnInterrupted})
	}
	c.queue = nil
	session := c.stopRunning()
	c.mu.Unlock()
	// Not under c.mu: the session takes its own lock to cancel, which it
	// holds while it emits, and emit takes c.mu.
	if session != nil {
		session.Cancel()
	}
	return nil
}

// stopRunning ends the running turn, if any, as interrupted, and returns
// the session that runs it. The caller holds c.mu.
func (c *chat) stopRunning() Session {
	r := c.running
	if r == nil {
		return nil
	}
	r.interrupted = true
	session := c.session
	r.cancel()
	// An agent that does not end the turn when asked is stopped, so the
	// chat is never left busy; the next turn starts it again.
	grace := c.m.StopGrace
	if grace == 0 {
		grace = 10 * time.Second
	}
	time.AfterFunc(grace, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.running == r && c.session == session {
			c.closeSession()
		}
	})
	return session
}

// SetReasoning selects a level for the next prompt of the displayed model.
func (m *Manager) SetReasoning(pr paths.PR, harness, model, level string) error {
	c, err := m.get(pr)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if harness != c.state.Harness || model != c.state.Model || !hasLevel(c.state.Levels, level) {
		return fmt.Errorf("agents: reasoning level %q is not available for this model", level)
	}
	c.levelPending = true
	c.setState(func(s *ChatState) { s.Reasoning = level })
	return nil
}

func hasLevel(levels []Model, level string) bool {
	return slices.ContainsFunc(levels, func(l Model) bool { return l.ID == level })
}

// SetAgent changes pr's harness or model. A new harness starts a new
// session that is told the earlier turns; a new model is switched to
// before the next turn.
func (m *Manager) SetAgent(pr paths.PR, harness, model string) error {
	cfg, err := m.Config()
	if err != nil {
		return err
	}
	if _, ok := cfg.Harnesses[harness]; !ok {
		return fmt.Errorf("agents: unknown harness %q (config: %v)", harness, cfg.Names())
	}
	c, err := m.get(pr)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if harness == c.state.Harness && model == c.state.Model {
		return nil
	}
	// A running session cannot go back to its harness's default: a resumed
	// one keeps the model it had.
	if harness == c.state.Harness && model == "" {
		return errors.New("agents: pick one of the harness's models")
	}
	if harness != c.state.Harness {
		if c.running != nil || len(c.queue) > 0 {
			return ErrBusy
		}
		c.closeSession()
		c.handover = c.hasTurns()
		c.switches++
		c.levelPending = false
		c.setState(func(s *ChatState) {
			s.Harness, s.Model, s.Models, s.Session = harness, model, nil, ""
			s.Reasoning, s.Levels, s.Commands = "", nil, nil
		})
		return nil
	}
	// Only the new model can tell us which levels it supports.
	c.levelPending = false
	c.setState(func(s *ChatState) {
		s.Model, s.Reasoning, s.Levels = model, "", nil
		if c.session != nil && model == c.model {
			s.Reasoning, s.Levels = c.session.Reasoning()
		}
	})
	return nil
}

func (c *chat) hasTurns() bool {
	for _, e := range c.events {
		if e.Type == EventTurnStarted {
			return true
		}
	}
	return false
}

// next starts the first queued turn. The caller holds c.mu.
func (c *chat) next() {
	if len(c.queue) == 0 {
		c.setState(func(s *ChatState) {
			if s.Status == StatusRunning {
				s.Status = StatusIdle
			}
		})
		c.armIdle()
		if c.session != nil && c.state.Model != c.model {
			go c.warm()
		}
		return
	}
	q := c.queue[0]
	c.queue = c.queue[1:]
	ctx, cancel := context.WithCancel(context.Background())
	c.running = &running{queued: q, cancel: cancel}
	c.add(q.event(EventTurnStarted))
	if c.idle != nil {
		c.idle.Stop()
	}
	if c.state.Status != StatusRunning {
		c.setState(func(s *ChatState) { s.Status = StatusRunning })
	}
	go c.run(ctx, c.running)
}

// run runs one turn: starts the session if there is none, prompts it, and
// ends the turn with how it went.
func (c *chat) run(ctx context.Context, r *running) {
	status, msg := TurnCompleted, ""
	err := c.prompt(ctx, r)
	c.mu.Lock()
	defer c.mu.Unlock()
	r.cancel()
	switch {
	case r.interrupted || errors.Is(err, ErrInterrupted):
		status = TurnInterrupted
	case err != nil:
		status, msg = TurnFailed, err.Error()
		// The harness may be gone: the next turn starts a new session,
		// which resumes this one's conversation.
		c.closeSession()
	}
	c.running = nil
	c.add(Event{Type: EventTurnEnded, Turn: r.turn, Status: status, Error: msg})
	if status == TurnFailed && len(c.queue) == 0 {
		c.setState(func(s *ChatState) { s.Status = StatusFailed })
		return
	}
	c.next()
}

func (c *chat) prompt(ctx context.Context, r *running) error {
	c.mu.Lock()
	refresh := c.session != nil
	c.mu.Unlock()
	if refresh {
		c.refreshWorkdir(ctx)
	}
	session, err := c.ensure(ctx, false)
	if err != nil {
		return err
	}
	c.mu.Lock()
	reasoning := c.state.Reasoning
	c.levelPending = false
	c.mu.Unlock()
	if current, _ := session.Reasoning(); reasoning != "" && reasoning != current {
		err := session.SetReasoning(ctx, reasoning)
		c.mu.Lock()
		if c.session == session && c.model == c.state.Model && !c.levelPending && ctx.Err() == nil {
			c.setState(func(s *ChatState) { s.Reasoning, s.Levels = session.Reasoning() })
		}
		c.mu.Unlock()
		if err != nil {
			return fmt.Errorf("set reasoning level %q: %w", reasoning, err)
		}
	}
	// A stop while the turn was being prepared ends it before the agent
	// is sent anything; a new session keeps its first prompt for the next
	// turn (see unprompted).
	if ctx.Err() != nil {
		return ErrInterrupted
	}
	images, err := c.m.readImages(c.pr, r.images)
	if err != nil {
		return err
	}
	c.mu.Lock()
	text := c.promptText(r.queued, c.unprompted)
	// A slash command carries no preamble, so the session is still
	// unprompted: the next message has it.
	first := c.unprompted && !isCommand(r.text)
	if !isCommand(r.text) {
		c.handover, c.unprompted = false, false
	}
	c.mu.Unlock()
	err = session.Prompt(ctx, text, images)
	// The session is kept for resuming once its first prompt reached it:
	// it answered, or it was stopped while answering.
	if first && (err == nil || errors.Is(err, ErrInterrupted)) {
		c.mu.Lock()
		c.setState(func(s *ChatState) { s.Session = session.ID() })
		c.mu.Unlock()
	}
	return err
}

// refreshWorkdir moves a running session's worktree to the PR's head, so
// the agent reads the code its tools' diff is of; when the checkout lacks
// the new head, the PR's checkout status says so.
func (c *chat) refreshWorkdir(ctx context.Context) {
	if _, err := c.m.Workdir(ctx, c.pr); err != nil {
		log.Printf("worktree %s/%s#%d: %v", c.pr.Owner, c.pr.Repo, c.pr.Number, err)
	}
}

// ensure serialises session starts and model changes. A prompt waits for
// a warm-up already in progress, and a warm-up never interrupts a turn.
func (c *chat) ensure(ctx context.Context, warm bool) (Session, error) {
	c.starting.Lock()
	defer c.starting.Unlock()
	for {
		c.mu.Lock()
		session, model, want := c.session, c.model, c.state.Model
		busy := c.running != nil
		c.mu.Unlock()
		if warm && busy {
			return nil, nil
		}
		if session == nil {
			if _, err := c.start(ctx); err != nil && !errors.Is(err, errSwitched) {
				return nil, err
			}
			continue
		}
		if model == want || want == "" {
			return session, nil
		}
		err := session.SetModel(ctx, want)
		c.mu.Lock()
		if c.session == session {
			if err == nil {
				c.model = want
			}
			if c.state.Model == want && ctx.Err() == nil {
				c.setState(func(s *ChatState) {
					s.Model = c.model
					s.Reasoning, s.Levels = session.Reasoning()
				})
			}
		}
		c.mu.Unlock()
		if err != nil {
			return nil, fmt.Errorf("switch to the model %q: %w", want, err)
		}
	}
}

// errSwitched: the chat's harness was switched while start started the
// one before, which it closed.
var errSwitched = errors.New("agents: the harness was switched while it started")

// startTimeout bounds a harness's start, so one that hangs does not hold
// the chat's turns behind it.
const startTimeout = 2 * time.Minute

// Warm prepares the selected model so its options are available before
// the first message. It never reconfigures an agent during a turn.
func (m *Manager) Warm(pr paths.PR) error {
	c, err := m.get(pr)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.running == nil && (c.session == nil || c.model != c.state.Model) {
		go c.warm()
	}
	return nil
}

func (c *chat) warm() {
	ctx, cancel := context.WithTimeout(context.Background(), startTimeout)
	defer cancel()
	if _, err := c.ensure(ctx, true); err != nil {
		log.Printf("warm the agent of %s/%s#%d: %v", c.pr.Owner, c.pr.Repo, c.pr.Number, err)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.running == nil {
		c.armIdle()
	}
}

// start starts a session of the chat's harness, resuming the last one when
// it can. A session that has not seen the earlier turns is unprompted until
// its first prompt, which carries the preamble (and the handover).
func (c *chat) start(ctx context.Context) (Session, error) {
	cfg, err := c.m.Config()
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	state, switches := c.state, c.switches
	c.mu.Unlock()
	hc, ok := cfg.Harnesses[state.Harness]
	if !ok {
		return nil, fmt.Errorf("the harness %q is not in the config any more (config: %v)", state.Harness, cfg.Names())
	}
	hc = hc.Resolve()
	dir, err := c.m.Workdir(ctx, c.pr)
	if err != nil {
		return nil, fmt.Errorf("prepare the agent's working directory: %w", err)
	}
	token := newToken()
	h := c.m.NewHarness(state.Harness, hc)
	opts := StartOptions{Cwd: dir, MCPServers: []MCPServer{c.m.MCP(c.pr, token)}, Model: state.Model, Resume: state.Session}
	opts.OptionsChanged = func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		// Manager.Close drops the session without the token.
		if c.token != token || c.session == nil {
			return
		}
		c.setState(func(s *ChatState) {
			s.Commands = c.session.Commands()
			if c.model != s.Model {
				return
			}
			current, levels := c.session.Reasoning()
			s.Levels = levels
			if !c.levelPending || !hasLevel(levels, s.Reasoning) {
				s.Reasoning, c.levelPending = current, false
			}
		})
	}
	c.m.addToken(token, c.pr)
	startCtx, cancel := context.WithTimeout(ctx, startTimeout)
	defer cancel()
	session, err := h.Start(startCtx, opts, c.emit)
	if err != nil {
		c.m.dropToken(token)
		return nil, fmt.Errorf("start %s (%s): %w", state.Harness, strings.Join(hc.Command, " "), err)
	}
	// With no model chosen, the chat takes the one the harness's own config
	// chose, so the picker shows the model it runs.
	model := cmp.Or(state.Model, session.Model())
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.switches != switches {
		c.session, c.token = session, token
		c.closeSession()
		return nil, errSwitched
	}
	c.session, c.token, c.model = session, token, model
	// A new session's id is kept once it had its first prompt (see
	// prompt): resumed before that, it would not get the preamble.
	c.setState(func(s *ChatState) {
		s.Models = session.Models()
		s.Commands = session.Commands()
		if s.Model == state.Model {
			s.Model = model
			current, levels := session.Reasoning()
			s.Levels = levels
			if !hasLevel(levels, s.Reasoning) {
				s.Reasoning, c.levelPending = current, false
			} else if s.Reasoning != current {
				c.levelPending = true
			}
		}
		if session.Resumed() {
			s.Session = session.ID()
		}
	})
	c.unprompted = !session.Resumed()
	if c.unprompted && c.hasEarlierTurns() {
		c.handover = true
	}
	return session, nil
}

// hasEarlierTurns is whether a turn came before the running one.
func (c *chat) hasEarlierTurns() bool {
	for _, e := range c.events {
		if e.Type == EventTurnStarted && (c.running == nil || e.Turn != c.running.turn) {
			return true
		}
	}
	return false
}

// emit takes an item event from the session. The caller holds nothing.
func (c *chat) emit(e Event) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.running == nil {
		return
	}
	e.Turn = c.running.turn
	if e.Type != EventItemDelta {
		c.add(e)
		return
	}
	if c.delta.ItemID != e.ItemID {
		c.flushDelta()
		c.delta = e
	} else {
		c.delta.Text += e.Text
	}
	if c.deltaTimer == nil {
		wait := c.m.CoalesceDeltas
		if wait == 0 {
			wait = 100 * time.Millisecond
		}
		c.deltaTimer = time.AfterFunc(wait, func() {
			c.mu.Lock()
			defer c.mu.Unlock()
			c.deltaTimer = nil
			c.flushDelta()
		})
	}
}

// flushDelta sends the gathered delta. The caller holds c.mu.
func (c *chat) flushDelta() {
	if c.deltaTimer != nil {
		c.deltaTimer.Stop()
		c.deltaTimer = nil
	}
	if c.delta.ItemID == "" {
		return
	}
	e := c.delta
	c.delta = Event{}
	c.add(e)
}

// armIdle stops the session after IdleAfter without a turn.
func (c *chat) armIdle() {
	if c.session == nil {
		return
	}
	if c.idle != nil {
		c.idle.Stop()
	}
	wait := c.m.IdleAfter
	if wait == 0 {
		wait = 30 * time.Minute
	}
	session := c.session
	c.idle = time.AfterFunc(wait, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.session == session && c.running == nil {
			c.closeSession()
		}
	})
}

// closeSession stops the session; the next turn starts another. The caller
// holds c.mu.
func (c *chat) closeSession() {
	if c.session == nil {
		return
	}
	session := c.session
	c.session = nil
	c.m.dropToken(c.token)
	c.token = ""
	// Close waits for the process; emit takes c.mu, so not under it.
	go func() {
		if err := session.Close(); err != nil {
			log.Printf("close agent session of %s/%s#%d: %v", c.pr.Owner, c.pr.Repo, c.pr.Number, err)
		}
	}()
}

// Release stops pr's agent so its worktree can be removed, and reports
// whether it did: not while a turn runs or waits. The next message starts
// another.
func (m *Manager) Release(pr paths.PR) bool {
	m.mu.Lock()
	c, ok := m.chats[pr]
	m.mu.Unlock()
	if !ok {
		return true
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.running != nil || len(c.queue) > 0 {
		return false
	}
	c.closeSession()
	return true
}

// Close stops every session.
func (m *Manager) Close() {
	m.mu.Lock()
	chats := make([]*chat, 0, len(m.chats))
	for _, c := range m.chats {
		chats = append(chats, c)
	}
	m.mu.Unlock()
	for _, c := range chats {
		c.mu.Lock()
		session := c.session
		c.session = nil
		c.mu.Unlock()
		if session != nil {
			session.Close()
		}
	}
}

// --- what the agent's MCP tools reach -------------------------------------

func newToken() string {
	b := make([]byte, 32)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func (m *Manager) addToken(token string, pr paths.PR) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.tokens[hashToken(token)] = pr
}

func (m *Manager) dropToken(token string) {
	if token == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.tokens, hashToken(token))
}

// SetScreen keeps what pr's page says it shows, for the agent's screen
// tool; it is not logged.
func (m *Manager) SetScreen(pr paths.PR, s Screen) error {
	c, err := m.get(pr)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.screen, c.screenAt = s, m.now()
	return nil
}

// Screen is what pr's page last said it shows and when, a zero time when it
// has said nothing since the daemon started.
func (m *Manager) Screen(pr paths.PR) (Screen, time.Time, error) {
	c, err := m.get(pr)
	if err != nil {
		return Screen{}, time.Time{}, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.screen, c.screenAt, nil
}

// PROf is the PR whose session holds token. Only hashes are kept.
func (m *Manager) PROf(token string) (paths.PR, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	pr, ok := m.tokens[hashToken(token)]
	return pr, ok
}

// Show adds an item to the running turn: blocks or citations the agent's
// tools checked.
func (m *Manager) Show(pr paths.PR, item Item) error {
	c, err := m.get(pr)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.running == nil {
		return ErrNoTurn
	}
	item.ID = newID("i")
	c.add(Event{Type: EventItemCompleted, Turn: c.running.turn, Item: &item})
	return nil
}

func newID(prefix string) string {
	b := make([]byte, 6)
	rand.Read(b)
	return prefix + hex.EncodeToString(b)
}
