package agents_test

import (
	"slices"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

func TestHarnessConfigResolve(t *testing.T) {
	fallback := []string{"npx", "-y", "some-acp"}
	for _, c := range []struct {
		name    string
		h       agents.HarnessConfig
		command []string
		dir     string
	}{
		{"on PATH", agents.HarnessConfig{Command: []string{"sh", "-c"}, Fallback: fallback}, []string{"sh", "-c"}, ""},
		{"not on PATH", agents.HarnessConfig{Command: []string{"graphvim-no-such-acp"}, Fallback: fallback}, fallback, paths.Root()},
		{"no fallback", agents.HarnessConfig{Command: []string{"graphvim-no-such-acp"}}, []string{"graphvim-no-such-acp"}, ""},
	} {
		got := c.h.Resolve()
		if !slices.Equal(got.Command, c.command) || got.Dir != c.dir {
			t.Errorf("%s: Resolve() = %v in %q, want %v in %q", c.name, got.Command, got.Dir, c.command, c.dir)
		}
	}
}
