package cli

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/api"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// client talks to the daemon at addr.
type client struct {
	addr string
	http *http.Client
}

func (c *client) url(path string) string { return "http://" + c.addr + path }

// issuesError is a 422 from a doc write.
type issuesError catalog.Issues

func (e issuesError) Error() string { return catalog.Issues(e).Error() }

// do sends a request and decodes a JSON response into out (when non-nil).
// Writes carry the Origin and Content-Type httpd.Guard requires.
func (c *client) do(method, path string, body []byte, out any) error {
	return c.doWith(method, path, body, out, nil)
}

// doWith is do with extra request headers.
func (c *client) doWith(method, path string, body []byte, out any, headers map[string]string) error {
	req, err := http.NewRequest(method, c.url(path), bytes.NewReader(body))
	if err != nil {
		return err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	if method != http.MethodGet {
		req.Header.Set("Origin", "http://"+c.addr)
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		return err
	}
	if res.StatusCode == http.StatusUnprocessableEntity {
		var v api.ValidationError
		if err := json.Unmarshal(data, &v); err != nil {
			return fmt.Errorf("%s %s: %s", method, path, bytes.TrimSpace(data))
		}
		return issuesError(v.Issues)
	}
	if res.StatusCode >= 300 {
		return fmt.Errorf("%s: %s", res.Status, bytes.TrimSpace(data))
	}
	if out == nil || len(data) == 0 {
		return nil
	}
	return json.Unmarshal(data, out)
}

// health returns the daemon's health, or an error when nothing graphvim
// answers on addr. notRunning is true when the connection was refused.
func (c *client) health() (h api.Health, notRunning bool, err error) {
	req, err := http.NewRequest(http.MethodGet, c.url("/api/health"), nil)
	if err != nil {
		return h, false, err
	}
	hc := *c.http
	hc.Timeout = 2 * time.Second
	res, err := hc.Do(req)
	if err != nil {
		return h, errors.Is(err, syscall.ECONNREFUSED), err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || json.NewDecoder(res.Body).Decode(&h) != nil || h.Name != api.HealthName {
		return h, false, fmt.Errorf("%s answers but is not a graphvim daemon; pick another address with --addr or GRAPHVIM_ADDR", c.addr)
	}
	return h, false, nil
}

// ensure makes sure a graphvim daemon answers on addr, starting one in the
// background when nothing listens there.
func (a *app) ensure() (*client, error) {
	if a.client != nil {
		return a.client, nil
	}
	c := &client{addr: a.addr, http: &http.Client{Timeout: 5 * time.Minute}}
	h, notRunning, err := c.health()
	if err != nil && !notRunning {
		return nil, err
	}
	if notRunning {
		if err := a.startDaemon(a.addr); err != nil {
			return nil, fmt.Errorf("start daemon: %w", err)
		}
		deadline := time.Now().Add(10 * time.Second)
		for {
			h, notRunning, err = c.health()
			if err == nil {
				break
			}
			if !notRunning || time.Now().After(deadline) {
				return nil, fmt.Errorf("daemon did not come up on %s (see %s): %w", a.addr, paths.DaemonLog(paths.Root()), err)
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	if h.Version != Version {
		fmt.Fprintf(a.stderr, "graphvim: daemon on %s runs version %s, this CLI is %s; stop it to pick up the new binary\n", a.addr, h.Version, Version)
	}
	a.client = c
	return c, nil
}

// startDaemon runs `<this binary> serve --addr addr` detached from the
// terminal, logging to the cache root.
func startDaemon(addr string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	logPath := paths.DaemonLog(paths.Root())
	if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err != nil {
		return err
	}
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer logFile.Close()
	cmd := exec.Command(exe, "serve", "--addr", addr)
	cmd.Stdout, cmd.Stderr = logFile, logFile
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

// prPath is the API path prefix for pr.
func prPath(pr paths.PR) string {
	return fmt.Sprintf("/api/pr/%s/%s/%d", pr.Owner, pr.Repo, pr.Number)
}

// pageURL is the page for pr on addr.
func pageURL(addr string, pr paths.PR) string {
	return fmt.Sprintf("http://%s/pr/%s/%s/%d", addr, pr.Owner, pr.Repo, pr.Number)
}
