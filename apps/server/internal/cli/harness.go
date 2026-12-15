package cli

import (
	"context"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/agents/acp"
	"github.com/Oudwins/graphvim/apps/server/internal/agents/manifest"
)

// newHarness runs a harness the config names as an ACP agent; tests swap
// it for a fake. Claude Code lists only the models of its own picker, so
// the claude harness also offers the models of T3 Code's manifest, as
// picker rows of its session settings.
var newHarness = func(name string, h agents.HarnessConfig) agents.Harness {
	harness := &acp.Harness{Command: h.Command, Dir: h.Dir}
	if name != "claude" {
		return harness
	}
	var options []map[string]string
	for _, model := range manifest.Models(context.Background(), "claudeAgent") {
		options = append(options, map[string]string{"model": model})
	}
	if options != nil {
		harness.Meta = map[string]any{"claudeCode": map[string]any{"options": map[string]any{
			"settings": map[string]any{"modelPicker": map[string]any{"options": options}},
		}}}
	}
	return harness
}
