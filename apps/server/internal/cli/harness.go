package cli

import (
	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/agents/acp"
)

// newHarness runs a harness the config names as an ACP agent; tests swap
// it for a fake.
var newHarness = func(_ string, h agents.HarnessConfig) agents.Harness {
	return &acp.Harness{Command: h.Command, Dir: h.Dir}
}
