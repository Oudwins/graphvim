package agents

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"slices"
	"sort"

	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// Config is the `agents` setting of the user's config file: the harnesses
// the chat can run, by name, and the one a new chat starts with. Harness
// commands come only from this file, never from the page.
type Config struct {
	Default   string                   `json:"default"`
	Harnesses map[string]HarnessConfig `json:"harnesses"`
}

// HarnessConfig is how to run one harness: an ACP agent's command line,
// the command line to run instead when the command's program is not on
// PATH, and the model a chat starts with (one of the harness's model ids;
// when empty or not offered, the first the harness lists). Dir is where the
// agent's process starts, when not in the PR's checkout; Resolve sets it.
type HarnessConfig struct {
	Command  []string `json:"command"`
	Fallback []string `json:"fallback,omitempty"`
	Model    string   `json:"model,omitempty"`
	Dir      string   `json:"-"`
}

// Resolve is the harness as it starts: Command, or Fallback when there is
// one and Command's program is not on PATH. A fallback starts in the cache
// root, as npx run in the PR's checkout would use its .npmrc and
// node_modules; the agent's session still works in the checkout.
func (h HarnessConfig) Resolve() HarnessConfig {
	if len(h.Fallback) > 0 {
		if _, err := exec.LookPath(h.Command[0]); err != nil {
			h.Command, h.Dir = h.Fallback, paths.Root()
		}
	}
	return h
}

// DefaultConfig is the harnesses graphvim knows, as nixpkgs names their
// commands: Claude Code through its ACP adapter, Codex through its, and the
// Cursor CLI's own ACP mode. The adapters not on PATH are run from npm.
func DefaultConfig() Config {
	return Config{
		Default: "claude",
		Harnesses: map[string]HarnessConfig{
			"claude": {
				Command:  []string{"claude-agent-acp"},
				Fallback: []string{"npx", "-y", "@agentclientprotocol/claude-agent-acp"},
			},
			"codex": {
				Command:  []string{"codex-acp"},
				Fallback: []string{"npx", "-y", "@agentclientprotocol/codex-acp"},
			},
			"cursor": {Command: []string{"cursor-agent", "acp"}},
		},
	}
}

// LoadConfig reads the `agents` setting from the config file at path. A
// missing file, or one without the setting, gives DefaultConfig; harnesses
// the file names replace or add to the defaults, and default must name one
// of them.
func LoadConfig(path string) (Config, error) {
	cfg := DefaultConfig()
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return cfg, nil
	}
	if err != nil {
		return cfg, err
	}
	var file struct {
		Agents *struct {
			Default   string                   `json:"default"`
			Harnesses map[string]HarnessConfig `json:"harnesses"`
		} `json:"agents"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		return cfg, fmt.Errorf("%s: %w", path, err)
	}
	if file.Agents == nil {
		return cfg, nil
	}
	for name, h := range file.Agents.Harnesses {
		if len(h.Command) == 0 || h.Command[0] == "" {
			return cfg, fmt.Errorf("%s: agents.harnesses.%s.command must name a program", path, name)
		}
		cfg.Harnesses[name] = h
	}
	if file.Agents.Default != "" {
		if _, ok := cfg.Harnesses[file.Agents.Default]; !ok {
			return cfg, fmt.Errorf("%s: agents.default %q is not one of the harnesses (%v)", path, file.Agents.Default, cfg.Names())
		}
		cfg.Default = file.Agents.Default
	}
	return cfg, nil
}

// Names is the harnesses' names, the default first, then in order.
func (c Config) Names() []string {
	names := make([]string, 0, len(c.Harnesses))
	for name := range c.Harnesses {
		if name != c.Default {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	if _, ok := c.Harnesses[c.Default]; ok {
		names = slices.Insert(names, 0, c.Default)
	}
	return names
}
