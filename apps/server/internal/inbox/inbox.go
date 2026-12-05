// Package inbox is the home page's view of the viewer's open PRs: the four
// groups a PR is placed in, its reviewers, CI, merge and review doc state and
// the latest activity by someone else (this file), and the snoozes, "looked
// at" times and wake marks the daemon keeps for it on disk, over the last
// read of GitHub, kept on disk too and read again in the background once it
// is a minute old (service.go).
package inbox

import (
	"slices"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// Inbox is the body of GET /api/inbox. Groups are the four groups, always
// all four and in this order: attention, requested, author, approved; a
// snoozed PR is in Snoozed instead of its group. FetchedAt is when GitHub was
// read. Truncated is set when GitHub had more PRs than were read (see
// github.InboxPages). Failure is set when the last read of GitHub failed:
// the rest is then the last good read's. Revalidating is set when a read of
// GitHub runs in the background: GET /api/inbox?fresh=1 waits for it and
// answers with its result.
type Inbox struct {
	Viewer       github.Person `json:"viewer"`
	Groups       []Group       `json:"groups"`
	Snoozed      []PR          `json:"snoozed"`
	FetchedAt    string        `json:"fetchedAt"`
	Truncated    bool          `json:"truncated"`
	Failure      string        `json:"failure,omitempty"`
	Revalidating bool          `json:"revalidating"`
}

// Group is one group's PRs: woken PRs first, then the most recently updated.
type Group struct {
	ID  string `json:"id"`
	PRs []PR   `json:"prs"`
}

// The groups, in the order a PR is tried against them.
const (
	// GroupAttention: the viewer's PRs that nobody is asked to review and
	// nobody reviewed, or that someone else reviewed (in any state).
	GroupAttention = "attention"
	// GroupRequested: others' PRs with a review requested from the viewer,
	// directly or through a team.
	GroupRequested = "requested"
	// GroupAuthor: others' PRs where the viewer's standing review is not an
	// approval (changes requested, only comments, a dismissed approval).
	GroupAuthor = "author"
	// GroupApproved: others' PRs where the viewer's standing review is an
	// approval.
	GroupApproved = "approved"
)

var Groups = []string{GroupAttention, GroupRequested, GroupAuthor, GroupApproved}

// PR is one PR in the inbox. Key addresses it (see paths.PR); Owner and Repo
// are GitHub's spelling. Times are RFC 3339. Blocked is set exactly when Merge
// is "blocked". Activity is the latest review, comment or commit by someone
// other than the viewer, null when there is none among the last GitHub
// lists. New is set when that activity is later than the viewer last looked
// at the PR in graphvim, or when they never did. Group is the group the PR is
// in, or returns to when snoozed. Snooze is null when the PR is not snoozed;
// Woke is set when a snooze ended on its own, until the PR is next looked at.
// ViewerCanClose is GitHub's word on whether the viewer may close the PR.
type PR struct {
	Key            paths.PR      `json:"key"`
	Owner          string        `json:"owner"`
	Repo           string        `json:"repo"`
	Number         int           `json:"number"`
	Title          string        `json:"title"`
	URL            string        `json:"url"`
	BaseRefName    string        `json:"baseRefName"`
	IsDraft        bool          `json:"isDraft"`
	Additions      int           `json:"additions"`
	Deletions      int           `json:"deletions"`
	Author         github.Person `json:"author"`
	Reviewers      []Reviewer    `json:"reviewers"`
	CI             string        `json:"ci"`
	Merge          string        `json:"merge"`
	Blocked        *Blocked      `json:"blocked"`
	Doc            string        `json:"doc"`
	Activity       *Activity     `json:"activity"`
	UpdatedAt      string        `json:"updatedAt"`
	New            bool          `json:"new"`
	Group          string        `json:"group"`
	Snooze         *Snooze       `json:"snooze"`
	Woke           *Woke         `json:"woke"`
	ViewerCanClose bool          `json:"viewerCanClose"`
}

// Reviewer is a person (Kind "user") or team (Kind "team", Login org/slug,
// Name the team's name) and where their review stands: approved, changes
// requested, commented (reviewed with no standing verdict, a dismissed one
// included), or requested (asked, and not reviewed since).
type Reviewer struct {
	Kind  string `json:"kind"`
	Login string `json:"login"`
	Name  string `json:"name,omitempty"`
	State string `json:"state"`
}

const (
	ReviewApproved         = "approved"
	ReviewChangesRequested = "changes_requested"
	ReviewCommented        = "commented"
	ReviewRequested        = "requested"
)

// CI states: the status check rollup of the PR's latest commit.
const (
	CIPassed  = "passed"
	CIFailed  = "failed"
	CIRunning = "running"
	CINone    = "none"
)

// Merge states. MergeUnknown: GitHub has not worked out yet whether the PR
// can be merged (it does so in the background after a push; a later read
// tells).
const (
	MergeReady     = "ready"
	MergeBehind    = "behind"
	MergeConflicts = "conflicts"
	MergeBlocked   = "blocked"
	MergeDraft     = "draft"
	MergeUnknown   = "unknown"
)

// Blocked says why GitHub will not merge a PR yet, the first that applies:
// changes requested (By: who requested them), checks failing, an approval
// required, checks still running; "other" when none of them does.
type Blocked struct {
	Reason string          `json:"reason"`
	By     []github.Person `json:"by"`
}

const (
	BlockedChangesRequested = "changes_requested"
	BlockedChecksFailing    = "checks_failing"
	BlockedApprovalRequired = "approval_required"
	BlockedChecksRunning    = "checks_running"
	BlockedOther            = "other"
)

// Review doc states, from the daemon's own store: no written tabs, written
// tabs, or written tabs of which at least one is stale.
const (
	DocNone    = "none"
	DocWritten = "written"
	DocStale   = "stale"
)

// Activity is one thing someone did on a PR: approved, requested changes,
// commented (a comment, or a review with comments only), reviewed (a review
// whose verdict was since dismissed) or committed. At is RFC 3339.
type Activity struct {
	Kind string        `json:"kind"`
	By   github.Person `json:"by"`
	At   string        `json:"at"`
}

const (
	ActivityApproved         = "approved"
	ActivityChangesRequested = "changes_requested"
	ActivityCommented        = "commented"
	ActivityReviewed         = "reviewed"
	ActivityCommitted        = "committed"
)

// Snooze is a PR's snooze: until a time (Kind "time", Until set) or until
// new activity (Kind "activity"). At is when it was snoozed.
type Snooze struct {
	Kind  string `json:"kind"`
	Until string `json:"until,omitempty"`
	At    string `json:"at"`
}

const (
	SnoozeTime     = "time"
	SnoozeActivity = "activity"
)

// Woke is why a snooze ended on its own: its time was up (Reason "time", At
// the snooze's time), or there was new activity (Reason "activity", At and
// Activity that activity).
type Woke struct {
	Reason   string    `json:"reason"`
	At       string    `json:"at"`
	Activity *Activity `json:"activity,omitempty"`
}

// view is a PR as the rules see it, before the daemon's own state (New,
// Snooze, Woke) is added, with the time of its activity. Its Group is "" for
// a PR in no group.
type view struct {
	pr         PR
	activityAt time.Time
}

// build applies every rule to p, read by viewer, with its review doc state.
func build(p github.InboxPR, viewer, doc string) view {
	out := PR{
		Key:   paths.NewPR(p.Owner, p.Repo, p.Number),
		Owner: p.Owner, Repo: p.Repo, Number: p.Number,
		Title: p.Title, URL: p.URL, BaseRefName: p.BaseRefName, IsDraft: p.IsDraft,
		Additions: p.Additions, Deletions: p.Deletions,
		Author:    p.Author,
		Reviewers: reviewers(p),
		CI:        ci(p.Checks),
		Doc:       doc,
		UpdatedAt: stamp(p.UpdatedAt),
		Group:     group(p, viewer),

		ViewerCanClose: p.ViewerCanClose,
	}
	out.Merge, out.Blocked = merge(p, out.CI)
	activity, at := latestActivity(p, viewer)
	out.Activity = activity
	return view{pr: out, activityAt: at}
}

func stamp(t time.Time) string {
	return t.UTC().Format(time.RFC3339)
}

// standing is where login's review of p stands, as a Reviewer state, or ""
// when they have not reviewed: GitHub's latest opinionated review (an
// approval or change request, which a later plain comment does not undo),
// else commented. A latest review that was dismissed leaves no verdict.
func standing(p github.InboxPR, login string) string {
	i := slices.IndexFunc(p.Latest, func(r github.Review) bool { return r.By.Login == login })
	if i >= 0 && p.Latest[i].State == "DISMISSED" {
		return ReviewCommented
	}
	if j := slices.IndexFunc(p.Opinionated, func(r github.Review) bool { return r.By.Login == login }); j >= 0 {
		switch p.Opinionated[j].State {
		case "APPROVED":
			return ReviewApproved
		case "CHANGES_REQUESTED":
			return ReviewChangesRequested
		}
		return ReviewCommented
	}
	if i >= 0 {
		return ReviewCommented
	}
	return ""
}

// reviewers lists everyone but the author who reviewed p, then everyone asked
// to review; a person asked again after reviewing is "requested".
func reviewers(p github.InboxPR) []Reviewer {
	out := []Reviewer{}
	for _, r := range slices.Concat(p.Latest, p.Opinionated) {
		login := r.By.Login
		// Review bots comment on every PR, so they would crowd out the people.
		if r.Bot || login == "" || login == p.Author.Login || slices.ContainsFunc(out, func(x Reviewer) bool { return x.Login == login }) {
			continue
		}
		out = append(out, Reviewer{Kind: "user", Login: login, Name: r.By.Name, State: standing(p, login)})
	}
	for _, r := range p.Requests {
		if r.Bot {
			continue
		}
		kind := "user"
		if r.Team {
			kind = "team"
		}
		if i := slices.IndexFunc(out, func(x Reviewer) bool { return x.Kind == kind && x.Login == r.Login }); i >= 0 {
			out[i].State = ReviewRequested
			continue
		}
		out = append(out, Reviewer{Kind: kind, Login: r.Login, Name: r.Name, State: ReviewRequested})
	}
	return out
}

// group is the first group whose rule p matches, or "" for none. The
// viewer's own PRs with someone asked to review and no review yet are in
// none.
func group(p github.InboxPR, viewer string) string {
	if p.Author.Login == viewer {
		feedback := slices.ContainsFunc(p.Latest, func(r github.Review) bool { return r.By.Login != viewer })
		if feedback || len(p.Requests) == 0 {
			return GroupAttention
		}
		return ""
	}
	requested := p.ReviewRequested || slices.ContainsFunc(p.Requests, func(r github.ReviewRequest) bool { return !r.Team && r.Login == viewer })
	if requested {
		return GroupRequested
	}
	switch standing(p, viewer) {
	case ReviewApproved:
		return GroupApproved
	case ReviewChangesRequested, ReviewCommented:
		return GroupAuthor
	}
	return ""
}

func ci(rollup string) string {
	switch rollup {
	case "SUCCESS":
		return CIPassed
	case "FAILURE", "ERROR":
		return CIFailed
	case "PENDING", "EXPECTED":
		return CIRunning
	}
	return CINone
}

// merge is p's merge state from what GitHub reports (isDraft, mergeable,
// mergeStateStatus) and, when blocked, why (from reviewDecision and ci).
func merge(p github.InboxPR, ci string) (string, *Blocked) {
	switch s := p.MergeStateStatus; {
	case p.IsDraft || s == "DRAFT":
		return MergeDraft, nil
	case p.Mergeable == "CONFLICTING" || s == "DIRTY":
		return MergeConflicts, nil
	case s == "BEHIND":
		return MergeBehind, nil
	case s == "BLOCKED":
		return MergeBlocked, blocked(p, ci)
	case s == "CLEAN" || s == "HAS_HOOKS" || s == "UNSTABLE":
		return MergeReady, nil
	}
	return MergeUnknown, nil
}

func blocked(p github.InboxPR, ci string) *Blocked {
	b := &Blocked{By: []github.Person{}}
	switch {
	case p.ReviewDecision == "CHANGES_REQUESTED":
		b.Reason = BlockedChangesRequested
		for _, r := range p.Opinionated {
			if r.State == "CHANGES_REQUESTED" {
				b.By = append(b.By, r.By)
			}
		}
	case ci == CIFailed:
		b.Reason = BlockedChecksFailing
	case p.ReviewDecision == "REVIEW_REQUIRED":
		b.Reason = BlockedApprovalRequired
	case ci == CIRunning:
		b.Reason = BlockedChecksRunning
	default:
		b.Reason = BlockedOther
	}
	return b
}

// latestActivity is the latest submitted review, comment or commit on p by
// anyone but the viewer, with its time; nil when there is none.
func latestActivity(p github.InboxPR, viewer string) (*Activity, time.Time) {
	var latest *github.Event
	for i, e := range p.Timeline {
		if e.At.IsZero() || e.By.Login == viewer {
			continue
		}
		if latest == nil || e.At.After(latest.At) {
			latest = &p.Timeline[i]
		}
	}
	if latest == nil {
		return nil, time.Time{}
	}
	kind := ActivityCommitted
	switch {
	case latest.Kind == github.EventComment:
		kind = ActivityCommented
	case latest.Kind == github.EventReview:
		kind = map[string]string{"APPROVED": ActivityApproved, "CHANGES_REQUESTED": ActivityChangesRequested, "COMMENTED": ActivityCommented}[latest.State]
		if kind == "" {
			kind = ActivityReviewed
		}
	}
	return &Activity{Kind: kind, By: latest.By, At: stamp(latest.At)}, latest.At
}
