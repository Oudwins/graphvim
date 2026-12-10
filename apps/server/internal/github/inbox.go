package github

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
)

// Person is a GitHub account. Name is the display name, empty when the user
// set none, and for bots and apps; Login is empty for a deleted account, and
// for a commit whose author email belongs to no account (Name is then the
// commit's author name).
type Person struct {
	Login string `json:"login"`
	Name  string `json:"name,omitempty"`
}

// Inbox is what GitHub says of the viewer's open PRs (see FetchInbox).
// Truncated is set when a search had more PRs than were read.
type Inbox struct {
	Viewer    Person
	PRs       []InboxPR
	Truncated bool
}

// InboxPR is one open PR as GitHub reports it, with GitHub's enum values.
// ReviewRequested is set when a review is requested from the viewer,
// directly or through a team: GitHub's review-requested:@me search returned
// it. Requests are the pending review requests (asked, and not reviewed
// since); Latest is each reviewer's latest submitted review and Opinionated
// their latest approval or change request (GitHub's latestReviews and
// latestOpinionatedReviews). Checks is the status check rollup of the latest
// commit, empty with no checks. Stack is where it sits in its GitHub stack,
// nil when it is in none. Timeline is the last reviews, comments and
// commits, oldest first. HeadRefOid is the head commit, which the inbox
// compares to a PR's stored one to tell whether to prepare it again; it is
// never given to git. ID is the PR's node id, which SetClosed takes;
// ViewerCanClose is GitHub's viewerCanClose: whether the viewer may close it.
type InboxPR struct {
	ID               string
	ViewerCanClose   bool
	Owner            string
	Repo             string
	Number           int
	Title            string
	URL              string
	BaseRefName      string
	HeadRefOid       string
	IsDraft          bool
	Additions        int
	Deletions        int
	UpdatedAt        time.Time
	Author           Person
	ReviewRequested  bool
	Requests         []ReviewRequest
	Latest           []Review
	Opinionated      []Review
	ReviewDecision   string
	Mergeable        string
	MergeStateStatus string
	Checks           string
	Stack            *InboxStack
	Timeline         []Event
}

// InboxStack is where a PR sits in its GitHub stack: the stack's number in
// its repository, the PR's position (1 is on the stack's base branch), how
// many PRs the stack has and how many of them are merged.
type InboxStack struct {
	Number   int `json:"number"`
	Position int `json:"position"`
	Size     int `json:"size"`
	Merged   int `json:"merged"`
}

// ReviewRequest is a person or, with Team set, a team asked to review. A
// team's Login is org/slug.
type ReviewRequest struct {
	Team  bool
	Login string
	Name  string
	// A GitHub App, such as a review bot, rather than a person or team.
	Bot bool
}

// Review is one submitted review: its state (APPROVED, CHANGES_REQUESTED,
// COMMENTED, DISMISSED) and when it was submitted.
type Review struct {
	By    Person
	State string
	At    time.Time
	// Submitted by a GitHub App, such as a review bot, rather than a person.
	Bot bool
}

// Event kinds in InboxPR.Timeline. A review carries its state.
const (
	EventReview  = "review"
	EventComment = "comment"
	EventCommit  = "commit"
)

// Event is one review, comment or commit on a PR. At is when a review was
// submitted, a comment written or a commit committed; it is zero for a
// review still pending.
type Event struct {
	Kind  string
	By    Person
	State string
	At    time.Time
}

// inboxSearches are the searches FetchInbox runs, each under its alias. The
// grouping rules (see the inbox package) decide where a PR goes; these only
// gather every PR a group can hold.
var inboxSearches = []struct{ alias, query string }{
	{"authored", "is:pr is:open archived:false sort:updated-desc author:@me"},
	{"requested", "is:pr is:open archived:false sort:updated-desc review-requested:@me"},
	{"reviewed", "is:pr is:open archived:false sort:updated-desc reviewed-by:@me -author:@me"},
}

const (
	// InboxPage is how many PRs one search reads per call.
	InboxPage = 100
	// InboxPages is how many pages of one search are read at most, so a
	// search reads up to InboxPage*InboxPages PRs, the most recently updated.
	InboxPages = 2
	// InboxBatch is how many PRs one call reads the fields of. GitHub gives a
	// GraphQL call about ten seconds: measured on a real account, 20 PRs took
	// 4.3 s and 47 ran out of time, mergeStateStatus costing most.
	InboxBatch = 20
	// inboxParallel is how many of those calls run at once.
	inboxParallel = 4
)

// inboxFields reads an InboxPR, into an inboxNode.
var inboxFields = `fragment inboxPR on PullRequest {
  number title url isDraft additions deletions updatedAt baseRefName headRefOid closed viewerCanClose
  repository { name owner { login } }
  author { login ... on User { name } }
  mergeable mergeStateStatus reviewDecision
  reviewRequests(first: 20) { nodes { requestedReviewer {
    __typename ... on User { login name } ... on Bot { login } ... on Mannequin { login }
    ... on Team { slug name organization { login } } } } }
  latestReviews(first: 50) { nodes { state submittedAt author { __typename login ... on User { name } } } }
  latestOpinionatedReviews(first: 50) { nodes { state submittedAt author { __typename login ... on User { name } } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  stackEntry { position }
  stack { number size entries(first: ` + fmt.Sprint(MaxStack) + `) { nodes { pullRequest { state } } } }
  timelineItems(last: 30, itemTypes: [PULL_REQUEST_COMMIT, PULL_REQUEST_REVIEW, ISSUE_COMMENT]) { nodes {
    __typename
    ... on PullRequestCommit { commit { committedDate author { name user { login name } } } }
    ... on PullRequestReview { state submittedAt author { login ... on User { name } } }
    ... on IssueComment { createdAt author { login ... on User { name } } } } }
}`

type actor struct {
	Typename string `json:"__typename"`
	Login    string `json:"login"`
	Name     string `json:"name"`
}

func (a *actor) person() Person {
	if a == nil {
		return Person{}
	}
	return Person{Login: a.Login, Name: a.Name}
}

type reviewNode struct {
	State       string    `json:"state"`
	SubmittedAt time.Time `json:"submittedAt"`
	Author      *actor    `json:"author"`
}

func reviews(nodes []reviewNode) []Review {
	out := []Review{}
	for _, n := range nodes {
		out = append(out, Review{By: n.Author.person(), State: n.State, At: n.SubmittedAt, Bot: n.Author != nil && n.Author.Typename == "Bot"})
	}
	return out
}

type inboxNode struct {
	Number      int       `json:"number"`
	Title       string    `json:"title"`
	URL         string    `json:"url"`
	IsDraft     bool      `json:"isDraft"`
	Additions   int       `json:"additions"`
	Deletions   int       `json:"deletions"`
	UpdatedAt   time.Time `json:"updatedAt"`
	BaseRefName string    `json:"baseRefName"`
	HeadRefOid  string    `json:"headRefOid"`
	// A PR the search still lists for a while after it was closed or merged.
	Closed         bool `json:"closed"`
	ViewerCanClose bool `json:"viewerCanClose"`
	Repository     struct {
		Name  string `json:"name"`
		Owner struct {
			Login string `json:"login"`
		} `json:"owner"`
	} `json:"repository"`
	Author           *actor `json:"author"`
	Mergeable        string `json:"mergeable"`
	MergeStateStatus string `json:"mergeStateStatus"`
	ReviewDecision   string `json:"reviewDecision"`
	ReviewRequests   struct {
		Nodes []struct {
			RequestedReviewer *struct {
				Typename     string `json:"__typename"`
				Login        string `json:"login"`
				Name         string `json:"name"`
				Slug         string `json:"slug"`
				Organization *struct {
					Login string `json:"login"`
				} `json:"organization"`
			} `json:"requestedReviewer"`
		} `json:"nodes"`
	} `json:"reviewRequests"`
	LatestReviews struct {
		Nodes []reviewNode `json:"nodes"`
	} `json:"latestReviews"`
	LatestOpinionatedReviews struct {
		Nodes []reviewNode `json:"nodes"`
	} `json:"latestOpinionatedReviews"`
	Commits struct {
		Nodes []struct {
			Commit struct {
				StatusCheckRollup *struct {
					State string `json:"state"`
				} `json:"statusCheckRollup"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"commits"`
	StackEntry *struct {
		Position int `json:"position"`
	} `json:"stackEntry"`
	Stack *struct {
		Number  int `json:"number"`
		Size    int `json:"size"`
		Entries struct {
			Nodes []struct {
				PullRequest *struct {
					State string `json:"state"`
				} `json:"pullRequest"`
			} `json:"nodes"`
		} `json:"entries"`
	} `json:"stack"`
	TimelineItems struct {
		Nodes []struct {
			Typename    string    `json:"__typename"`
			State       string    `json:"state"`
			SubmittedAt time.Time `json:"submittedAt"`
			CreatedAt   time.Time `json:"createdAt"`
			Author      *actor    `json:"author"`
			Commit      struct {
				CommittedDate time.Time `json:"committedDate"`
				Author        *struct {
					Name string `json:"name"`
					User *actor `json:"user"`
				} `json:"author"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"timelineItems"`
}

// pr returns n as an InboxPR, rejecting names and a URL that could not be
// GitHub's: the page builds links from them.
func (n inboxNode) pr() (InboxPR, error) {
	owner, repo := n.Repository.Owner.Login, n.Repository.Name
	if err := checkNames(owner, repo); err != nil {
		return InboxPR{}, err
	}
	if !prURL.MatchString(n.URL) {
		return InboxPR{}, fmt.Errorf("GitHub sent pull request URL %q, which is not a github.com pull request URL", n.URL)
	}
	p := InboxPR{
		Owner: owner, Repo: repo, Number: n.Number, Title: n.Title, URL: n.URL,
		BaseRefName: n.BaseRefName, HeadRefOid: n.HeadRefOid, IsDraft: n.IsDraft, Additions: n.Additions, Deletions: n.Deletions,
		ViewerCanClose: n.ViewerCanClose,
		UpdatedAt:      n.UpdatedAt, Author: n.Author.person(),
		Requests:       []ReviewRequest{},
		Latest:         reviews(n.LatestReviews.Nodes),
		Opinionated:    reviews(n.LatestOpinionatedReviews.Nodes),
		ReviewDecision: n.ReviewDecision, Mergeable: n.Mergeable, MergeStateStatus: n.MergeStateStatus,
		Timeline: []Event{},
	}
	for _, r := range n.ReviewRequests.Nodes {
		switch who := r.RequestedReviewer; {
		case who == nil:
		case who.Organization != nil:
			p.Requests = append(p.Requests, ReviewRequest{Team: true, Login: who.Organization.Login + "/" + who.Slug, Name: who.Name})
		default:
			p.Requests = append(p.Requests, ReviewRequest{Login: who.Login, Name: who.Name, Bot: who.Typename == "Bot"})
		}
	}
	if c := n.Commits.Nodes; len(c) > 0 && c[0].Commit.StatusCheckRollup != nil {
		p.Checks = c[0].Commit.StatusCheckRollup.State
	}
	if s := n.Stack; s != nil && n.StackEntry != nil {
		p.Stack = &InboxStack{Number: s.Number, Position: n.StackEntry.Position, Size: s.Size}
		for _, e := range s.Entries.Nodes {
			if e.PullRequest != nil && e.PullRequest.State == "MERGED" {
				p.Stack.Merged++
			}
		}
	}
	for _, t := range n.TimelineItems.Nodes {
		switch t.Typename {
		case "PullRequestReview":
			p.Timeline = append(p.Timeline, Event{Kind: EventReview, By: t.Author.person(), State: t.State, At: t.SubmittedAt})
		case "IssueComment":
			p.Timeline = append(p.Timeline, Event{Kind: EventComment, By: t.Author.person(), At: t.CreatedAt})
		case "PullRequestCommit":
			var by Person
			if a := t.Commit.Author; a != nil {
				by = a.User.person()
				if by.Login == "" {
					by.Name = a.Name
				}
			}
			p.Timeline = append(p.Timeline, Event{Kind: EventCommit, By: by, At: t.Commit.CommittedDate})
		}
	}
	return p, nil
}

// searchQuery reads the viewer and one page of the ids of each search in
// searches (by index into inboxSearches), each under its alias with its
// query in $q<i> and its cursor in $a<i>.
func searchQuery(searches []int) string {
	var params, fields []string
	for _, i := range searches {
		params = append(params, fmt.Sprintf("$q%d: String!, $a%d: String", i, i))
		fields = append(fields, fmt.Sprintf(`  %s: search(query: $q%d, type: ISSUE, first: %d, after: $a%d) {
    pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { id } }
  }`, inboxSearches[i].alias, i, InboxPage, i))
	}
	return "query(" + strings.Join(params, ", ") + ") {\n  viewer { login name }\n" + strings.Join(fields, "\n") + "\n}"
}

// nodesQuery reads the PRs of the ids in $ids.
var nodesQuery = "query($ids: [ID!]!) { nodes(ids: $ids) { ...inboxPR } }\n" + inboxFields

// FetchInbox reads every open PR the viewer authored, is asked to review or
// has reviewed, in archived repositories excepted, and the viewer. One
// GraphQL call runs the three searches for the PRs' ids, and is repeated
// only for the searches with more than InboxPage results (up to InboxPages
// pages each); the PRs' fields are then read InboxBatch PRs a call, those
// calls in parallel, as GitHub runs out of time reading them all with the
// searches. A PR two searches return is read and listed once.
func FetchInbox(ctx context.Context) (Inbox, error) {
	return fetchInbox(ctx, GraphQL)
}

type pullID struct {
	ID string `json:"id"`
}

func fetchInbox(ctx context.Context, graphQL func(context.Context, string, map[string]any, any) error) (Inbox, error) {
	inbox := Inbox{PRs: []InboxPR{}}
	ids := []string{}
	requested := map[string]bool{}
	pending := []int{}
	cursor := map[int]any{}
	for i := range inboxSearches {
		pending = append(pending, i)
		cursor[i] = nil
	}
	for page := 1; len(pending) > 0; page++ {
		vars := map[string]any{}
		for _, i := range pending {
			vars[fmt.Sprintf("q%d", i)] = inboxSearches[i].query
			vars[fmt.Sprintf("a%d", i)] = cursor[i]
		}
		var res map[string]json.RawMessage
		if err := graphQL(ctx, searchQuery(pending), vars, &res); err != nil {
			return Inbox{}, err
		}
		var viewer actor
		if err := json.Unmarshal(res["viewer"], &viewer); err != nil {
			return Inbox{}, fmt.Errorf("%w: read viewer: %v", ErrUnavailable, err)
		}
		inbox.Viewer = viewer.person()
		next := []int{}
		for _, i := range pending {
			s := inboxSearches[i]
			var sp struct {
				PageInfo pageInfo `json:"pageInfo"`
				Nodes    []pullID `json:"nodes"`
			}
			if err := json.Unmarshal(res[s.alias], &sp); err != nil {
				return Inbox{}, fmt.Errorf("%w: read search %s: %v", ErrUnavailable, s.alias, err)
			}
			for _, n := range sp.Nodes {
				if n.ID == "" {
					continue // not a pull request
				}
				if err := checkNodeIDs(n.ID); err != nil {
					return Inbox{}, err
				}
				if !slices.Contains(ids, n.ID) {
					ids = append(ids, n.ID)
				}
				requested[n.ID] = requested[n.ID] || s.alias == "requested"
			}
			switch {
			case !sp.PageInfo.HasNextPage:
			case page == InboxPages:
				inbox.Truncated = true
			default:
				cursor[i] = sp.PageInfo.EndCursor
				next = append(next, i)
			}
		}
		pending = next
	}
	batches := slices.Collect(slices.Chunk(ids, InboxBatch))
	read := make([][]InboxPR, len(batches))
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	// The first failure cancels the other calls and is the one reported.
	var failed sync.Once
	var err error
	var wg sync.WaitGroup
	slots := make(chan struct{}, inboxParallel)
	for b, batch := range batches {
		wg.Add(1)
		go func() {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			prs, batchErr := readPRs(ctx, graphQL, batch, requested)
			if batchErr != nil {
				failed.Do(func() { err = batchErr; cancel() })
			}
			read[b] = prs
		}()
	}
	wg.Wait()
	if err != nil {
		return Inbox{}, err
	}
	inbox.PRs = slices.Concat(read...)
	return inbox, nil
}

// readPRs reads the PRs of ids, skipping any GitHub no longer has and any
// closed since the search (GitHub's search lags behind a close).
func readPRs(ctx context.Context, graphQL func(context.Context, string, map[string]any, any) error, ids []string, requested map[string]bool) ([]InboxPR, error) {
	var res struct {
		Nodes []*inboxNode `json:"nodes"`
	}
	if err := graphQL(ctx, nodesQuery, map[string]any{"ids": ids}, &res); err != nil {
		return nil, err
	}
	out := []InboxPR{}
	for i, n := range res.Nodes {
		if n == nil || n.Number == 0 || n.Closed {
			continue
		}
		p, err := n.pr()
		if err != nil {
			return nil, err
		}
		p.ID = ids[i]
		p.ReviewRequested = requested[ids[i]]
		out = append(out, p)
	}
	return out, nil
}
