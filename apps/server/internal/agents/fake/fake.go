// Package fake is a scripted agents.Harness for tests: each prompt plays
// the events its script gives, and the harness records what it was started
// with and sent.
package fake

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
)

// Reply is what a session does with one prompt: emit Events in order, then
// end the turn with Err. With Hold set it waits for Cancel (or the
// context) after the events, and ends interrupted; with Deaf too it waits
// for Close alone, as an agent that does not answer a cancel. Before, when
// set, runs first, with the session, as a tool call would run during the
// turn.
type Reply struct {
	Events []agents.Event
	Err    error
	Hold   bool
	Deaf   bool
	Before func()
}

// Harness plays Script for every prompt. Resumable says whether a session
// started with a Resume id continues it.
type Harness struct {
	Script    func(prompt string) Reply
	Resumable bool
	Models    []agents.Model
	// Model is the model a session starts on, as the agent's own config
	// would choose it.
	Model     string
	Levels    []agents.Model
	Reasoning string
	Commands  []agents.Command
	// StartErr fails every Start.
	StartErr error
	// Hold, when set, holds every Start until it is closed.
	Hold chan struct{}

	mu      sync.Mutex
	starts  []agents.StartOptions
	prompts []string
	images  [][]agents.ImageData
	models  []string
	closed  int
}

// Start starts a session.
func (h *Harness) Start(ctx context.Context, o agents.StartOptions, emit func(agents.Event)) (agents.Session, error) {
	h.mu.Lock()
	if h.StartErr != nil {
		h.mu.Unlock()
		return nil, h.StartErr
	}
	h.starts = append(h.starts, o)
	id := o.Resume
	resumed := id != "" && h.Resumable
	if !resumed {
		id = fmt.Sprintf("fake-%d", len(h.starts))
	}
	h.mu.Unlock()
	if h.Hold != nil {
		select {
		case <-h.Hold:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return &session{h: h, id: id, resumed: resumed, emit: emit, cancel: make(chan struct{}, 1), done: make(chan struct{})}, nil
}

// Starts is every StartOptions a session was started with.
func (h *Harness) Starts() []agents.StartOptions {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]agents.StartOptions{}, h.starts...)
}

// Prompts is every prompt sent, in order.
func (h *Harness) Prompts() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]string{}, h.prompts...)
}

// Images is the images sent with every prompt, in order.
func (h *Harness) Images() [][]agents.ImageData {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([][]agents.ImageData{}, h.images...)
}

// SetModels is every model switch asked of a running session.
func (h *Harness) SetModels() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]string{}, h.models...)
}

// Closed counts the sessions closed.
func (h *Harness) Closed() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.closed
}

type session struct {
	h       *Harness
	id      string
	resumed bool
	emit    func(agents.Event)
	cancel  chan struct{}
	done    chan struct{}

	mu     sync.Mutex
	closed bool
}

func (s *session) ID() string             { return s.id }
func (s *session) Resumed() bool          { return s.resumed }
func (s *session) Models() []agents.Model { return s.h.Models }
func (s *session) Model() string          { return s.h.Model }

func (s *session) Reasoning() (string, []agents.Model) {
	return s.h.Reasoning, s.h.Levels
}

func (s *session) Commands() []agents.Command { return s.h.Commands }

func (s *session) SetReasoning(_ context.Context, level string) error {
	s.h.Reasoning = level
	return nil
}

func (s *session) Prompt(ctx context.Context, text string, images []agents.ImageData) error {
	s.h.mu.Lock()
	s.h.prompts = append(s.h.prompts, text)
	s.h.images = append(s.h.images, images)
	script := s.h.Script
	s.h.mu.Unlock()
	reply := Reply{}
	if script != nil {
		reply = script(text)
	}
	if reply.Before != nil {
		reply.Before()
	}
	for _, e := range reply.Events {
		s.emit(e)
	}
	if !reply.Hold {
		return reply.Err
	}
	if reply.Deaf {
		<-s.done
		return errors.New("fake: the agent was stopped")
	}
	select {
	case <-s.cancel:
	case <-ctx.Done():
	}
	return agents.ErrInterrupted
}

func (s *session) SetModel(_ context.Context, model string) error {
	s.h.mu.Lock()
	defer s.h.mu.Unlock()
	s.h.models = append(s.h.models, model)
	return nil
}

func (s *session) Cancel() {
	select {
	case s.cancel <- struct{}{}:
	default:
	}
}

func (s *session) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.closed {
		s.closed = true
		s.h.mu.Lock()
		s.h.closed++
		s.h.mu.Unlock()
		close(s.done)
	}
	return nil
}

// Text is the events of a text answer: its start, its text in two deltas,
// and its completion.
func Text(id, text string) []agents.Event {
	half := len(text) / 2
	return []agents.Event{
		{Type: agents.EventItemStarted, Item: &agents.Item{ID: id, Kind: agents.KindText}},
		{Type: agents.EventItemDelta, ItemID: id, Text: text[:half]},
		{Type: agents.EventItemDelta, ItemID: id, Text: text[half:]},
		{Type: agents.EventItemCompleted, Item: &agents.Item{ID: id, Kind: agents.KindText, Text: text}},
	}
}
