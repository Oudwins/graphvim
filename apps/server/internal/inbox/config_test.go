package inbox

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
)

func writeConfig(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestLoadConfig(t *testing.T) {
	if c, err := LoadConfig(filepath.Join(t.TempDir(), "none.json")); err != nil || !reflect.DeepEqual(c, DefaultConfig) {
		t.Fatalf("no file: %+v, %v", c, err)
	}
	// The page's settings are the page's to check.
	if c, err := LoadConfig(writeConfig(t, `{"keys": {"inbox": {}}, "files": []}`)); err != nil || !reflect.DeepEqual(c, DefaultConfig) {
		t.Fatalf("no inbox setting: %+v, %v", c, err)
	}
	c, err := LoadConfig(writeConfig(t, `{"inbox": {"repos": ["acme/*"]}}`))
	if err != nil || !reflect.DeepEqual(c, Config{Repos: []string{"acme/*"}, Sections: DefaultSections}) {
		t.Fatalf("repos only: %+v, %v", c, err)
	}
	for _, c := range []struct{ name, inbox, want string }{
		{"not JSON", `{`, "not valid JSON"},
		{"unknown setting", `{"repo": []}`, `unknown field "repo"`},
		{"empty repos", `{"repos": []}`, "repos: empty"},
		{"bad repo", `{"repos": ["acme", "*/api", "acme/a*"]}`, `repos[0]: "acme" is not owner/repo`},
		{"bad repo pattern", `{"repos": ["*/api"]}`, `repos[0]: "*/api" is not owner/repo`},
		{"bad excluded repo", `{"repos": ["!acme"]}`, `repos[0]: "!acme" is not owner/repo`},
		{"double !", `{"repos": ["!!acme/web"]}`, `repos[0]: "!!acme/web" is not owner/repo`},
		{"empty sections", `{"sections": []}`, "sections: empty"},
		{"no id", `{"sections": [{"name": "A"}]}`, `sections[0]: id ""`},
		{"snoozed id", `{"sections": [{"id": "snoozed", "name": "A"}]}`, `id "snoozed"`},
		{"same id", `{"sections": [{"id": "a", "name": "A"}, {"id": "a", "name": "B"}]}`, `sections[1]: id "a" is taken`},
		{"no name", `{"sections": [{"id": "a"}]}`, "sections[0]: no name"},
		{"bad author", `{"sections": [{"id": "a", "name": "A", "author": ["you"]}]}`, `sections[0].author: "you" is not one of me, others`},
		{"bad state", `{"sections": [{"id": "a", "name": "A", "myReview": ["waiting"]}]}`, `sections[0].myReview: "waiting"`},
		{"empty list", `{"sections": [{"id": "a", "name": "A", "reviewers": []}]}`, "sections[0].reviewers: empty"},
		{"bad approval", `{"sections": [{"id": "a", "name": "A", "approval": ["merged"]}]}`, `sections[0].approval: "merged" is not one of approved, required, changes_requested`},
		{"null inbox", `null`, "inbox: null; leave it out"},
		{"null repos", `{"repos": null}`, "inbox: repos: null"},
		{"null sections", `{"sections": null}`, "inbox: sections: null"},
		{"null condition", `{"sections": [{"id": "a", "name": "A", "author": null}]}`, "inbox: sections[0].author: null"},
		{"unknown section key", `{"sections": [{"id": "a", "name": "A", "draft": true}]}`, `unknown field "draft"`},
	} {
		raw := `{"inbox": ` + c.inbox + `}`
		got, err := LoadConfig(writeConfig(t, raw))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: error %v, want %q", c.name, err, c.want)
		}
		if !reflect.DeepEqual(got, DefaultConfig) {
			t.Errorf("%s: config %+v, want the default", c.name, got)
		}
	}
}

// The sections of README's example: the viewer's PRs with a reviewer's
// answer or none asked, PRs to review, PRs waiting on their author, of some
// repositories; approvals are in no section.
func TestConfigSections(t *testing.T) {
	c, err := LoadConfig(writeConfig(t, `{"inbox": {
		"repos": ["acme/*", "Other/Tool", "!ACME/legacy"],
		"sections": [
			{"id": "mine", "name": "Mine", "author": ["me"], "reviewers": ["none", "approved", "changes_requested", "commented"]},
			{"id": "optional", "name": "Optional review", "author": ["others"], "myReview": ["requested"], "approval": ["approved"]},
			{"id": "review", "name": "To review", "author": ["others"], "myReview": ["requested"]},
			{"id": "waiting", "name": "Waiting on author", "author": ["others"], "myReview": ["changes_requested", "commented"]}
		]}}`))
	if err != nil {
		t.Fatal(err)
	}
	in := func(p github.InboxPR, owner, repo string) github.InboxPR {
		p.Owner, p.Repo = owner, repo
		return p
	}
	answered := pr(1, rin)
	answered.Latest = []github.Review{review(kai, "COMMENTED", 1)}
	asked := pr(1, kai)
	asked.Requests = []github.ReviewRequest{{Login: me}}
	asked.ReviewDecision = "REVIEW_REQUIRED"
	approvedByOthers := asked
	approvedByOthers.ReviewDecision = "APPROVED"
	// One approval of the two the branch rules ask for.
	halfApproved := asked
	halfApproved.Latest = []github.Review{review(mira, "APPROVED", 1)}
	halfApproved.Opinionated = halfApproved.Latest
	// No decision from GitHub: an approval by someone else counts.
	undecided := halfApproved
	undecided.ReviewDecision = ""
	// Asked again after approving: the approval still stands.
	undecidedReAsked := undecided
	undecidedReAsked.Requests = []github.ReviewRequest{{Login: me}, {Login: mira.Login}}
	// A review by a deleted account has no login and does not count.
	undecidedGhost := asked
	undecidedGhost.ReviewDecision = ""
	undecidedGhost.Latest = []github.Review{review(github.Person{}, "APPROVED", 1)}
	undecidedGhost.Opinionated = undecidedGhost.Latest
	undecidedUnreviewed := asked
	undecidedUnreviewed.ReviewDecision = ""
	approved := pr(1, kai)
	approved.Latest = []github.Review{review(rin, "APPROVED", 1)}
	approved.Opinionated = approved.Latest
	changes := pr(1, kai)
	changes.Latest = []github.Review{review(rin, "CHANGES_REQUESTED", 1)}
	changes.Opinionated = changes.Latest
	for _, x := range []struct {
		name string
		pr   github.InboxPR
		want string
	}{
		{"mine, answered", answered, "mine"},
		{"mine, of an owner's repo in another case", in(answered, "ACME", "web"), "mine"},
		{"mine, of a listed repo", in(answered, "other", "tool"), "mine"},
		{"mine, of an unlisted repo of a listed owner", in(answered, "other", "lib"), ""},
		{"mine, of an unlisted owner", in(answered, "zed", "api"), ""},
		{"mine, of an excluded repo of a listed owner", in(answered, "acme", "Legacy"), ""},
		{"theirs, asked", asked, "review"},
		{"theirs, asked, approved by others", approvedByOthers, "optional"},
		{"theirs, asked, short of approvals", halfApproved, "review"},
		{"theirs, asked, no decision, approved by someone", undecided, "optional"},
		{"theirs, asked, no decision, approver asked again", undecidedReAsked, "optional"},
		{"theirs, asked, no decision, approved by a deleted account", undecidedGhost, "review"},
		{"theirs, asked, no decision, no approval", undecidedUnreviewed, "review"},
		{"theirs, changes requested", changes, "waiting"},
		{"theirs, approved", approved, ""},
	} {
		if got := build(x.pr, me, DocNone, c).pr.Group; got != x.want {
			t.Errorf("%s: group %q, want %q", x.name, got, x.want)
		}
	}
}

// The inbox shows the config file's sections, and the default ones with
// the reason when the file's are wrong.
func TestServiceConfig(t *testing.T) {
	file := filepath.Join(t.TempDir(), "inbox.json")
	mine := pr(1, rin)
	f := newFake(t, file, mine)
	write := func(content string) {
		if err := os.WriteFile(configFile(file), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(`{"inbox": {"sections": [{"id": "all", "name": "Everything", "description": "Every PR."}]}}`)
	in := f.read(t, false)
	if want := []Group{{ID: "all", Name: "Everything", Description: "Every PR.", PRs: in.Groups[0].PRs}}; !reflect.DeepEqual(in.Groups, want) || len(in.Groups[0].PRs) != 1 || in.ConfigError != "" {
		t.Fatalf("config sections: %+v, %q", in.Groups, in.ConfigError)
	}
	write(`{"inbox": {"repos": ["zed/*"]}}`)
	if in := f.read(t, false); len(in.Groups) != len(DefaultSections) || len(in.Groups[0].PRs) != 0 {
		t.Fatalf("a repo left out: %+v", in.Groups)
	}
	write(`{"inbox": {"repos": ["!` + mine.Owner + `/` + mine.Repo + `"]}}`)
	if in := f.read(t, false); len(in.Groups[0].PRs) != 0 || in.ConfigError != "" {
		t.Fatalf("a repo excluded: %+v, %q", in.Groups, in.ConfigError)
	}
	write(`{"inbox": {"repos": ["!zed/*"]}}`)
	if in := f.read(t, false); len(in.Groups[0].PRs) != 1 || in.ConfigError != "" {
		t.Fatalf("only another repo excluded: %+v, %q", in.Groups, in.ConfigError)
	}
	write(`{"inbox": {"sections": []}}`)
	in = f.read(t, false)
	if len(in.Groups) != len(DefaultSections) || in.Groups[0].ID != "attention" || len(in.Groups[0].PRs) != 1 || !strings.Contains(in.ConfigError, "sections: empty") {
		t.Fatalf("wrong config: %+v, %q", in.Groups, in.ConfigError)
	}
}
