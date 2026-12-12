// Package prstest builds throwaway git repos and fake GitHub readers for
// tests that need a prepared PR without network or gh.
package prstest

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
)

// Repo is a temp git repo whose history is a list of commits.
type Repo struct {
	t   *testing.T
	Dir string
}

// NewRepo runs git init in a temp dir.
func NewRepo(t *testing.T) *Repo {
	t.Helper()
	r := &Repo{t: t, Dir: t.TempDir()}
	r.Git("init", "-q")
	return r
}

// OpenRepo is a Repo for the existing directory dir.
func OpenRepo(t *testing.T, dir string) *Repo {
	return &Repo{t: t, Dir: dir}
}

// Git runs git in the repo and returns its trimmed output.
func (r *Repo) Git(args ...string) string {
	r.t.Helper()
	cmd := exec.Command("git", append([]string{"-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"}, args...)...)
	cmd.Dir = r.Dir
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null")
	out, err := cmd.CombinedOutput()
	if err != nil {
		r.t.Fatalf("git %s: %v: %s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

// Commit writes files (path to content) and commits them, returning the oid.
func (r *Repo) Commit(files map[string]string) string {
	r.t.Helper()
	for path, content := range files {
		full := filepath.Join(r.Dir, path)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			r.t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			r.t.Fatal(err)
		}
	}
	r.Git("add", "-A")
	r.Git("commit", "-q", "-m", "c")
	return r.Git("rev-parse", "HEAD")
}

// Lines joins lines with a trailing newline.
func Lines(lines ...string) string { return strings.Join(lines, "\n") + "\n" }

// GitHub is a fake prs.GitHub for PR: Meta and Diff are returned as is;
// DiffErr, when set, is returned instead of Diff. State is the PR's state,
// OPEN when empty. Clone clones the fixture's repo, or fails with CloneErr.
// Any other PR does not exist, as GitHub says through gh
// (github.ErrNotFound).
type GitHub struct {
	Meta     github.Metadata
	Diff     string
	DiffErr  error
	State    string
	CloneErr error
	// Also are PRs answered as PR is, with the same Meta and Diff.
	Also []paths.PR
	// BeforeClone, when set, runs as each clone starts, with its folder.
	BeforeClone func(dir string)
	repo        string
}

func (g *GitHub) Reader() prs.GitHub {
	return prs.GitHub{
		Metadata: func(_ context.Context, pr paths.PR) (github.Metadata, error) {
			if pr != PR && !slices.Contains(g.Also, pr) {
				return github.Metadata{}, fmt.Errorf("%w: GraphQL: Could not resolve to a PullRequest", github.ErrNotFound)
			}
			return g.Meta, nil
		},
		Diff: func(_ context.Context, pr paths.PR) (string, error) {
			if pr != PR && !slices.Contains(g.Also, pr) {
				return "", fmt.Errorf("%w: gh: Not Found (HTTP 404)", github.ErrNotFound)
			}
			return g.Diff, g.DiffErr
		},
		State: func(_ context.Context, pr paths.PR) (string, error) {
			if pr != PR && !slices.Contains(g.Also, pr) {
				return "", fmt.Errorf("%w: GraphQL: Could not resolve to a PullRequest", github.ErrNotFound)
			}
			if g.State == "" {
				return "OPEN", nil
			}
			return g.State, nil
		},
		Clone: func(_ context.Context, owner, repo, dir string) error {
			if g.BeforeClone != nil {
				g.BeforeClone(dir)
			}
			if g.CloneErr != nil {
				return g.CloneErr
			}
			out, err := exec.Command("git", "clone", "--no-checkout", "--quiet", g.repo, dir).CombinedOutput()
			if err != nil {
				return fmt.Errorf("git clone: %v: %s", err, out)
			}
			return nil
		},
	}
}

// PR is the PR every fixture uses, and Info what GitHub says of it besides
// its commits.
var (
	PR   = paths.PR{Owner: "acme", Repo: "widgets", Number: 7}
	Info = github.Info{Owner: "acme", Repo: "widgets", URL: "https://github.com/acme/widgets/pull/7", Title: "Spell three", Author: "dev", HeadRefName: "spell", Status: github.Status{State: "OPEN", Reviewers: []github.Reviewer{}, CI: github.CINone, Merge: github.MergeReady}}
)

// Fixture is a repo with a base commit and a head commit that changes
// line 3 of a.go, plus a fake GitHub pointing at them whose diff is the
// repo's diff between the two.
type Fixture struct {
	Repo   *Repo
	Base   string
	Head   string
	GitHub *GitHub
}

func NewFixture(t *testing.T) *Fixture {
	t.Helper()
	r := NewRepo(t)
	base := r.Commit(map[string]string{"a.go": Lines("1", "2", "3", "4", "5", "6", "7", "8", "9", "10")})
	head := r.Commit(map[string]string{"a.go": Lines("1", "2", "three", "4", "5", "6", "7", "8", "9", "10")})
	return &Fixture{Repo: r, Base: base, Head: head, GitHub: &GitHub{
		Meta: github.Metadata{
			Info:        Info,
			BaseRefName: "main", BaseRefOid: base, HeadRefOid: head,
			Additions: 1, Deletions: 1,
		},
		Diff: r.Git("diff", base, head) + "\n",
		repo: r.Dir,
	}}
}

// SetHead points the fake GitHub at head, with the diff from the fixture's
// base commit to it.
func (f *Fixture) SetHead(head string) {
	f.GitHub.Meta.HeadRefOid = head
	f.GitHub.Diff = f.Repo.Git("diff", f.Base, head) + "\n"
}
