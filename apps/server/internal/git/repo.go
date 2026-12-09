package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
)

// Repo is a local git checkout. All methods shell out to the git binary.
type Repo struct {
	Dir string
}

func (r Repo) run(ctx context.Context, args ...string) ([]byte, error) {
	return r.exec(ctx, nil, args...)
}

// read runs a git command whose output is parsed, with nothing of the
// user's setup that could change that output: no global or system config
// (repo-local config stays, it holds the repository format and partial-clone
// settings git needs to read objects), no system or user attributes file,
// no replace refs, and no GIT_* variable from the daemon's environment
// (GIT_DIR, GIT_DIFF_OPTS, GIT_EXTERNAL_DIFF, GIT_CONFIG_PARAMETERS, ...).
// env adds variables for this command.
func (r Repo) read(ctx context.Context, env []string, args ...string) ([]byte, error) {
	clean := []string{}
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "GIT_") {
			clean = append(clean, kv)
		}
	}
	clean = append(clean, "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1", "GIT_ATTR_NOSYSTEM=1", "GIT_NO_REPLACE_OBJECTS=1")
	return r.exec(ctx, append(clean, env...), append([]string{"-c", "core.attributesFile=/dev/null"}, args...)...)
}

// exec runs git in the checkout with env (the daemon's environment when nil).
func (r Repo) exec(ctx context.Context, env []string, args ...string) ([]byte, error) {
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = r.Dir
	cmd.Env = env
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("git %s: %w: %s", strings.Join(args, " "), err, bytes.TrimSpace(stderr.Bytes()))
	}
	return out, nil
}

// MergeBase returns the best common ancestor of a and b.
func (r Repo) MergeBase(ctx context.Context, a, b string) (string, error) {
	out, err := r.read(ctx, nil, "merge-base", a, b)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// IsRepository reports whether Dir is inside a git repository.
func (r Repo) IsRepository(ctx context.Context) bool {
	_, err := r.read(ctx, nil, "rev-parse", "--git-dir")
	return err == nil
}

// CommitExists reports whether oid resolves to a commit in this repo.
func (r Repo) CommitExists(ctx context.Context, oid string) bool {
	_, err := r.read(ctx, nil, "cat-file", "-e", oid+"^{commit}")
	return err == nil
}

// ErrNoPath is Show's error when the commit holds nothing at the path.
var ErrNoPath = errors.New("does not exist")

// Show returns the contents of path (as Parse gives it) at oid, both as the
// raw text and split into lines (one per LF, with the usual trailing empty
// string dropped). It reads the blob as stored: cat-file applies no textconv
// driver or filter. When the commit's tree has no entry at path the error is
// ErrNoPath, naming path and the short commit; any other failure keeps git's
// message.
func (r Repo) Show(ctx context.Context, oid, path string) (string, []string, error) {
	out, err := r.read(ctx, nil, "cat-file", "blob", oid+":"+RealPath(path))
	if err != nil {
		if entry, lsErr := r.read(ctx, []string{"GIT_LITERAL_PATHSPECS=1"}, "ls-tree", "--full-tree", "-z", oid, "--", RealPath(path)); lsErr == nil && len(entry) == 0 {
			return "", nil, fmt.Errorf("%s %w at %s", path, ErrNoPath, oid[:min(len(oid), 7)])
		}
		return "", nil, err
	}
	text := string(out)
	lines := strings.Split(text, "\n")
	if n := len(lines); n > 0 && lines[n-1] == "" {
		lines = lines[:n-1]
	}
	return text, lines, nil
}

// diffArgs pin every setting the parser, the hunk numbering and the set of
// files depend on, so the user's git config cannot change them (read already
// drops global and system config; these flags and -c settings also beat the
// repo's own config and .gitmodules):
//   - diff.noprefix, diff.mnemonicPrefix, diff.srcPrefix, diff.dstPrefix:
//     --src-prefix=a/ --dst-prefix=b/
//   - diff.relative: --no-relative
//   - diff.external, diff.<driver>.command, GIT_EXTERNAL_DIFF: --no-ext-diff
//   - diff.<driver>.textconv: --no-textconv
//   - color.diff, color.ui, diff.colorMoved: --no-color
//   - diff.algorithm, diff.<driver>.algorithm: --diff-algorithm=myers
//   - diff.indentHeuristic: --indent-heuristic
//   - diff.context, GIT_DIFF_OPTS: -U3, as GitHub's diff has
//   - diff.interHunkContext: --inter-hunk-context=0
//   - diff.orderFile: -O/dev/null
//   - diff.renames, diff.renameLimit: --find-renames -l1000 (git's default
//     limit)
//   - diff.ignoreSubmodules, submodule.<name>.ignore: --ignore-submodules=none
//   - diff.submodule: --submodule=short
//   - diff.suppressBlankEmpty: a space on blank context lines
//   - core.quotePath: names quoted only for special characters (the parser
//     reads both forms)
//   - core.abbrev: --full-index, so a binary file's blob ids are whole
//   - core.bigFileThreshold: git's default, 512 MiB, past which a file
//     shows as binary
//   - attributes (the diff attribute decides binary and the driver): read
//     from the head commit (GIT_ATTR_SOURCE in Diff), as GitHub reads the
//     PR's own .gitattributes, never from the working tree; the user's
//     attributes file and the system one are dropped by read.
//
// Considered and left alone: diff.autoRefreshIndex, diff.dirstat,
// diff.stat*Width, diff.wordRegex, diff.<driver>.wordRegex and xfuncname
// (the last only changes the text after a hunk header's @@, which the hunk
// identity leaves out), diff.wsErrorHighlight, diff.colorMovedWS,
// diff.trustExitCode, diff.tool, core.autocrlf, core.eol and filters (a diff
// of two commits reads blobs as stored). Not neutralisable: the checkout's
// own .git/info/attributes and a diff.<driver>.binary setting in the
// checkout's .git/config for a driver the PR's .gitattributes names; both
// can only make a file show as binary.
var diffArgs = []string{
	"-c", "core.quotePath=false", "-c", "diff.suppressBlankEmpty=false", "-c", "core.bigFileThreshold=512m",
	"diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-relative",
	"--src-prefix=a/", "--dst-prefix=b/", "--diff-algorithm=myers", "--indent-heuristic",
	"--inter-hunk-context=0", "-O/dev/null", "--ignore-submodules=none", "--submodule=short",
	"--find-renames", "-l1000", "--full-index", "-U3",
}

// Diff diffs from against to and parses the result, with hunk line numbers
// that line up with the diff GitHub shows.
func (r Repo) Diff(ctx context.Context, from, to string) ([]File, []Hunk, error) {
	out, err := r.read(ctx, []string{"GIT_ATTR_SOURCE=" + to}, append(diffArgs, from, to)...)
	if err != nil {
		return nil, nil, err
	}
	files, hunks := Parse(string(out))
	return files, hunks, nil
}

// Fetch fetches refs from remote (a remote name or URL) without tags, and
// never into submodules, whatever the user's config says. With no
// destination in the refspecs only FETCH_HEAD and remote-tracking refs move;
// the working tree and local branches are left alone.
func (r Repo) Fetch(ctx context.Context, remote string, refs ...string) error {
	_, err := r.run(ctx, append([]string{"fetch", "--no-tags", "--no-recurse-submodules", "--quiet", remote}, refs...)...)
	return err
}

// Remotes returns each remote's fetch URL by name. It reads the user's own
// config on purpose (the remotes and their URL rewrites are configuration);
// the output format of `git remote -v` does not depend on it.
func (r Repo) Remotes(ctx context.Context) (map[string]string, error) {
	out, err := r.run(ctx, "remote", "-v")
	if err != nil {
		return nil, err
	}
	remotes := map[string]string{}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 3 && fields[2] == "(fetch)" {
			remotes[fields[0]] = fields[1]
		}
	}
	return remotes, nil
}

// Worktree makes dir a worktree of the repository at oid, detached: added
// when dir is not one yet (it may exist, empty), else moved to oid when its
// HEAD is elsewhere, dropping any change made in it.
func (r Repo) Worktree(ctx context.Context, dir, oid string) error {
	wt := Repo{Dir: dir}
	if _, err := os.Stat(dir + "/.git"); err == nil {
		head, err := wt.read(ctx, nil, "rev-parse", "HEAD")
		if err == nil && strings.TrimSpace(string(head)) == oid {
			return nil
		}
		_, err = wt.run(ctx, "checkout", "--quiet", "--detach", "--force", oid)
		return err
	}
	// A worktree whose folder was deleted is still registered; prune lets
	// its name go.
	r.run(ctx, "worktree", "prune")
	_, err := r.run(ctx, "worktree", "add", "--quiet", "--detach", dir, oid)
	return err
}

// RemoveWorktree deletes dir, a worktree Worktree made, with whatever was
// made in it, and lets its repository forget it.
func RemoveWorktree(ctx context.Context, dir string) error {
	common, err := Repo{Dir: dir}.read(ctx, nil, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil {
		return err
	}
	if err := os.RemoveAll(dir); err != nil {
		return err
	}
	_, err = Repo{Dir: strings.TrimSpace(string(common))}.run(ctx, "worktree", "prune")
	return err
}
