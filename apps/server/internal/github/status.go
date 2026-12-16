package github

import (
	"errors"
	"slices"
)

// Where a PR's reviews, checks and merge stand, from what GitHub reports of
// it (an InboxPR): the inbox's rows and the PR page's header both show them.

// Status is where a PR stands on GitHub, part of its Info. State is
// GitHub's: OPEN, MERGED or CLOSED; MergedAt and ClosedAt (RFC 3339) and
// MergeCommit are left out until it is merged or closed. Reviewers, CI,
// Merge and Blocked (left out unless blocked) are where its reviews, checks
// and merge stand, as the inbox's rows show them.
type Status struct {
	State       string     `json:"state"`
	IsDraft     bool       `json:"isDraft"`
	MergedAt    *string    `json:"mergedAt,omitempty"`
	ClosedAt    *string    `json:"closedAt,omitempty"`
	MergeCommit *string    `json:"mergeCommit,omitempty"`
	Reviewers   []Reviewer `json:"reviewers"`
	CI          string     `json:"ci"`
	Merge       string     `json:"merge"`
	Blocked     *Blocked   `json:"blocked,omitempty"`
}

// statusSelection reads a Status, into a statusNode: the PR read a second
// time under the alias status, with the inbox's fields, so a query using it
// ends with inboxFields.
const statusSelection = `status: pullRequest(number: $number) { ...inboxPR state mergedAt closedAt mergeCommit { oid } }`

type statusNode struct {
	inboxNode
	State       string  `json:"state"`
	MergedAt    *string `json:"mergedAt"`
	ClosedAt    *string `json:"closedAt"`
	MergeCommit *struct {
		Oid string `json:"oid"`
	} `json:"mergeCommit"`
}

// status returns n as a Status, and as the inbox's row of the PR (with no
// ID nor ReviewRequested, which only the inbox's search tells), rejecting a
// missing one and a merge commit that is not an object id.
func (n *statusNode) status() (Status, InboxPR, error) {
	if n == nil {
		return Status{}, InboxPR{}, errors.New("GitHub sent no status for the pull request")
	}
	p, err := n.pr()
	if err != nil {
		return Status{}, InboxPR{}, err
	}
	s := p.Status()
	s.State, s.MergedAt, s.ClosedAt = n.State, n.MergedAt, n.ClosedAt
	if n.MergeCommit != nil {
		if err := checkOids(n.MergeCommit.Oid); err != nil {
			return Status{}, InboxPR{}, err
		}
		s.MergeCommit = &n.MergeCommit.Oid
	}
	return s, p, nil
}

// Status is p's Status as an open PR: the inbox lists only open PRs.
func (p InboxPR) Status() Status {
	s := Status{State: "OPEN", IsDraft: p.IsDraft, Reviewers: p.Reviewers(), CI: CI(p.Checks)}
	s.Merge, s.Blocked = p.Merge(s.CI)
	return s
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
	Reason string   `json:"reason"`
	By     []Person `json:"by"`
}

const (
	BlockedChangesRequested = "changes_requested"
	BlockedChecksFailing    = "checks_failing"
	BlockedApprovalRequired = "approval_required"
	BlockedChecksRunning    = "checks_running"
	BlockedOther            = "other"
)

// Standing is where login's review of p stands, as a Reviewer state, or ""
// when they have not reviewed: GitHub's latest opinionated review (an
// approval or change request, which a later plain comment does not undo),
// else commented. A latest review that was dismissed leaves no verdict.
func (p InboxPR) Standing(login string) string {
	i := slices.IndexFunc(p.Latest, func(r Review) bool { return r.By.Login == login })
	if i >= 0 && p.Latest[i].State == "DISMISSED" {
		return ReviewCommented
	}
	if j := slices.IndexFunc(p.Opinionated, func(r Review) bool { return r.By.Login == login }); j >= 0 {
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

// Reviewers lists everyone but the author who reviewed p, then everyone asked
// to review; a person asked again after reviewing is "requested".
func (p InboxPR) Reviewers() []Reviewer {
	out := []Reviewer{}
	for _, r := range slices.Concat(p.Latest, p.Opinionated) {
		login := r.By.Login
		// Review bots comment on every PR, so they would crowd out the people.
		if r.Bot || login == "" || login == p.Author.Login || slices.ContainsFunc(out, func(x Reviewer) bool { return x.Login == login }) {
			continue
		}
		out = append(out, Reviewer{Kind: "user", Login: login, Name: r.By.Name, State: p.Standing(login)})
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

// CI is a status check rollup as a CI state.
func CI(rollup string) string {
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

// Merge is p's merge state from what GitHub reports (isDraft, mergeable,
// mergeStateStatus) and, when blocked, why (from reviewDecision and ci).
func (p InboxPR) Merge(ci string) (string, *Blocked) {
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

func blocked(p InboxPR, ci string) *Blocked {
	b := &Blocked{By: []Person{}}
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
