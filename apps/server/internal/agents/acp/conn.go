package acp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
)

// message is one JSON-RPC 2.0 message in either direction: a request (ID
// and Method), a notification (Method alone) or a response (ID with Result
// or Error).
type message struct {
	JSONRPC string           `json:"jsonrpc"`
	ID      *json.RawMessage `json:"id,omitempty"`
	Method  string           `json:"method,omitempty"`
	Params  json.RawMessage  `json:"params,omitempty"`
	Result  json.RawMessage  `json:"result,omitempty"`
	Error   *rpcError        `json:"error,omitempty"`
}

// rpcError is a JSON-RPC error object.
type rpcError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

// codeMethodNotFound is JSON-RPC's code for a method the peer does not have.
const codeMethodNotFound = -32601

// callError is an error the agent answered a request with.
type callError struct {
	method string
	rpcError
}

func (e *callError) Error() string {
	msg := e.Message
	if len(e.Data) > 0 && string(e.Data) != "null" {
		msg += ": " + string(e.Data)
	}
	return fmt.Sprintf("acp: %s: %s (code %d)", e.method, msg, e.Code)
}

// conn is the agent process and the JSON-RPC stream over its stdin and
// stdout, one message per line. Requests the agent sends go to onRequest,
// notifications to onNotify, both called from the one goroutine that reads
// stdout, in the order they arrive: a notification sent before a response
// is handled before the response is delivered.
type conn struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stderr *tail

	onRequest func(method string, params json.RawMessage) (any, *rpcError)
	onNotify  func(method string, params json.RawMessage)

	writeMu sync.Mutex

	mu      sync.Mutex
	nextID  int
	pending map[int]chan message

	// done is closed once the process exited and its stdout was read to
	// the end; exitErr says how it ended.
	done    chan struct{}
	exitErr error
}

// start runs command in dir with env added to the daemon's environment. The
// process gets a process group of its own, so the MCP servers it starts go
// with it when it is killed.
func start(command, env []string, dir string) (*conn, error) {
	if len(command) == 0 {
		return nil, errors.New("acp: no command")
	}
	cmd := exec.Command(command[0], command[1:]...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), env...)
	if dir != "" {
		// PWD is the directory it runs in, not the daemon's.
		cmd.Env = append(cmd.Env, "PWD="+dir)
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	c := &conn{
		cmd:     cmd,
		stdin:   stdin,
		stderr:  &tail{max: 4096},
		pending: map[int]chan message{},
		done:    make(chan struct{}),
	}
	cmd.Stderr = c.stderr
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("acp: start %s: %w", command[0], err)
	}
	go c.read(stdout)
	return c, nil
}

// read handles every line the agent writes until its stdout closes, then
// waits for the process and fails the requests still waiting for an answer.
func (c *conn) read(stdout io.Reader) {
	r := bufio.NewReaderSize(stdout, 1<<16)
	for {
		line, err := r.ReadBytes('\n')
		if len(strings.TrimSpace(string(line))) > 0 {
			c.handle(line)
		}
		if err != nil {
			break
		}
	}
	err := c.cmd.Wait()
	c.mu.Lock()
	c.exitErr = err
	pending := c.pending
	c.pending = map[int]chan message{}
	c.mu.Unlock()
	close(c.done)
	for _, ch := range pending {
		close(ch)
	}
}

func (c *conn) handle(line []byte) {
	var m message
	if err := json.Unmarshal(line, &m); err != nil {
		return
	}
	switch {
	case m.Method != "" && m.ID != nil:
		// Answered off the reading goroutine: a write to the agent's stdin
		// must not wait on the agent reading it while it waits on us.
		go func() {
			result, rerr := c.onRequest(m.Method, m.Params)
			reply := message{JSONRPC: "2.0", ID: m.ID, Error: rerr}
			if rerr == nil {
				raw, err := json.Marshal(result)
				if err != nil {
					reply.Error = &rpcError{Code: -32603, Message: err.Error()}
				} else {
					reply.Result = raw
				}
			}
			c.write(reply)
		}()
	case m.Method != "":
		c.onNotify(m.Method, m.Params)
	case m.ID != nil:
		var id int
		if json.Unmarshal(*m.ID, &id) != nil {
			return
		}
		c.mu.Lock()
		ch := c.pending[id]
		delete(c.pending, id)
		c.mu.Unlock()
		if ch != nil {
			ch <- m
		}
	}
}

func (c *conn) write(m message) error {
	m.JSONRPC = "2.0"
	data, err := json.Marshal(m)
	if err != nil {
		return err
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, err = c.stdin.Write(append(data, '\n'))
	return err
}

// notify sends a notification.
func (c *conn) notify(method string, params any) error {
	raw, err := json.Marshal(params)
	if err != nil {
		return err
	}
	return c.write(message{Method: method, Params: raw})
}

// call sends a request and decodes its result into out (when non-nil). It
// gives up when ctx ends; a process that exits fails it with the end of
// what the process wrote to stderr. written, when given, runs once the
// request is written, so what it sends comes after it.
func (c *conn) call(ctx context.Context, method string, params, out any, written ...func()) error {
	raw, err := json.Marshal(params)
	if err != nil {
		return err
	}
	ch := make(chan message, 1)
	c.mu.Lock()
	select {
	case <-c.done:
		c.mu.Unlock()
		return c.exited(method)
	default:
	}
	c.nextID++
	id := c.nextID
	c.pending[id] = ch
	c.mu.Unlock()
	idRaw := json.RawMessage(fmt.Sprint(id))
	if err := c.write(message{ID: &idRaw, Method: method, Params: raw}); err != nil {
		c.forget(id)
		// A process that closed its input may not have exited.
		select {
		case <-c.done:
			return c.exited(method)
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	for _, f := range written {
		f()
	}
	select {
	case <-ctx.Done():
		c.forget(id)
		return ctx.Err()
	case m, ok := <-ch:
		if !ok {
			return c.exited(method)
		}
		if m.Error != nil {
			return &callError{method: method, rpcError: *m.Error}
		}
		if out == nil || len(m.Result) == 0 {
			return nil
		}
		return json.Unmarshal(m.Result, out)
	}
}

func (c *conn) forget(id int) {
	c.mu.Lock()
	delete(c.pending, id)
	c.mu.Unlock()
}

// exited is the error of a request the process will never answer.
func (c *conn) exited(method string) error {
	<-c.done
	c.mu.Lock()
	err := c.exitErr
	c.mu.Unlock()
	how := "exited"
	if err != nil {
		how = err.Error()
	}
	msg := fmt.Sprintf("acp: %s: the agent %s", method, how)
	if t := strings.TrimSpace(c.stderr.String()); t != "" {
		msg += ": " + t
	}
	return errors.New(msg)
}

// close ends the process: its stdin closes, and after 3 seconds it and its
// process group are killed. It returns once the process is gone.
func (c *conn) close() {
	// Not under writeMu: a write blocked on an agent that stopped reading
	// would hold it, and closing the pipe is what ends that write.
	c.stdin.Close()
	select {
	case <-c.done:
		return
	case <-time.After(3 * time.Second):
	}
	if p := c.cmd.Process; p != nil {
		syscall.Kill(-p.Pid, syscall.SIGKILL)
		p.Kill()
	}
	<-c.done
}

// tail keeps the last max bytes written to it.
type tail struct {
	max int
	mu  sync.Mutex
	buf []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	if over := len(t.buf) - t.max; over > 0 {
		t.buf = append([]byte(nil), t.buf[over:]...)
	}
	return len(p), nil
}

func (t *tail) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return string(t.buf)
}
