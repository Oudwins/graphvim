package prs

import (
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// TestStore returns pr's store, held open until t ends, so the test reads
// and writes the store every operation uses.
func (s *Stores) TestStore(t *testing.T, pr paths.PR) (*doc.Store, error) {
	e, release, err := s.acquire(pr)
	if err != nil {
		return nil, err
	}
	t.Cleanup(release)
	return e.store, nil
}

// Open reports how many PRs have an entry in memory.
func (s *Stores) Open() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.open)
}
