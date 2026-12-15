// Package manifest reads T3 Code's model manifest: the models each agent
// offers, kept up to date as new ones come out, which an agent's own model
// list can lag behind.
package manifest

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/atomicfile"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// URL is where T3 Code publishes the manifest; tests point it elsewhere.
var URL = "https://raw.githubusercontent.com/thetmx/t3code/main/apps/server/src/provider/model-manifest.json"

// ttl is how long a fetched manifest is used before it is fetched again.
const ttl = time.Hour

// fetchTimeout bounds a fetch, so a session start never waits long on it.
const fetchTimeout = 5 * time.Second

type manifest struct {
	Providers map[string]struct {
		Models []struct {
			Slug string `json:"slug"`
		} `json:"models"`
	} `json:"providers"`
}

// Models is the model ids the manifest lists for provider (T3 Code's driver
// kind, such as "claudeAgent"), newest first. The manifest is cached in the
// cache root for an hour; when it cannot be fetched, or lists no models for
// provider, the stale cache serves, and with neither there are no models.
func Models(ctx context.Context, provider string) []string {
	path := filepath.Join(paths.Root(), "model-manifest.json")
	data, err := os.ReadFile(path)
	ids := slugs(data, provider)
	if info, statErr := os.Stat(path); err != nil || statErr != nil || time.Since(info.ModTime()) > ttl {
		if fetched, err := fetch(ctx); err == nil {
			if fresh := slugs(fetched, provider); fresh != nil {
				ids = fresh
				atomicfile.Write(path, fetched)
			}
		}
	}
	return ids
}

// slugs is the model ids data, a manifest, lists for provider.
func slugs(data []byte, provider string) []string {
	var m manifest
	if json.Unmarshal(data, &m) != nil {
		return nil
	}
	var ids []string
	for _, model := range m.Providers[provider].Models {
		ids = append(ids, model.Slug)
	}
	return ids
}

func fetch(ctx context.Context) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, fetchTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, URL, nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("fetch %s: %s", URL, res.Status)
	}
	var raw json.RawMessage
	if err := json.NewDecoder(res.Body).Decode(&raw); err != nil {
		return nil, err
	}
	return raw, nil
}
