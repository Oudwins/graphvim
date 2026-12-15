// Package inbox is the home page's view of the viewer's open PRs: the
// section a PR is placed in (config.go), its reviewers, CI, merge and review doc state and
// the latest activity by someone else (this file), and the snoozes, "looked
// at" times and wake marks the daemon keeps for it on disk, over the last
// read of GitHub, kept on disk too and read again in the background once it
// is a minute old (service.go).
package inbox

import (
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// Inbox is the body of GET /api/inbox. Groups are the config's sections
// (see Config), always all of them and in its order; a snoozed PR is in
// Snoozed instead of its group. ConfigError says why the config file's
// "inbox" setting was not used: the default sections then show, of every
// repository. FetchedAt is when GitHub was
// read. Truncated is set when GitHub had more PRs than were read (see
// github.InboxPages). Failure is set when the last read of GitHub failed:
// the rest is then the last good read's. Revalidating is set when a read of
// GitHub runs in the background: GET /api/inbox?fresh=1 waits for it and
// answers with its result, and GET /api/inbox/events pushes it. Version
// orders the inboxes a daemon answers and pushes: one with a higher version
// is newer, and two with the same show the same read of GitHub. It starts
// from the clock when the daemon starts, so it grows across restarts too.
type Inbox struct {
	Version      int64         `json:"version"`
	Viewer       github.Person `json:"viewer"`
	Groups       []Group       `json:"groups"`
	Snoozed      []PR          `json:"snoozed"`
	FetchedAt    string        `json:"fetchedAt"`
	Truncated    bool          `json:"truncated"`
	Failure      string        `json:"failure,omitempty"`
	Revalidating bool          `json:"revalidating"`
	ConfigError  string        `json:"configError,omitempty"`
	// Refused are the last closes and reopens GitHub refused, oldest first,
	// each already taken back (see Service.Refused), for the page to say.
	Refused []Refusal `json:"refused,omitempty"`
}

// Refusal is a close or reopen GitHub refused: the outbox entry ID, the PR,
// the write's kind ("close" or "reopen") and GitHub's message.
type Refusal struct {
	ID    string   `json:"id"`
	PR    paths.PR `json:"pr"`
	Kind  string   `json:"kind"`
	Error string   `json:"error"`
}

// Group is one section's PRs: woken PRs first, then the most recently
// updated. ID, Name and Description are the section's (see Section).
type Group struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	PRs         []PR   `json:"prs"`
}

// PR is one PR in the inbox. Key addresses it (see paths.PR); Owner and Repo
// are GitHub's spelling. Times are RFC 3339. Blocked is set exactly when Merge
// is "blocked". Activity is the latest review, comment or commit by someone
// other than the viewer, null when there is none among the last GitHub
// lists. New is set when that activity is later than the viewer last looked
// at the PR in graphvim, or when they never did. Group is the id of the
// section the PR is in, or returns to when snoozed. Snooze is null when the
// PR is not snoozed; Woke is set when a snooze ended on its own, until the PR is next looked at.
// ViewerCanClose is GitHub's word on whether the viewer may close the PR.
// Stack is where the PR sits in its GitHub stack, null when it is in none.
type PR struct {
	Key            paths.PR           `json:"key"`
	Owner          string             `json:"owner"`
	Repo           string             `json:"repo"`
	Number         int                `json:"number"`
	Title          string             `json:"title"`
	URL            string             `json:"url"`
	BaseRefName    string             `json:"baseRefName"`
	IsDraft        bool               `json:"isDraft"`
	Additions      int                `json:"additions"`
	Deletions      int                `json:"deletions"`
	Author         github.Person      `json:"author"`
	Reviewers      []github.Reviewer  `json:"reviewers"`
	CI             string             `json:"ci"`
	Merge          string             `json:"merge"`
	Blocked        *github.Blocked    `json:"blocked"`
	Doc            string             `json:"doc"`
	Activity       *Activity          `json:"activity"`
	UpdatedAt      string             `json:"updatedAt"`
	New            bool               `json:"new"`
	Group          string             `json:"group"`
	Snooze         *Snooze            `json:"snooze"`
	Woke           *Woke              `json:"woke"`
	ViewerCanClose bool               `json:"viewerCanClose"`
	Stack          *github.InboxStack `json:"stack"`
}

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

// build applies every rule to p, read by viewer, with its review doc state
// and the sections of c.
func build(p github.InboxPR, viewer, doc string, c Config) view {
	out := PR{
		Key:   paths.NewPR(p.Owner, p.Repo, p.Number),
		Owner: p.Owner, Repo: p.Repo, Number: p.Number,
		Title: p.Title, URL: p.URL, BaseRefName: p.BaseRefName, IsDraft: p.IsDraft,
		Additions: p.Additions, Deletions: p.Deletions,
		Author:    p.Author,
		Reviewers: p.Reviewers(),
		CI:        github.CI(p.Checks),
		Doc:       doc,
		UpdatedAt: stamp(p.UpdatedAt),

		ViewerCanClose: p.ViewerCanClose,
		Stack:          p.Stack,
	}
	out.Group = c.group(p, viewer, out.Reviewers)
	out.Merge, out.Blocked = p.Merge(out.CI)
	activity, at := latestActivity(p, viewer)
	out.Activity = activity
	return view{pr: out, activityAt: at}
}

func stamp(t time.Time) string {
	return t.UTC().Format(time.RFC3339)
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
