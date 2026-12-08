package prs

import (
	"context"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
)

// source implements doc.Source by reading files from the checkout at the
// head or merge base of the pr the store passes. Commits never change, so
// lines are cached by oid and path.
type source struct {
	mu    sync.Mutex
	cache map[string][]string
}

func (s *source) Source(pr doc.Pr, side catalog.Side, path string) ([]string, error) {
	var oid string
	switch side {
	case catalog.SideHead, "":
		oid = pr.HeadOid
	case catalog.SideBase:
		oid = pr.MergeBaseOid
	default:
		return nil, fmt.Errorf("unknown side %q", side)
	}
	switch {
	case pr.RepoDir == "":
		return nil, fmt.Errorf("no checkout yet: the daemon makes one in the background, as the page's status line shows, and graphvim prepare --repo <checkout> gives one now")
	case pr.MergeBaseOid == "":
		return nil, fmt.Errorf("the checkout %s does not have head %s yet (a refresh tries it again when the head moves or five minutes after the last try; graphvim prepare --repo %s retries now)", pr.RepoDir, pr.HeadOid, pr.RepoDir)
	}
	key := oid + ":" + path
	s.mu.Lock()
	lines, ok := s.cache[key]
	s.mu.Unlock()
	if ok {
		return lines, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_, lines, err := git.Repo{Dir: pr.RepoDir}.Show(ctx, oid, path)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.cache[key] = lines
	s.mu.Unlock()
	return lines, nil
}

// githubRemote reads owner and repository from a remote URL whose host is
// github.com in any letter case (scp-like [user@]github.com:owner/repo, or
// scheme://[user@]github.com/owner/repo), anyRemote from any URL.
var (
	githubRemote = regexp.MustCompile(`^(?:[A-Za-z][A-Za-z0-9+.-]*://)?(?:[^@/]+@)?(?i:github\.com)[:/]([^/]+)/([^/]+?)(?:\.git)?/?$`)
	anyRemote    = regexp.MustCompile(`[:/]([^/:]+)/([^/]+?)(?:\.git)?/?$`)
)

// matchesRepo reports whether re reads owner/repo from a git remote URL.
func matchesRepo(re *regexp.Regexp, url, owner, repo string) bool {
	m := re.FindStringSubmatch(url)
	return m != nil && strings.EqualFold(m[1], owner) && strings.EqualFold(m[2], repo)
}
