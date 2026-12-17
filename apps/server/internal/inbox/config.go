package inbox

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
)

// Config is the inbox's part of the config file, its "inbox" setting: which
// repositories the inbox lists PRs of, and its sections. The page reads the
// file's other settings.
type Config struct {
	// Repos are "owner/repo" or "owner/*", in any letter case, and the same
	// with a leading "!" to leave a repository out. A PR is in a section
	// when its repository matches no "!" entry and, if any entry has no
	// "!", one of those. Left out: every repository.
	Repos []string `json:"repos"`
	// Sections in the order the inbox shows them; a PR is in the first
	// whose rule it matches, and in none when it matches none. Left out:
	// DefaultSections.
	Sections []Section `json:"sections"`
}

// Section is one section of the inbox and its rule. Each of Author,
// MyReview, Reviewers and Approval that is set must hold for a PR, by any
// one of its values; one left out holds for every PR.
type Section struct {
	// ID names the section to the page (its fold, `sec:<id>`): lower-case
	// letters, digits and dashes, and not "snoozed".
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	// Author is AuthorMe (the viewer wrote the PR) or AuthorOthers.
	Author []string `json:"author,omitempty"`
	// MyReview is where the viewer's own review stands (see myReview).
	MyReview []string `json:"myReview,omitempty"`
	// Reviewers holds when a reviewer other than the viewer and the author,
	// and not a bot, is in one of these states, or with ReviewNone when
	// there is no such reviewer.
	Reviewers []string `json:"reviewers,omitempty"`
	// Approval is GitHub's review decision on the PR (see approval).
	Approval []string `json:"approval,omitempty"`
}

const (
	AuthorMe     = "me"
	AuthorOthers = "others"
	// ReviewNone: not asked and not reviewed.
	ReviewNone = "none"

	// The PR has the approvals it needs.
	ApprovalApproved = "approved"
	// It needs an approval, or more.
	ApprovalRequired = "required"
	// A reviewer's change request stands.
	ApprovalChangesRequested = "changes_requested"
)

var (
	authors      = []string{AuthorMe, AuthorOthers}
	reviewStates = []string{github.ReviewRequested, github.ReviewApproved, github.ReviewChangesRequested, github.ReviewCommented, ReviewNone}
	approvals    = []string{ApprovalApproved, ApprovalRequired, ApprovalChangesRequested}
	sectionID    = regexp.MustCompile(`^[a-z0-9-]+$`)
)

// DefaultSections are the sections with no "inbox.sections" in the file.
var DefaultSections = []Section{
	{
		ID: "attention", Name: "Needs your attention",
		Description: "Your PRs that nobody has been asked to review yet, or where a reviewer has commented, approved or requested changes and has not been asked again.",
		Author:      []string{AuthorMe},
		Reviewers:   []string{ReviewNone, github.ReviewApproved, github.ReviewChangesRequested, github.ReviewCommented},
	},
	{
		ID: "requested", Name: "Review requested",
		Description: "PRs by others where you are asked to review and have not reviewed since.",
		Author:      []string{AuthorOthers},
		MyReview:    []string{github.ReviewRequested},
	},
	{
		ID: "author", Name: "Waiting on author",
		Description: "PRs by others where your latest review is a comment or requested changes, and you have not been asked again.",
		Author:      []string{AuthorOthers},
		MyReview:    []string{github.ReviewChangesRequested, github.ReviewCommented},
	},
	{
		ID: "approved", Name: "Approved",
		Description: "PRs by others that you have approved and that are still open.",
		Author:      []string{AuthorOthers},
		MyReview:    []string{github.ReviewApproved},
	},
}

// DefaultConfig is the inbox with no config file, or a wrong one.
var DefaultConfig = Config{Sections: DefaultSections}

// LoadConfig reads the "inbox" setting of the config file at path. With no
// file or no setting it is DefaultConfig. A file it cannot read or a wrong
// setting gives DefaultConfig and why.
func LoadConfig(path string) (Config, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return DefaultConfig, nil
	}
	if err != nil {
		return DefaultConfig, err
	}
	var file struct {
		Inbox json.RawMessage `json:"inbox"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		return DefaultConfig, fmt.Errorf("%s: not valid JSON: %w", path, err)
	}
	if file.Inbox == nil {
		return DefaultConfig, nil
	}
	var c Config
	dec := json.NewDecoder(bytes.NewReader(file.Inbox))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return DefaultConfig, fmt.Errorf("%s: inbox: %w", path, err)
	}
	// A null decodes as a setting left out; say so rather than take it.
	var raw any
	_ = json.Unmarshal(file.Inbox, &raw)
	if err := noNull("", raw); err != nil {
		return DefaultConfig, fmt.Errorf("%s: inbox: %w", path, err)
	}
	if err := c.check(); err != nil {
		return DefaultConfig, fmt.Errorf("%s: inbox: %w", path, err)
	}
	if c.Sections == nil {
		c.Sections = DefaultSections
	}
	return c, nil
}

func (c Config) check() error {
	var errs []error
	if c.Repos != nil && len(c.Repos) == 0 {
		errs = append(errs, errors.New("repos: empty; leave it out for every repository"))
	}
	for i, r := range c.Repos {
		owner, repo, ok := strings.Cut(strings.TrimPrefix(r, "!"), "/")
		if !ok || owner == "" || repo == "" || strings.ContainsAny(owner, "*!") || strings.Contains(repo, "/") || (strings.Contains(repo, "*") && repo != "*") {
			errs = append(errs, fmt.Errorf("repos[%d]: %q is not owner/repo or owner/*, with or without a leading !", i, r))
		}
	}
	if c.Sections != nil && len(c.Sections) == 0 {
		errs = append(errs, errors.New("sections: empty; leave it out for the default sections"))
	}
	ids := map[string]bool{}
	for i, s := range c.Sections {
		at := fmt.Sprintf("sections[%d]", i)
		switch {
		case !sectionID.MatchString(s.ID) || s.ID == "snoozed":
			errs = append(errs, fmt.Errorf("%s: id %q is not lower-case letters, digits and dashes, other than snoozed", at, s.ID))
		case ids[s.ID]:
			errs = append(errs, fmt.Errorf("%s: id %q is taken by an earlier section", at, s.ID))
		}
		ids[s.ID] = true
		if strings.TrimSpace(s.Name) == "" {
			errs = append(errs, fmt.Errorf("%s: no name", at))
		}
		errs = append(errs, values(at+".author", s.Author, authors), values(at+".myReview", s.MyReview, reviewStates), values(at+".reviewers", s.Reviewers, reviewStates), values(at+".approval", s.Approval, approvals))
	}
	return errors.Join(errs...)
}

// noNull is the first null in v, at its path from at.
func noNull(at string, v any) error {
	switch v := v.(type) {
	case nil:
		if at == "" {
			return errors.New("null; leave it out for the defaults")
		}
		return fmt.Errorf("%s: null; leave it out instead", at)
	case map[string]any:
		for _, k := range slices.Sorted(maps.Keys(v)) {
			child := k
			if at != "" {
				child = at + "." + k
			}
			if err := noNull(child, v[k]); err != nil {
				return err
			}
		}
	case []any:
		for i, x := range v {
			if err := noNull(fmt.Sprintf("%s[%d]", at, i), x); err != nil {
				return err
			}
		}
	}
	return nil
}

func values(at string, got, allowed []string) error {
	if got != nil && len(got) == 0 {
		return fmt.Errorf("%s: empty; leave it out to match every PR", at)
	}
	for _, v := range got {
		if !slices.Contains(allowed, v) {
			return fmt.Errorf("%s: %q is not one of %s", at, v, strings.Join(allowed, ", "))
		}
	}
	return nil
}

// group is the id of the first section p matches, read by viewer, or "" for
// none, as for a PR of a repository Repos leaves out.
func (c Config) group(p github.InboxPR, viewer string, reviewers []github.Reviewer) string {
	if !c.listsRepo(p.Owner, p.Repo) {
		return ""
	}
	author := AuthorOthers
	if p.Author.Login == viewer {
		author = AuthorMe
	}
	mine := myReview(p, viewer)
	others := []string{}
	for _, r := range reviewers {
		if !(r.Kind == "user" && r.Login == viewer) {
			others = append(others, r.State)
		}
	}
	decision := approval(p, viewer)
	if len(others) == 0 {
		others = []string{ReviewNone}
	}
	for _, s := range c.Sections {
		if anyOf(s.Author, author) && anyOf(s.MyReview, mine) && anyOf(s.Approval, decision) && (s.Reviewers == nil || slices.ContainsFunc(others, func(st string) bool { return slices.Contains(s.Reviewers, st) })) {
			return s.ID
		}
	}
	return ""
}

func anyOf(allowed []string, v string) bool {
	return allowed == nil || slices.Contains(allowed, v)
}

// listsRepo is whether Repos lets the inbox list a PR of owner/repo: no
// "!" entry matches it, and an entry without "!" does, or there is none.
func (c Config) listsRepo(owner, repo string) bool {
	included, anyInclude := false, false
	for _, r := range c.Repos {
		if pattern, ok := strings.CutPrefix(r, "!"); ok {
			if repoMatches(pattern, owner, repo) {
				return false
			}
			continue
		}
		anyInclude = true
		included = included || repoMatches(r, owner, repo)
	}
	return included || !anyInclude
}

func repoMatches(pattern, owner, repo string) bool {
	o, r, _ := strings.Cut(pattern, "/")
	return strings.EqualFold(o, owner) && (r == "*" || strings.EqualFold(r, repo))
}

// myReview is where the viewer's review of p stands: requested when a review
// is asked of them, directly or through a team; else their standing review,
// or ReviewNone. The search's ReviewRequested counts only while p still has a
// team request: it lags behind a review, and a page read keeps it.
func myReview(p github.InboxPR, viewer string) string {
	if slices.ContainsFunc(p.Requests, func(r github.ReviewRequest) bool {
		return r.Team && p.ReviewRequested || !r.Team && r.Login == viewer
	}) {
		return github.ReviewRequested
	}
	if s := p.Standing(viewer); s != "" {
		return s
	}
	return ReviewNone
}

// approval is GitHub's review decision on p as an Approval value. With no
// decision (its branch rules ask for no review, or GitHub gives none), it is
// told by the standing reviews of its reviewers other than the viewer, the
// author and bots, whether or not they are asked again: a change request,
// else an approval, else none.
func approval(p github.InboxPR, viewer string) string {
	switch p.ReviewDecision {
	case "APPROVED":
		return ApprovalApproved
	case "REVIEW_REQUIRED":
		return ApprovalRequired
	case "CHANGES_REQUESTED":
		return ApprovalChangesRequested
	}
	states := []string{}
	for _, r := range slices.Concat(p.Latest, p.Opinionated) {
		if !r.Bot && r.By.Login != "" && r.By.Login != viewer && r.By.Login != p.Author.Login {
			states = append(states, p.Standing(r.By.Login))
		}
	}
	switch {
	case slices.Contains(states, github.ReviewChangesRequested):
		return ApprovalChangesRequested
	case slices.Contains(states, github.ReviewApproved):
		return ApprovalApproved
	}
	return ApprovalRequired
}
