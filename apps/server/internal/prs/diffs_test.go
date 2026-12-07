package prs_test

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/prs/prstest"
)

// entry is one path in a tree: content with a git mode ("100644", "100755",
// "120000" for a symlink whose target is content, "160000" for a submodule
// whose commit is content).
type entry struct{ mode, content string }

type tree map[string]entry

func file(content string) entry { return entry{"100644", content} }

// commitTree writes t as a commit on parent ("" for a root commit) without
// touching the working tree.
func commitTree(t *testing.T, r *prstest.Repo, parent string, tr tree) string {
	t.Helper()
	r.Git("read-tree", "--empty")
	paths := make([]string, 0, len(tr))
	for p := range tr {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	for _, p := range paths {
		e := tr[p]
		oid := e.content
		if e.mode != "160000" {
			blob := filepath.Join(t.TempDir(), "blob")
			if err := os.WriteFile(blob, []byte(e.content), 0o644); err != nil {
				t.Fatal(err)
			}
			oid = r.Git("hash-object", "-w", blob)
		}
		r.Git("update-index", "--add", "--cacheinfo", e.mode+","+oid+","+p)
	}
	args := []string{"commit-tree", r.Git("write-tree"), "-m", "c"}
	if parent != "" {
		args = append(args, "-p", parent)
	}
	return r.Git(args...)
}

// rawDiff is git's diff as GitHub sends it, untrimmed: its last line may
// end in a space or a CR.
func rawDiff(t *testing.T, dir, base, head string) string {
	t.Helper()
	cmd := exec.Command("git", "diff", base, head)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null")
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

// Two changes that differ in one respect only never compare as the same
// diff, whether GitHub's diff hash decides or, when GitHub refuses the diff,
// the parsed content does.
func TestPrepareTellsChangesApart(t *testing.T) {
	// Commit ids a submodule can point at.
	subA, subB := strings.Repeat("a", 40), strings.Repeat("b", 40)
	type change struct{ base, head tree }
	cases := []struct {
		name   string
		a, b   change
		newIDs bool // the hunk must not keep its id
	}{
		{"final newline added on the new side",
			change{tree{"f": file("old\n")}, tree{"f": file("new")}},
			change{tree{"f": file("old\n")}, tree{"f": file("new\n")}}, true},
		{"final newline on the old side",
			change{tree{"f": file("old")}, tree{"f": file("new\n")}},
			change{tree{"f": file("old\n")}, tree{"f": file("new\n")}}, true},
		{"final newline on both sides",
			change{tree{"f": file("old")}, tree{"f": file("new")}},
			change{tree{"f": file("old\n")}, tree{"f": file("new\n")}}, true},
		{"final newline added or removed",
			change{tree{"f": file("x")}, tree{"f": file("x\n")}},
			change{tree{"f": file("x\n")}, tree{"f": file("x")}}, true},
		{"mode only, one way or the other",
			change{tree{"f": file("x\n")}, tree{"f": {"100755", "x\n"}}},
			change{tree{"f": {"100755", "x\n"}}, tree{"f": file("x\n")}}, false},
		{"mode change with a text change",
			change{tree{"f": file("x\n")}, tree{"f": {"100755", "y\n"}}},
			change{tree{"f": file("x\n")}, tree{"f": file("y\n")}}, false},
		{"same text change in an executable file",
			change{tree{"f": {"100755", "x\n"}}, tree{"f": {"100755", "y\n"}}},
			change{tree{"f": file("x\n")}, tree{"f": file("y\n")}}, false},
		{"symlink or file with the same text",
			change{tree{}, tree{"f": {"120000", "target"}}},
			change{tree{}, tree{"f": file("target")}}, false},
		{"symlink target",
			change{tree{"f": {"120000", "one"}}, tree{"f": {"120000", "two"}}},
			change{tree{"f": {"120000", "one"}}, tree{"f": {"120000", "three"}}}, true},
		{"submodule commit",
			change{tree{}, tree{"s": {"160000", subA}}},
			change{tree{}, tree{"s": {"160000", subB}}}, true},
		{"rename source",
			change{tree{"a": file("1\n2\n3\n4\n5\n"), "c": file("1\n2\n3\n4\n5\n")}, tree{"b": file("1\n2\n3\n4\nfive\n"), "c": file("1\n2\n3\n4\n5\n")}},
			change{tree{"a": file("1\n2\n3\n4\n5\n"), "c": file("1\n2\n3\n4\n5\n")}, tree{"a": file("1\n2\n3\n4\n5\n"), "b": file("1\n2\n3\n4\nfive\n")}}, false},
		{"CRLF",
			change{tree{"f": file("x\n")}, tree{"f": file("y\r\n")}},
			change{tree{"f": file("x\n")}, tree{"f": file("y\n")}}, true},
		{"lone CR",
			change{tree{"f": file("x\n")}, tree{"f": file("y\rz\n")}},
			change{tree{"f": file("x\n")}, tree{"f": file("y z\n")}}, true},
		{"tab",
			change{tree{"f": file("x\n")}, tree{"f": file("\ty\n")}},
			change{tree{"f": file("x\n")}, tree{"f": file("    y\n")}}, true},
		{"trailing whitespace",
			change{tree{"f": file("x\n")}, tree{"f": file("y \n")}},
			change{tree{"f": file("x\n")}, tree{"f": file("y\n")}}, true},
		{"bytes that are not UTF-8",
			change{tree{"f": file("x\n")}, tree{"f": file("caf\xe9\n")}},
			change{tree{"f": file("x\n")}, tree{"f": file("caf\xe8\n")}}, true},
		{"NUL makes it binary",
			change{tree{"f": file("x\n")}, tree{"f": file("a\x00b\n")}},
			change{tree{"f": file("x\n")}, tree{"f": file("a\x00c\n")}}, false},
	}
	for _, c := range cases {
		for _, hashed := range []bool{true, false} {
			t.Run(c.name+map[bool]string{true: " (hash)", false: " (content)"}[hashed], func(t *testing.T) {
				r := prstest.NewRepo(t)
				gh := &prstest.GitHub{}
				gh.Meta.Owner, gh.Meta.Repo, gh.Meta.BaseRefName = "acme", "widgets", "main"
				point := func(ch change) {
					base := commitTree(t, r, "", ch.base)
					head := commitTree(t, r, base, ch.head)
					gh.Meta.BaseRefOid, gh.Meta.HeadRefOid = base, head
					gh.Diff, gh.DiffErr = rawDiff(t, r.Dir, base, head), nil
					if !hashed {
						gh.DiffErr = errors.New("diff too large")
					}
				}
				s := prs.New(t.TempDir(), gh.Reader())
				ctx := context.Background()
				point(c.a)
				first, _, err := s.Prepare(ctx, prstest.PR, r.Dir)
				if err != nil {
					t.Fatal(err)
				}
				point(c.b)
				second, diff, err := s.Prepare(ctx, prstest.PR, r.Dir)
				if err != nil || diff != prs.DiffChanged {
					t.Fatalf("diff = %q, %v, want changed", diff, err)
				}
				if c.newIDs {
					if len(first.Hunks) != 1 || len(second.Hunks) != 1 || first.Hunks[0].ID == second.Hunks[0].ID {
						t.Fatalf("hunks %+v then %+v: want one hunk each with a new id", first.Hunks, second.Hunks)
					}
				}
				// The same change again is unchanged.
				if _, diff, err := s.Prepare(ctx, prstest.PR, r.Dir); err != nil || diff != prs.DiffUnchanged {
					t.Fatalf("again: %q, %v", diff, err)
				}
			})
		}
	}
}
