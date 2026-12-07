package doc

import (
	"encoding/json"

	"github.com/Oudwins/graphvim/apps/server/internal/atomicfile"
)

// writeJSON writes v as pretty JSON to path, replacing any existing file
// atomically.
func writeJSON(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return atomicfile.Write(path, append(data, '\n'))
}
