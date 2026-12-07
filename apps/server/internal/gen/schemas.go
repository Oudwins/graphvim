package gen

import "github.com/Oudwins/graphvim/apps/server/internal/api"

// Schemas returns the JSON Schema of each file an agent writes, by its file
// name under schemas/ at the repo root, where its "$schema" URL points.
func Schemas() (map[string]string, error) {
	out := map[string]string{}
	for _, f := range api.FileSchemas {
		b, err := api.MarshalFileSchema(f)
		if err != nil {
			return nil, err
		}
		out[f.File] = string(b)
	}
	return out, nil
}
