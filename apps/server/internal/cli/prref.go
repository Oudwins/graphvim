package cli

import (
	"fmt"
	"regexp"
	"strconv"

	"github.com/Oudwins/graphvim/apps/server/internal/api"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

var (
	prURL   = regexp.MustCompile(`^https?://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/pull/(\d+)(?:[/?#].*)?$`)
	prShort = regexp.MustCompile(`^([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)#(\d+)$`)
)

// parsePR reads a PR URL or owner/repo#n, as the PR's one key whatever the
// letter case (see paths.NewPR). A bare number comes back with empty owner
// and repo, for the caller to resolve.
func parsePR(s string) (paths.PR, error) {
	for _, re := range []*regexp.Regexp{prURL, prShort} {
		if m := re.FindStringSubmatch(s); m != nil {
			n, _ := strconv.Atoi(m[3])
			if n > 0 && !dots(m[1]) && !dots(m[2]) {
				return paths.NewPR(m[1], m[2], n), nil
			}
		}
	}
	if n, err := strconv.Atoi(s); err == nil && n > 0 {
		return paths.PR{Number: n}, nil
	}
	return paths.PR{}, usageError(fmt.Sprintf("%q is not a PR URL, owner/repo#number or number", s))
}

func dots(s string) bool { return s == "." || s == ".." }

// resolvePR parses s and, for a bare number, finds the one PR with that
// number that has a base.
func (a *app) resolvePR(s string) (paths.PR, error) {
	pr, err := parsePR(s)
	if err != nil || pr.Owner != "" {
		return pr, err
	}
	list, err := a.listPRs()
	if err != nil {
		return pr, err
	}
	return matchNumber(list, pr.Number)
}

func (a *app) listPRs() ([]api.PRSummary, error) {
	c, err := a.ensure()
	if err != nil {
		return nil, err
	}
	var list []api.PRSummary
	err = c.do("GET", "/api/prs", nil, &list)
	return list, err
}

// storedKey is the key of the stored PR that is pr, given as GitHub names
// it now (as gh does for a checkout): pr's own key when it has a base,
// else the key of a PR stored under another name (the repository's name
// before a rename or transfer) that GitHub now spells as pr, else pr.
func storedKey(list []api.PRSummary, pr paths.PR) paths.PR {
	for _, p := range list {
		if p.Key == pr {
			return pr
		}
	}
	for _, p := range list {
		if paths.NewPR(p.Owner, p.Repo, p.Number) == pr {
			return p.Key
		}
	}
	return pr
}

func matchNumber(list []api.PRSummary, number int) (paths.PR, error) {
	var found []paths.PR
	for _, p := range list {
		if p.Key.Number == number {
			found = append(found, p.Key)
		}
	}
	switch len(found) {
	case 1:
		return found[0], nil
	case 0:
		return paths.PR{}, fmt.Errorf("no PR #%d has a base yet; run graphvim prepare first, or give owner/repo#%d", number, number)
	default:
		return paths.PR{}, fmt.Errorf("several PRs with a base are #%d (%s/%s, %s/%s, ...); use owner/repo#%d", number, found[0].Owner, found[0].Repo, found[1].Owner, found[1].Repo, number)
	}
}
