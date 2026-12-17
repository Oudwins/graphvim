package inbox

import (
	"reflect"
	"testing"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
)

// The viewer of every test, and the people around them.
const me = "rin"

var (
	t0   = time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC)
	kai  = github.Person{Login: "kai", Name: "Kai Lund"}
	mira = github.Person{Login: "mira"}
	rin  = github.Person{Login: me, Name: "Rin Abe"}
)

func at(min int) time.Time { return t0.Add(time.Duration(min) * time.Minute) }

func review(by github.Person, state string, min int) github.Review {
	return github.Review{By: by, State: state, At: at(min)}
}

// pr is an open PR in acme/api by author, with nothing on it.
func pr(number int, author github.Person) github.InboxPR {
	return github.InboxPR{
		Owner: "acme", Repo: "api", Number: number, Title: "Add retry budget",
		URL: "https://github.com/acme/api/pull/1", BaseRefName: "main",
		UpdatedAt: at(0), Author: author,
		Requests: []github.ReviewRequest{}, Latest: []github.Review{}, Opinionated: []github.Review{}, Timeline: []github.Event{},
		Mergeable: "MERGEABLE", MergeStateStatus: "CLEAN",
	}
}

func TestGroups(t *testing.T) {
	asked := func(p github.InboxPR, login string) github.InboxPR {
		p.Requests = append(p.Requests, github.ReviewRequest{Login: login})
		return p
	}
	reviewed := func(p github.InboxPR, rs ...github.Review) github.InboxPR {
		for _, r := range rs {
			p.Latest = append(p.Latest, r)
			if r.State == "APPROVED" || r.State == "CHANGES_REQUESTED" {
				p.Opinionated = append(p.Opinionated, r)
			}
		}
		return p
	}
	viaTeam := asked(pr(1, kai), "")
	viaTeam.Requests[0] = github.ReviewRequest{Team: true, Login: "acme/web", Name: "Web"}
	viaTeam.ReviewRequested = true
	// Approved, then a plain comment: GitHub's latest review is the comment,
	// its latest opinionated one the approval.
	approvedThenCommented := reviewed(pr(1, kai), review(rin, "APPROVED", 1))
	approvedThenCommented.Latest[0] = review(rin, "COMMENTED", 2)
	// A dismissed approval: GitHub lists the review as DISMISSED.
	dismissed := pr(1, kai)
	dismissed.Latest = []github.Review{review(rin, "DISMISSED", 1)}
	dismissed.Opinionated = []github.Review{review(rin, "DISMISSED", 1)}
	// Asked again after requesting changes: the request comes first.
	reRequested := asked(reviewed(pr(1, kai), review(rin, "CHANGES_REQUESTED", 1)), me)
	// Reviewed, then asked again through a team of the viewer.
	teamAfterReview := reviewed(viaTeam, review(rin, "COMMENTED", 1))
	// Only review bots reviewed or were asked.
	bot := github.Review{By: github.Person{Login: "cursor"}, State: "COMMENTED", At: at(1), Bot: true}
	botReviewed := reviewed(asked(pr(1, rin), "kai"), bot)
	botAsked := pr(1, rin)
	botAsked.Requests = []github.ReviewRequest{{Login: "claude", Bot: true}}
	// Approved, but the search still says asked: it lags, and a page read
	// keeps its flag. No request is pending.
	staleSearch := reviewed(pr(1, kai), review(rin, "APPROVED", 1))
	staleSearch.ReviewRequested = true
	for _, c := range []struct {
		name string
		pr   github.InboxPR
		want string
	}{
		{"mine, nobody asked, no review", pr(1, rin), "attention"},
		{"mine, a reviewer asked, no review yet", asked(pr(1, rin), "kai"), ""},
		{"mine, approved", reviewed(asked(pr(1, rin), "mira"), review(kai, "APPROVED", 1)), "attention"},
		{"mine, changes requested", reviewed(pr(1, rin), review(kai, "CHANGES_REQUESTED", 1)), "attention"},
		{"mine, commented, asked again", asked(reviewed(pr(1, rin), review(kai, "COMMENTED", 1)), "kai"), ""},
		{"mine, one asked again, another commented", asked(reviewed(pr(1, rin), review(kai, "COMMENTED", 1), review(mira, "COMMENTED", 1)), "kai"), "attention"},
		{"mine, only a bot reviewed, a reviewer asked", botReviewed, ""},
		{"mine, only a bot asked", botAsked, "attention"},
		{"mine, only my own comment, a reviewer asked", reviewed(asked(pr(1, rin), "kai"), review(rin, "COMMENTED", 1)), ""},
		{"theirs, asked directly", asked(pr(1, kai), me), "requested"},
		{"theirs, asked through a team", viaTeam, "requested"},
		{"theirs, reviewed, asked again through a team", teamAfterReview, "requested"},
		{"theirs, asked again after changes requested", reRequested, "requested"},
		{"theirs, changes requested", reviewed(pr(1, kai), review(rin, "CHANGES_REQUESTED", 1)), "author"},
		{"theirs, only commented", reviewed(pr(1, kai), review(rin, "COMMENTED", 1)), "author"},
		{"theirs, approval dismissed", dismissed, "author"},
		{"theirs, approved", reviewed(pr(1, kai), review(rin, "APPROVED", 1)), "approved"},
		{"theirs, approved then commented", approvedThenCommented, "approved"},
		{"theirs, approved, search still says asked", staleSearch, "approved"},
		{"theirs, someone else asked", asked(pr(1, kai), "mira"), ""},
	} {
		if got := build(c.pr, me, DocNone, DefaultConfig).pr.Group; got != c.want {
			t.Errorf("%s: group %q, want %q", c.name, got, c.want)
		}
	}
}

func TestReviewers(t *testing.T) {
	p := pr(1, kai)
	p.Latest = []github.Review{review(mira, "COMMENTED", 3), review(rin, "COMMENTED", 2), review(kai, "COMMENTED", 1)}
	p.Opinionated = []github.Review{review(mira, "APPROVED", 1), review(rin, "CHANGES_REQUESTED", 1)}
	p.Requests = []github.ReviewRequest{{Login: me}, {Team: true, Login: "acme/web", Name: "Web"}, {Login: "noor", Name: "Noor H"}}
	want := []github.Reviewer{
		{Kind: "user", Login: "mira", State: github.ReviewApproved},
		{Kind: "user", Login: me, Name: "Rin Abe", State: github.ReviewRequested},
		{Kind: "team", Login: "acme/web", Name: "Web", State: github.ReviewRequested},
		{Kind: "user", Login: "noor", Name: "Noor H", State: github.ReviewRequested},
	}
	if got := build(p, me, DocNone, DefaultConfig).pr.Reviewers; !reflect.DeepEqual(got, want) {
		t.Fatalf("reviewers:\n%+v\nwant (the author's own comment left out):\n%+v", got, want)
	}
	p = pr(1, kai)
	p.Latest = []github.Review{review(mira, "DISMISSED", 1), review(rin, "COMMENTED", 1)}
	want = []github.Reviewer{{Kind: "user", Login: "mira", State: github.ReviewCommented}, {Kind: "user", Login: me, Name: "Rin Abe", State: github.ReviewCommented}}
	if got := build(p, me, DocNone, DefaultConfig).pr.Reviewers; !reflect.DeepEqual(got, want) {
		t.Fatalf("dismissed and commented: %+v", got)
	}
	// A review bot's review or review request is left out.
	p = pr(1, kai)
	bot := github.Review{By: github.Person{Login: "cursor"}, State: "COMMENTED", At: at(2), Bot: true}
	p.Latest = []github.Review{bot, review(mira, "COMMENTED", 1)}
	p.Opinionated = []github.Review{bot}
	p.Requests = []github.ReviewRequest{{Login: "claude", Bot: true}}
	want = []github.Reviewer{{Kind: "user", Login: "mira", State: github.ReviewCommented}}
	if got := build(p, me, DocNone, DefaultConfig).pr.Reviewers; !reflect.DeepEqual(got, want) {
		t.Fatalf("bots: %+v", got)
	}
}

func TestCI(t *testing.T) {
	for rollup, want := range map[string]string{
		"SUCCESS": github.CIPassed, "FAILURE": github.CIFailed, "ERROR": github.CIFailed,
		"PENDING": github.CIRunning, "EXPECTED": github.CIRunning, "": github.CINone,
	} {
		p := pr(1, kai)
		p.Checks = rollup
		if got := build(p, me, DocNone, DefaultConfig).pr.CI; got != want {
			t.Errorf("rollup %q: ci %q, want %q", rollup, got, want)
		}
	}
}

func TestMerge(t *testing.T) {
	for _, c := range []struct {
		name, mergeable, status string
		draft                   bool
		want                    string
	}{
		{"clean", "MERGEABLE", "CLEAN", false, github.MergeReady},
		{"hooks", "MERGEABLE", "HAS_HOOKS", false, github.MergeReady},
		{"unstable", "MERGEABLE", "UNSTABLE", false, github.MergeReady},
		{"behind", "MERGEABLE", "BEHIND", false, github.MergeBehind},
		{"dirty", "CONFLICTING", "DIRTY", false, github.MergeConflicts},
		{"conflicting, status not worked out", "CONFLICTING", "UNKNOWN", false, github.MergeConflicts},
		{"blocked", "MERGEABLE", "BLOCKED", false, github.MergeBlocked},
		{"draft", "MERGEABLE", "DRAFT", true, github.MergeDraft},
		{"draft with conflicts", "CONFLICTING", "DIRTY", true, github.MergeDraft},
		{"not worked out", "UNKNOWN", "UNKNOWN", false, github.MergeUnknown},
	} {
		p := pr(1, kai)
		p.Mergeable, p.MergeStateStatus, p.IsDraft = c.mergeable, c.status, c.draft
		got := build(p, me, DocNone, DefaultConfig).pr
		if got.Merge != c.want || (got.Blocked != nil) != (c.want == github.MergeBlocked) {
			t.Errorf("%s: merge %q, blocked %+v, want %q", c.name, got.Merge, got.Blocked, c.want)
		}
	}
}

func TestBlockedReasons(t *testing.T) {
	for _, c := range []struct {
		name, decision, checks string
		want                   github.Blocked
	}{
		{"changes requested comes first", "CHANGES_REQUESTED", "FAILURE", github.Blocked{Reason: github.BlockedChangesRequested, By: []github.Person{kai}}},
		{"checks failing", "REVIEW_REQUIRED", "FAILURE", github.Blocked{Reason: github.BlockedChecksFailing, By: []github.Person{}}},
		{"approval required", "REVIEW_REQUIRED", "PENDING", github.Blocked{Reason: github.BlockedApprovalRequired, By: []github.Person{}}},
		{"checks running", "APPROVED", "PENDING", github.Blocked{Reason: github.BlockedChecksRunning, By: []github.Person{}}},
		{"no reviews needed, checks running", "", "PENDING", github.Blocked{Reason: github.BlockedChecksRunning, By: []github.Person{}}},
		{"other", "APPROVED", "SUCCESS", github.Blocked{Reason: github.BlockedOther, By: []github.Person{}}},
	} {
		p := pr(1, rin)
		p.MergeStateStatus, p.ReviewDecision, p.Checks = "BLOCKED", c.decision, c.checks
		p.Opinionated = []github.Review{review(mira, "APPROVED", 1), review(kai, "CHANGES_REQUESTED", 2)}
		got := build(p, me, DocNone, DefaultConfig).pr.Blocked
		if got == nil || !reflect.DeepEqual(*got, c.want) {
			t.Errorf("%s: blocked %+v, want %+v", c.name, got, c.want)
		}
	}
}

func TestActivity(t *testing.T) {
	p := pr(1, kai)
	p.Timeline = []github.Event{
		{Kind: github.EventCommit, By: kai, At: at(1)},
		{Kind: github.EventReview, By: mira, State: "APPROVED", At: at(5)},
		{Kind: github.EventComment, By: rin, At: at(9)},                        // the viewer's own
		{Kind: github.EventReview, By: kai, State: "PENDING", At: time.Time{}}, // not submitted
	}
	got := build(p, me, DocNone, DefaultConfig)
	if want := (Activity{Kind: ActivityApproved, By: mira, At: "2026-03-02T09:05:00Z"}); got.pr.Activity == nil || *got.pr.Activity != want || !got.activityAt.Equal(at(5)) {
		t.Fatalf("activity %+v at %v, want %+v", got.pr.Activity, got.activityAt, want)
	}
	for _, c := range []struct {
		event github.Event
		want  string
	}{
		{github.Event{Kind: github.EventCommit, By: github.Person{Name: "someone"}}, ActivityCommitted},
		{github.Event{Kind: github.EventComment, By: kai}, ActivityCommented},
		{github.Event{Kind: github.EventReview, By: kai, State: "COMMENTED"}, ActivityCommented},
		{github.Event{Kind: github.EventReview, By: kai, State: "CHANGES_REQUESTED"}, ActivityChangesRequested},
		{github.Event{Kind: github.EventReview, By: kai, State: "DISMISSED"}, ActivityReviewed},
	} {
		c.event.At = at(20)
		p.Timeline = append(p.Timeline[:4:4], c.event)
		if got := build(p, me, DocNone, DefaultConfig).pr.Activity; got == nil || got.Kind != c.want || got.By != c.event.By {
			t.Errorf("%+v: activity %+v, want %s", c.event, got, c.want)
		}
	}
	p.Timeline = []github.Event{{Kind: github.EventComment, By: rin, At: at(1)}}
	if got := build(p, me, DocNone, DefaultConfig).pr.Activity; got != nil {
		t.Fatalf("only the viewer's activity: %+v", got)
	}
}

// A PR's place in its GitHub stack is passed on as GitHub gave it; a PR in
// no stack has none.
func TestStack(t *testing.T) {
	p := pr(43, rin)
	if got := build(p, me, DocNone, DefaultConfig).pr.Stack; got != nil {
		t.Fatalf("stack of a PR in none: %+v", got)
	}
	p.Stack = &github.InboxStack{Number: 7, Position: 3, Size: 5, Merged: 1}
	if got := build(p, me, DocNone, DefaultConfig).pr.Stack; !reflect.DeepEqual(got, p.Stack) {
		t.Fatalf("stack = %+v", got)
	}
}
