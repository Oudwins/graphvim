// Package github wraps the gh CLI: GraphQL calls, the review-thread
// snapshot, every mutation the daemon issues, and the PR metadata fetch.
package github

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"

	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// PR identifies a pull request by its GitHub coordinates.
type PR = paths.PR

// Every failure of the gh calls that read a PR wraps one of these, so the
// API can tell a PR that does not exist from GitHub being unreachable.
var (
	// ErrNotFound: GitHub says the pull request or repository does not
	// exist (GitHub says the same of a private one gh cannot see).
	ErrNotFound = errors.New("GitHub says there is no such pull request or repository")
	// ErrUnavailable: gh could not reach GitHub, or GitHub refused.
	ErrUnavailable = errors.New("GitHub could not be reached or refused")
	// ErrRefused: GitHub answered the call with an error (a GraphQL error
	// other than NOT_FOUND or RATE_LIMITED), so sending it again changes
	// nothing. It comes wrapped with ErrUnavailable.
	ErrRefused = errors.New("GitHub refused")
)

var objectID = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

// checkOids rejects commit ids from GitHub that are not full hex object ids
// (SHA-1 or SHA-256), so no later code passing them to git as revisions
// needs to care.
func checkOids(oids ...string) error {
	for _, oid := range oids {
		if !objectID.MatchString(oid) {
			return fmt.Errorf("GitHub sent commit id %q, which is not a full hex object id", oid)
		}
	}
	return nil
}

// checkBranch rejects a base branch name from GitHub that git would not
// take as a branch (the rules of git check-ref-format), so
// refs/heads/<name> is always one plain ref as a fetch refspec: no ':'
// that names a destination, no '*' pattern.
func checkBranch(name string) error {
	bad := name == "" || name == "@" || strings.HasPrefix(name, "/") || strings.HasSuffix(name, "/") || strings.HasSuffix(name, ".") ||
		strings.Contains(name, "..") || strings.Contains(name, "@{") || strings.Contains(name, "//") ||
		strings.ContainsFunc(name, func(r rune) bool { return r < 0x20 || r == 0x7f || strings.ContainsRune(" ~^:?*[\\", r) })
	for _, part := range strings.Split(name, "/") {
		bad = bad || strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock")
	}
	if bad {
		return fmt.Errorf("GitHub sent base branch %q, which is not a valid branch name", name)
	}
	return nil
}

// ghFailed wraps a failed gh run with ErrNotFound when gh's message is
// GitHub's answer for a missing PR or repository (`gh pr view` and GraphQL
// say "Could not resolve to a PullRequest|Repository", `gh api` says
// "(HTTP 404)"), else with ErrUnavailable.
func ghFailed(err error, stderr []byte) error {
	msg := bytes.TrimSpace(stderr)
	kind := ErrUnavailable
	if bytes.Contains(msg, []byte("Could not resolve to a ")) || bytes.Contains(msg, []byte("(HTTP 404)")) {
		kind = ErrNotFound
	}
	if len(msg) == 0 {
		msg = []byte(err.Error())
	}
	return fmt.Errorf("%w: %s", kind, msg)
}

// GraphQL runs a GraphQL query through gh and decodes the data field into
// out. If out is nil, the response is discarded.
func GraphQL(ctx context.Context, query string, vars map[string]any, out any) error {
	body, err := json.Marshal(map[string]any{"query": query, "variables": vars})
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, "gh", "api", "graphql", "--input", "-")
	cmd.Stdin = bytes.NewReader(body)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdout, runErr := cmd.Output()
	var res struct {
		Data   json.RawMessage `json:"data"`
		Errors []struct {
			Type    string `json:"type"`
			Message string `json:"message"`
		} `json:"errors"`
	}
	json.Unmarshal(stdout, &res)
	if len(res.Errors) > 0 {
		switch res.Errors[0].Type {
		case "NOT_FOUND":
			return fmt.Errorf("%w: %s", ErrNotFound, res.Errors[0].Message)
		case "RATE_LIMITED":
			return fmt.Errorf("%w: %s", ErrUnavailable, res.Errors[0].Message)
		}
		return fmt.Errorf("%w: %w: %s", ErrUnavailable, ErrRefused, res.Errors[0].Message)
	}
	if runErr != nil {
		return ghFailed(runErr, stderr.Bytes())
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(res.Data, out)
}

// Snapshot is the per-PR state the daemon pushes to pages over SSE. Info
// (with the PR's stack and status) is not sent: pages read it from the PR's
// base, which the daemon updates when it changes (see prs.Stores.Refresh).
type Snapshot struct {
	Viewer          string   `json:"viewer"`
	HeadOid         string   `json:"headOid"`
	BaseRefName     string   `json:"baseRefName"`
	BaseRefOid      string   `json:"baseRefOid"`
	DiffHash        string   `json:"diffHash"`
	ViewerReview    string   `json:"viewerReview"`
	PendingReviewID string   `json:"pendingReviewId"`
	Threads         []Thread `json:"threads"`
	// Comments are the PR's conversation comments, outside any review,
	// oldest first.
	Comments []Comment `json:"comments"`
	Info     Info      `json:"-"`
	// Row is the PR as the inbox lists it, from the same read (see
	// statusNode.status).
	Row InboxPR `json:"-"`
}

// Stack is the GitHub stack a PR is in (GitHub's PullRequestStack), null
// when it is in none: the stack's number in its repository, the branch its
// PRs target, how many PRs it has, and its PRs by position, 1 being the one
// on that branch. Each entry is in
// GitHub's terms: State is OPEN, MERGED or CLOSED; ReviewDecision is
// APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED or "" (no review required);
// Checks is the status check rollup of its latest commit, "" with none.
type Stack struct {
	Number      int          `json:"number"`
	BaseRefName string       `json:"baseRefName"`
	Size        int          `json:"size"`
	Entries     []StackEntry `json:"entries"`
}

type StackEntry struct {
	Position       int    `json:"position"`
	Number         int    `json:"number"`
	Title          string `json:"title"`
	State          string `json:"state"`
	IsDraft        bool   `json:"isDraft"`
	ReviewDecision string `json:"reviewDecision"`
	Checks         string `json:"checks"`
}

// MaxStack is how many PRs of a stack are read; GitHub stacks are far
// smaller.
const MaxStack = 100

// stackSelection reads Stack on a pullRequest, into a stackNode. It is
// part of infoSelection.
var stackSelection = fmt.Sprintf(`stack { number baseRefName size entries(first: %d) { nodes { position pullRequest { number title state isDraft reviewDecision commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } } } }`, MaxStack)

type stackNode struct {
	Number      int    `json:"number"`
	BaseRefName string `json:"baseRefName"`
	Size        int    `json:"size"`
	Entries     struct {
		Nodes []struct {
			Position    int `json:"position"`
			PullRequest *struct {
				Number         int    `json:"number"`
				Title          string `json:"title"`
				State          string `json:"state"`
				IsDraft        bool   `json:"isDraft"`
				ReviewDecision string `json:"reviewDecision"`
				Commits        struct {
					Nodes []struct {
						Commit struct {
							StatusCheckRollup *struct {
								State string `json:"state"`
							} `json:"statusCheckRollup"`
						} `json:"commit"`
					} `json:"nodes"`
				} `json:"commits"`
			} `json:"pullRequest"`
		} `json:"nodes"`
	} `json:"entries"`
}

// stack returns n as a Stack, by position; an entry whose PR the viewer
// cannot see is left out.
func (n *stackNode) stack() *Stack {
	if n == nil {
		return nil
	}
	s := &Stack{Number: n.Number, BaseRefName: n.BaseRefName, Size: n.Size, Entries: []StackEntry{}}
	for _, e := range n.Entries.Nodes {
		p := e.PullRequest
		if p == nil {
			continue
		}
		entry := StackEntry{Position: e.Position, Number: p.Number, Title: p.Title, State: p.State, IsDraft: p.IsDraft, ReviewDecision: p.ReviewDecision}
		if c := p.Commits.Nodes; len(c) > 0 && c[0].Commit.StatusCheckRollup != nil {
			entry.Checks = c[0].Commit.StatusCheckRollup.State
		}
		s.Entries = append(s.Entries, entry)
	}
	slices.SortFunc(s.Entries, func(a, b StackEntry) int { return a.Position - b.Position })
	return s
}

// Info is what a page shows of a PR that GitHub can change without a
// commit: the title and description are edited, and the repository, its
// owner, the author's account and the head branch can be renamed, and the
// PR's GitHub stack and its Status move on as it and its stack's PRs are
// reviewed, checked, merged or closed. Owner and Repo are the repository's
// names as GitHub spells them; Stack is nil when the PR is in no stack.
// FetchMetadata and FetchSnapshot read it with the same selections
// (infoSelection and statusSelection), so the stack and status are stored
// with the PR's base as soon as it is built.
type Info struct {
	Owner       string
	Repo        string
	URL         string
	Title       string
	BodyHTML    string
	Author      string
	HeadRefName string
	Stack       *Stack
	Status      Status
}

// infoSelection reads Info on a pullRequest, into an infoNode.
var infoSelection = `url title bodyHTML headRefName author { login } repository { owner { login } name } ` + stackSelection

type infoNode struct {
	URL         string  `json:"url"`
	Title       string  `json:"title"`
	BodyHTML    string  `json:"bodyHTML"`
	HeadRefName string  `json:"headRefName"`
	Author      *Author `json:"author"`
	Repository  struct {
		Owner struct {
			Login string `json:"login"`
		} `json:"owner"`
		Name string `json:"name"`
	} `json:"repository"`
	Stack *stackNode `json:"stack"`
}

var (
	repoName = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)
	prURL    = regexp.MustCompile(`^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[0-9]+$`)
	// nodeID is the characters of GitHub's node ids, old (base64) and new.
	nodeID = regexp.MustCompile(`^[A-Za-z0-9_+/=-]+$`)
)

// checkNames rejects an owner or repository name from GitHub that GitHub
// would not give a repository: the names end up in URLs and file paths.
func checkNames(names ...string) error {
	for _, name := range names {
		if !repoName.MatchString(name) || name == "." || name == ".." {
			return fmt.Errorf("GitHub sent repository name %q, which is not a valid name", name)
		}
	}
	return nil
}

// checkNodeIDs rejects ids of threads, comments and reviews from GitHub
// that are not node ids: the page puts them in request paths.
func checkNodeIDs(ids ...string) error {
	for _, id := range ids {
		if !nodeID.MatchString(id) {
			return fmt.Errorf("GitHub sent node id %q, which is not a node id", id)
		}
	}
	return nil
}

// info returns n's Info, rejecting names and a URL that could not be
// GitHub's: the page builds links from the names and the exported file's
// name from the repository's, and opens the URL.
func (n infoNode) info() (Info, error) {
	owner, repo := n.Repository.Owner.Login, n.Repository.Name
	if err := checkNames(owner, repo); err != nil {
		return Info{}, err
	}
	if !prURL.MatchString(n.URL) {
		return Info{}, fmt.Errorf("GitHub sent pull request URL %q, which is not a github.com pull request URL", n.URL)
	}
	author := ""
	if n.Author != nil {
		author = n.Author.Login
	}
	return Info{Owner: owner, Repo: repo, URL: n.URL, Title: n.Title, BodyHTML: n.BodyHTML, Author: author, HeadRefName: n.HeadRefName, Stack: n.Stack.stack()}, nil
}

// Thread is one review thread, in the shape GitHub's GraphQL API returns.
type Thread struct {
	ID                string         `json:"id"`
	IsResolved        bool           `json:"isResolved"`
	IsOutdated        bool           `json:"isOutdated"`
	Path              string         `json:"path"`
	DiffSide          string         `json:"diffSide"`
	Line              *int           `json:"line"`
	StartLine         *int           `json:"startLine"`
	OriginalLine      *int           `json:"originalLine"`
	OriginalStartLine *int           `json:"originalStartLine"`
	Comments          ThreadComments `json:"comments"`
}

type ThreadComments struct {
	Nodes []Comment `json:"nodes"`
}

type Comment struct {
	ID        string  `json:"id"`
	BodyHTML  string  `json:"bodyHTML"`
	CreatedAt string  `json:"createdAt"`
	URL       string  `json:"url"`
	State     string  `json:"state"`
	Author    *Author `json:"author"`
}

// Author is nil when the account was deleted.
type Author struct {
	Login string `json:"login"`
}

var snapshotQuery = `query($owner: String!, $repo: String!, $number: Int!, $after: String, $paging: Boolean!) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    ` + statusSelection + `
    pullRequest(number: $number) {
      id
      ` + infoSelection + `
      headRefOid
      baseRefName
      baseRefOid
      viewerLatestReview { state }
      reviews(states: PENDING, first: 1) { nodes { id } }
      comments(first: 100) @skip(if: $paging) {
        pageInfo { hasNextPage endCursor }
        nodes { id bodyHTML createdAt url author { login } }
      }
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path diffSide line startLine originalLine originalStartLine
          comments(first: 100) {
            pageInfo { hasNextPage endCursor }
            nodes { id bodyHTML createdAt url state author { login } }
          }
        }
      }
    }
  }
}
` + inboxFields

// commentsQuery reads the comments of one thread after the first page.
const commentsQuery = `query($id: ID!, $after: String) {
  node(id: $id) {
    ... on PullRequestReviewThread {
      comments(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id bodyHTML createdAt url state author { login } }
      }
    }
  }
}`

// prCommentsQuery reads the PR's conversation comments after the first page.
const prCommentsQuery = `query($id: ID!, $after: String) {
  node(id: $id) {
    ... on PullRequest {
      comments(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id bodyHTML createdAt url author { login } }
      }
    }
  }
}`

type pageInfo struct {
	HasNextPage bool   `json:"hasNextPage"`
	EndCursor   string `json:"endCursor"`
}

// commentPage is one page of a thread's comments.
type commentPage struct {
	PageInfo pageInfo  `json:"pageInfo"`
	Nodes    []Comment `json:"nodes"`
}

// threadNode is a Thread as the snapshot query returns it, with the paging
// of its comments, which the page does not see.
type threadNode struct {
	Thread
	Comments commentPage `json:"comments"`
}

type snapshotPage struct {
	Viewer struct {
		Login string `json:"login"`
	} `json:"viewer"`
	Repository struct {
		Status      *statusNode `json:"status"`
		PullRequest struct {
			infoNode
			ID                 string `json:"id"`
			HeadRefOid         string `json:"headRefOid"`
			BaseRefName        string `json:"baseRefName"`
			BaseRefOid         string `json:"baseRefOid"`
			ViewerLatestReview *struct {
				State string `json:"state"`
			} `json:"viewerLatestReview"`
			Reviews struct {
				Nodes []struct {
					ID string `json:"id"`
				} `json:"nodes"`
			} `json:"reviews"`
			Comments      commentPage `json:"comments"`
			ReviewThreads struct {
				PageInfo pageInfo     `json:"pageInfo"`
				Nodes    []threadNode `json:"nodes"`
			} `json:"reviewThreads"`
		} `json:"pullRequest"`
	} `json:"repository"`
}

// FetchSnapshot pulls every review thread for a PR, and every comment of
// each thread, into a Snapshot, paging until exhausted. DiffHash is left
// empty for the caller to fill.
func FetchSnapshot(ctx context.Context, pr PR) (Snapshot, error) {
	return fetchSnapshot(ctx, pr, GraphQL)
}

func fetchSnapshot(ctx context.Context, pr PR, graphQL func(context.Context, string, map[string]any, any) error) (Snapshot, error) {
	snap := Snapshot{Threads: []Thread{}, Comments: []Comment{}}
	vars := map[string]any{"owner": pr.Owner, "repo": pr.Repo, "number": pr.Number, "paging": false}
	for {
		var page snapshotPage
		if err := graphQL(ctx, snapshotQuery, vars, &page); err != nil {
			return snap, err
		}
		p := page.Repository.PullRequest
		if err := checkOids(p.HeadRefOid, p.BaseRefOid); err != nil {
			return snap, err
		}
		if err := checkBranch(p.BaseRefName); err != nil {
			return snap, err
		}
		info, err := p.info()
		if err != nil {
			return snap, err
		}
		if info.Status, snap.Row, err = page.Repository.Status.status(); err != nil {
			return snap, err
		}
		snap.Info = info
		snap.Viewer = page.Viewer.Login
		snap.HeadOid = p.HeadRefOid
		snap.BaseRefName = p.BaseRefName
		snap.BaseRefOid = p.BaseRefOid
		if p.ViewerLatestReview != nil {
			snap.ViewerReview = p.ViewerLatestReview.State
		}
		if len(p.Reviews.Nodes) > 0 {
			if err := checkNodeIDs(p.Reviews.Nodes[0].ID); err != nil {
				return snap, err
			}
			snap.PendingReviewID = p.Reviews.Nodes[0].ID
		}
		if !vars["paging"].(bool) {
			comments := p.Comments
			snap.Comments = append(snap.Comments, comments.Nodes...)
			for comments.PageInfo.HasNextPage {
				var res struct {
					Node struct {
						Comments commentPage `json:"comments"`
					} `json:"node"`
				}
				if err := graphQL(ctx, prCommentsQuery, map[string]any{"id": p.ID, "after": comments.PageInfo.EndCursor}, &res); err != nil {
					return snap, err
				}
				comments = res.Node.Comments
				snap.Comments = append(snap.Comments, comments.Nodes...)
			}
			for i, c := range snap.Comments {
				if err := checkNodeIDs(c.ID); err != nil {
					return snap, err
				}
				snap.Comments[i].State = "SUBMITTED"
			}
		}
		for _, n := range p.ReviewThreads.Nodes {
			if err := checkNodeIDs(n.ID); err != nil {
				return snap, err
			}
			comments := n.Comments
			for comments.PageInfo.HasNextPage {
				var res struct {
					Node struct {
						Comments commentPage `json:"comments"`
					} `json:"node"`
				}
				if err := graphQL(ctx, commentsQuery, map[string]any{"id": n.ID, "after": comments.PageInfo.EndCursor}, &res); err != nil {
					return snap, err
				}
				n.Comments.Nodes = append(n.Comments.Nodes, res.Node.Comments.Nodes...)
				comments = res.Node.Comments
			}
			for _, c := range n.Comments.Nodes {
				if err := checkNodeIDs(c.ID); err != nil {
					return snap, err
				}
			}
			n.Thread.Comments.Nodes = n.Comments.Nodes
			snap.Threads = append(snap.Threads, n.Thread)
		}
		if !p.ReviewThreads.PageInfo.HasNextPage {
			return snap, nil
		}
		vars["after"] = p.ReviewThreads.PageInfo.EndCursor
		vars["paging"] = true
	}
}

// FetchDiff returns GitHub's diff of the PR. It fails when GitHub refuses
// the diff (the usual very-large case) or the PR does not exist.
func FetchDiff(ctx context.Context, pr PR) (string, error) {
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "gh", "api",
		fmt.Sprintf("repos/%s/%s/pulls/%d", pr.Owner, pr.Repo, pr.Number),
		"-H", "Accept: application/vnd.github.diff")
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", ghFailed(err, stderr.Bytes())
	}
	return string(out), nil
}

// HashDiff hashes a diff without the blob ids of text files, so a rebase
// that leaves the diff alone keeps the same hash; the file mode an index
// line ends with is kept. A binary file keeps its whole index line: the blob
// ids are all that tells its versions apart.
func HashDiff(diff string) string {
	var kept []string
	file := []string{}
	flush := func() {
		binary := false
		for _, line := range file {
			binary = binary || strings.HasPrefix(line, "Binary files ") || line == "GIT binary patch"
		}
		for _, line := range file {
			if rest, ok := strings.CutPrefix(line, "index "); ok && !binary {
				_, mode, _ := strings.Cut(rest, " ")
				line = "index " + mode
			}
			kept = append(kept, line)
		}
		file = file[:0]
	}
	for _, line := range strings.Split(diff, "\n") {
		if strings.HasPrefix(line, "diff --git ") {
			flush()
		}
		file = append(file, line)
	}
	flush()
	sum := sha256.Sum256([]byte(strings.Join(kept, "\n")))
	return hex.EncodeToString(sum[:])
}

// DiffHash fetches GitHub's PR diff and hashes it with HashDiff.
func DiffHash(ctx context.Context, pr PR) (string, error) {
	diff, err := FetchDiff(ctx, pr)
	if err != nil {
		return "", err
	}
	return HashDiff(diff), nil
}

// pending looks up pr's node id and the viewer's pending review on it, which
// is empty when there is none.
func pending(ctx context.Context, pr PR) (prID, reviewID string, err error) {
	var res struct {
		Repository struct {
			PullRequest struct {
				ID      string `json:"id"`
				Reviews struct {
					Nodes []struct {
						ID string `json:"id"`
					} `json:"nodes"`
				} `json:"reviews"`
			} `json:"pullRequest"`
		} `json:"repository"`
	}
	if err := GraphQL(ctx, `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) { id reviews(states: PENDING, first: 1) { nodes { id } } }
  }
}`, map[string]any{"owner": pr.Owner, "repo": pr.Repo, "number": pr.Number}, &res); err != nil {
		return "", "", err
	}
	p := res.Repository.PullRequest
	if len(p.Reviews.Nodes) > 0 {
		return p.ID, p.Reviews.Nodes[0].ID, nil
	}
	return p.ID, "", nil
}

// NodeID returns pr's node id.
func NodeID(ctx context.Context, pr PR) (string, error) {
	id, _, err := pending(ctx, pr)
	return id, err
}

// PendingReview returns the viewer's pending review on pr, creating one on
// commitOid if none exists.
func PendingReview(ctx context.Context, pr PR, commitOid string) (string, error) {
	prID, reviewID, err := pending(ctx, pr)
	if err != nil || reviewID != "" {
		return reviewID, err
	}
	var created struct {
		AddPullRequestReview struct {
			PullRequestReview struct {
				ID string `json:"id"`
			} `json:"pullRequestReview"`
		} `json:"addPullRequestReview"`
	}
	err = GraphQL(ctx, `mutation($pullRequestId: ID!, $commitOID: GitObjectID) {
  addPullRequestReview(input: {pullRequestId: $pullRequestId, commitOID: $commitOID}) { pullRequestReview { id } }
}`, map[string]any{"pullRequestId": prID, "commitOID": commitOid}, &created)
	return created.AddPullRequestReview.PullRequestReview.ID, err
}

// ThreadInput carries the fields addPullRequestReviewThread accepts.
type ThreadInput struct {
	Path      string
	Line      int
	Side      string
	StartLine *int
	StartSide *string
	Body      string
}

// AddThread creates a new review thread under reviewID and returns its node
// id and its first comment's.
func AddThread(ctx context.Context, reviewID string, in ThreadInput) (thread, comment string, err error) {
	var res struct {
		AddPullRequestReviewThread struct {
			Thread struct {
				ID       string `json:"id"`
				Comments struct {
					Nodes []struct {
						ID string `json:"id"`
					} `json:"nodes"`
				} `json:"comments"`
			} `json:"thread"`
		} `json:"addPullRequestReviewThread"`
	}
	err = GraphQL(ctx, `mutation($pullRequestReviewId: ID!, $path: String!, $line: Int!, $side: DiffSide!, $startLine: Int, $startSide: DiffSide, $body: String!) {
  addPullRequestReviewThread(input: {pullRequestReviewId: $pullRequestReviewId, path: $path, line: $line, side: $side, startLine: $startLine, startSide: $startSide, body: $body}) { thread { id comments(first: 1) { nodes { id } } } }
}`, map[string]any{
		"pullRequestReviewId": reviewID,
		"path":                in.Path,
		"line":                in.Line,
		"side":                in.Side,
		"startLine":           in.StartLine,
		"startSide":           in.StartSide,
		"body":                in.Body,
	}, &res)
	if err != nil {
		return "", "", err
	}
	made := res.AddPullRequestReviewThread.Thread
	if nodes := made.Comments.Nodes; len(nodes) > 0 {
		comment = nodes[0].ID
	}
	return made.ID, comment, nil
}

// AddReply appends a comment to threadID and returns its node id.
func AddReply(ctx context.Context, reviewID, threadID, body string) (string, error) {
	var res struct {
		AddPullRequestReviewThreadReply struct {
			Comment struct {
				ID string `json:"id"`
			} `json:"comment"`
		} `json:"addPullRequestReviewThreadReply"`
	}
	err := GraphQL(ctx, `mutation($pullRequestReviewId: ID!, $threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewId: $pullRequestReviewId, pullRequestReviewThreadId: $threadId, body: $body}) { comment { id } }
}`, map[string]any{"pullRequestReviewId": reviewID, "threadId": threadID, "body": body}, &res)
	return res.AddPullRequestReviewThreadReply.Comment.ID, err
}

// ResolveThread flips threadID's resolved state.
func ResolveThread(ctx context.Context, threadID string, resolved bool) error {
	mutation := "unresolveReviewThread"
	if resolved {
		mutation = "resolveReviewThread"
	}
	return GraphQL(ctx, `mutation($threadId: ID!) { `+mutation+`(input: {threadId: $threadId}) { thread { id } } }`,
		map[string]any{"threadId": threadID}, nil)
}

// DeleteComment deletes a review comment by id.
func DeleteComment(ctx context.Context, commentID string) error {
	return GraphQL(ctx, `mutation($id: ID!) { deletePullRequestReviewComment(input: {id: $id}) { pullRequestReview { id } } }`,
		map[string]any{"id": commentID}, nil)
}

// AddComment posts a comment on the PR conversation, outside any review,
// and returns its node id.
func AddComment(ctx context.Context, pr PR, body string) (string, error) {
	var res struct {
		Repository struct {
			PullRequest struct {
				ID string `json:"id"`
			} `json:"pullRequest"`
		} `json:"repository"`
	}
	if err := GraphQL(ctx, `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { id } }
}`, map[string]any{"owner": pr.Owner, "repo": pr.Repo, "number": pr.Number}, &res); err != nil {
		return "", err
	}
	var added struct {
		AddComment struct {
			CommentEdge struct {
				Node struct {
					ID string `json:"id"`
				} `json:"node"`
			} `json:"commentEdge"`
		} `json:"addComment"`
	}
	err := GraphQL(ctx, `mutation($subjectId: ID!, $body: String!) {
  addComment(input: {subjectId: $subjectId, body: $body}) { commentEdge { node { id } } }
}`, map[string]any{"subjectId": res.Repository.PullRequest.ID, "body": body}, &added)
	return added.AddComment.CommentEdge.Node.ID, err
}

// SubmitReview submits the viewer's review on pr with event (APPROVE,
// REQUEST_CHANGES, COMMENT): the pending review if there is one, else a new
// review created on commitOid with its event in the same call, so a refused
// event leaves no empty pending review behind.
func SubmitReview(ctx context.Context, pr PR, commitOid, event, body string) error {
	prID, reviewID, err := pending(ctx, pr)
	if err != nil {
		return err
	}
	if reviewID != "" {
		return GraphQL(ctx, `mutation($pullRequestReviewId: ID!, $event: PullRequestReviewEvent!, $body: String) {
  submitPullRequestReview(input: {pullRequestReviewId: $pullRequestReviewId, event: $event, body: $body}) { pullRequestReview { id } }
}`, map[string]any{"pullRequestReviewId": reviewID, "event": event, "body": body}, nil)
	}
	return GraphQL(ctx, `mutation($pullRequestId: ID!, $commitOID: GitObjectID, $event: PullRequestReviewEvent!, $body: String) {
  addPullRequestReview(input: {pullRequestId: $pullRequestId, commitOID: $commitOID, event: $event, body: $body}) { pullRequestReview { id } }
}`, map[string]any{"pullRequestId": prID, "commitOID": commitOid, "event": event, "body": body}, nil)
}

// SetClosed closes the PR with node id id on GitHub, or with closed false
// reopens it.
func SetClosed(ctx context.Context, id string, closed bool) error {
	if err := checkNodeIDs(id); err != nil {
		return err
	}
	mutation := "reopenPullRequest"
	if closed {
		mutation = "closePullRequest"
	}
	return GraphQL(ctx, `mutation($id: ID!) { `+mutation+`(input: {pullRequestId: $id}) { pullRequest { id } } }`,
		map[string]any{"id": id}, nil)
}

// Merge merges pr on GitHub, refused once its head is no longer commitOid:
// into its base branch's merge queue when that has one, else at once with
// method (MERGE, SQUASH, REBASE), or with "" the viewer's default for the
// repository.
func Merge(ctx context.Context, pr PR, commitOid, method string) error {
	var res struct {
		Repository struct {
			ViewerDefaultMergeMethod string `json:"viewerDefaultMergeMethod"`
			PullRequest              struct {
				ID                  string `json:"id"`
				IsMergeQueueEnabled bool   `json:"isMergeQueueEnabled"`
			} `json:"pullRequest"`
		} `json:"repository"`
	}
	if err := GraphQL(ctx, `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    viewerDefaultMergeMethod
    pullRequest(number: $number) { id isMergeQueueEnabled }
  }
}`, map[string]any{"owner": pr.Owner, "repo": pr.Repo, "number": pr.Number}, &res); err != nil {
		return err
	}
	p := res.Repository.PullRequest
	if err := checkNodeIDs(p.ID); err != nil {
		return err
	}
	if p.IsMergeQueueEnabled {
		return GraphQL(ctx, `mutation($id: ID!, $head: GitObjectID) {
  enqueuePullRequest(input: {pullRequestId: $id, expectedHeadOid: $head}) { mergeQueueEntry { id } }
}`, map[string]any{"id": p.ID, "head": commitOid}, nil)
	}
	if method == "" {
		method = res.Repository.ViewerDefaultMergeMethod
	}
	return GraphQL(ctx, `mutation($id: ID!, $head: GitObjectID, $method: PullRequestMergeMethod) {
  mergePullRequest(input: {pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method}) { pullRequest { id } }
}`, map[string]any{"id": p.ID, "head": commitOid, "method": method}, nil)
}

// Attach uploads body as a user-attachment and returns GitHub's JSON reply.
// GitHub's uploads host only takes the gh token when pinned to github.com.
func Attach(ctx context.Context, pr PR, name, contentType string, body io.Reader) ([]byte, error) {
	var stderr bytes.Buffer
	idCmd := exec.CommandContext(ctx, "gh", "api", "--hostname", "github.com",
		fmt.Sprintf("repos/%s/%s", pr.Owner, pr.Repo), "--jq", ".id")
	idCmd.Stderr = &stderr
	repoID, err := idCmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%w: %s", err, bytes.TrimSpace(stderr.Bytes()))
	}
	query := url.Values{
		"name":          {name},
		"content_type":  {contentType},
		"repository_id": {string(bytes.TrimSpace(repoID))},
	}
	// gh sends a file's size as Content-Length but streams stdin chunked,
	// which the uploads host refuses ("Bad Content-Length").
	file, err := os.CreateTemp("", "graphvim-attach-*")
	if err != nil {
		return nil, err
	}
	defer os.Remove(file.Name())
	_, err = io.Copy(file, body)
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return nil, err
	}
	stderr.Reset()
	up := exec.CommandContext(ctx, "gh", "api", "--hostname", "github.com", "-X", "POST",
		"https://uploads.github.com/user-attachments/assets?"+query.Encode(),
		"-H", "Content-Type: "+contentType, "--input", file.Name())
	up.Stderr = &stderr
	out, err := up.Output()
	if err != nil {
		return nil, fmt.Errorf("%w: %s", err, bytes.TrimSpace(stderr.Bytes()))
	}
	return out, nil
}

// DiffMayDiffer reports whether a PR's diff may differ between two readings
// of its head commit, base branch name and base branch commit: GitHub diffs
// the head against its merge base with the base branch, so the diff changes
// when the head moves, when the PR is retargeted, and when the base branch
// moves (merging part of the PR into it shrinks the diff).
func DiffMayDiffer(head, baseName, baseOid, head2, baseName2, baseOid2 string) bool {
	return head != head2 || baseName != baseName2 || baseOid != baseOid2
}

// Metadata is the PR data a base is built from, and Row the PR as the
// inbox lists it, from the same read (see statusNode.status).
type Metadata struct {
	Info
	Row         InboxPR
	BaseRefName string
	BaseRefOid  string
	HeadRefOid  string
	Additions   int
	Deletions   int
}

// FetchMetadata reads the PR's refs, line counts and Info in one GraphQL
// query, so all of them are from the same moment.
func FetchMetadata(ctx context.Context, pr PR) (Metadata, error) {
	var res struct {
		Repository struct {
			Status      *statusNode `json:"status"`
			PullRequest struct {
				infoNode
				BaseRefName string `json:"baseRefName"`
				BaseRefOid  string `json:"baseRefOid"`
				HeadRefOid  string `json:"headRefOid"`
				Additions   int    `json:"additions"`
				Deletions   int    `json:"deletions"`
			} `json:"pullRequest"`
		} `json:"repository"`
	}
	if err := GraphQL(ctx, `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    `+statusSelection+`
    pullRequest(number: $number) { `+infoSelection+` baseRefName baseRefOid headRefOid additions deletions }
  }
}
`+inboxFields, map[string]any{"owner": pr.Owner, "repo": pr.Repo, "number": pr.Number}, &res); err != nil {
		return Metadata{}, err
	}
	p := res.Repository.PullRequest
	if err := checkOids(p.HeadRefOid, p.BaseRefOid); err != nil {
		return Metadata{}, err
	}
	if err := checkBranch(p.BaseRefName); err != nil {
		return Metadata{}, err
	}
	info, err := p.info()
	if err != nil {
		return Metadata{}, err
	}
	var row InboxPR
	if info.Status, row, err = res.Repository.Status.status(); err != nil {
		return Metadata{}, err
	}
	return Metadata{
		Info:        info,
		Row:         row,
		BaseRefName: p.BaseRefName, BaseRefOid: p.BaseRefOid, HeadRefOid: p.HeadRefOid,
		Additions: p.Additions, Deletions: p.Deletions,
	}, nil
}

// RepoOf returns the GitHub repository gh resolves for the checkout in dir
// (gh's default repo, which follows a fork's upstream when one is set).
func RepoOf(ctx context.Context, dir string) (owner, repo string, err error) {
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "gh", "repo", "view", "--json", "owner,name")
	cmd.Dir = dir
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", "", fmt.Errorf("gh repo view: %w: %s", err, bytes.TrimSpace(stderr.Bytes()))
	}
	var view struct {
		Owner struct {
			Login string `json:"login"`
		} `json:"owner"`
		Name string `json:"name"`
	}
	if err := json.Unmarshal(out, &view); err != nil {
		return "", "", err
	}
	if err := checkNames(view.Owner.Login, view.Name); err != nil {
		return "", "", err
	}
	return view.Owner.Login, view.Name, nil
}

// FetchState returns the PR's state: OPEN, CLOSED or MERGED.
func FetchState(ctx context.Context, pr PR) (string, error) {
	var res struct {
		Repository struct {
			PullRequest struct {
				State string `json:"state"`
			} `json:"pullRequest"`
		} `json:"repository"`
	}
	if err := GraphQL(ctx, `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { state } }
}`, map[string]any{"owner": pr.Owner, "repo": pr.Repo, "number": pr.Number}, &res); err != nil {
		return "", err
	}
	return res.Repository.PullRequest.State, nil
}

// Clone clones github.com/owner/repo into dir with gh, so a private
// repository takes the user's gh login, with no files checked out.
func Clone(ctx context.Context, owner, repo, dir string) error {
	if err := checkNames(owner, repo); err != nil {
		return err
	}
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "gh", "repo", "clone", owner+"/"+repo, dir, "--", "--no-checkout", "--quiet")
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("gh repo clone %s/%s: %w: %s", owner, repo, err, bytes.TrimSpace(stderr.Bytes()))
	}
	return nil
}
