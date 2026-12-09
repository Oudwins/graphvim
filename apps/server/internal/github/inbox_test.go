package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

// inboxNodeJSON is PR number of acme/<repo> as the inbox reads it, with
// extra fields replacing the defaults.
func inboxNodeJSON(repo string, number int, extra string) string {
	return fmt.Sprintf(`{"number":%d,"title":"Pin the base image","url":"https://github.com/acme/%s/pull/%d","isDraft":false,"additions":3,"deletions":1,
		"updatedAt":"2026-03-02T09:00:00Z","baseRefName":"main","repository":{"name":%q,"owner":{"login":"acme"}},
		"author":{"login":"kai","name":"Kai Lund"},"mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","reviewDecision":null,
		"reviewRequests":{"nodes":[]},"latestReviews":{"nodes":[]},"latestOpinionatedReviews":{"nodes":[]},
		"commits":{"nodes":[{"commit":{"statusCheckRollup":null}}]},"timelineItems":{"nodes":[]}%s}`, number, repo, number, repo, extra)
}

// searchJSON is one page of a search holding the ids.
func searchJSON(next bool, cursor string, ids ...string) string {
	nodes := []string{}
	for _, id := range ids {
		nodes = append(nodes, fmt.Sprintf(`{"id":%q}`, id))
	}
	return fmt.Sprintf(`{"pageInfo":{"hasNextPage":%v,"endCursor":%q},"nodes":[%s]}`, next, cursor, strings.Join(nodes, ","))
}

func searchesJSON(authored, requested, reviewed string) string {
	return `{"data":{"viewer":{"login":"rin","name":"Rin Abe"},"authored":` + authored + `,"requested":` + requested + `,"reviewed":` + reviewed + `}}`
}

// One call runs the three searches with the viewer, one more reads the PRs;
// a PR two searches return is read and listed once, marked requested when the
// review-requested search had it.
func TestFetchInboxCalls(t *testing.T) {
	requests := fakeGH(t, "", "")
	t.Setenv("GV_FAKE_GH_INBOX", searchesJSON(searchJSON(false, "", "P1"), searchJSON(false, "", "P2"), searchJSON(false, "", "P2", "P3")))
	t.Setenv("GV_FAKE_GH_NODES", `{"P1":`+inboxNodeJSON("api", 1, "")+`,"P2":`+inboxNodeJSON("web", 2, "")+`,"P3":`+inboxNodeJSON("infra", 3, "")+`}`)
	in, err := FetchInbox(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, p := range in.PRs {
		got = append(got, fmt.Sprintf("%s/%s#%d %v", p.Owner, p.Repo, p.Number, p.ReviewRequested))
	}
	if strings.Join(got, ", ") != "acme/api#1 false, acme/web#2 true, acme/infra#3 false" || in.Viewer != (Person{Login: "rin", Name: "Rin Abe"}) || in.Truncated {
		t.Fatalf("inbox %v, viewer %+v, truncated %v", got, in.Viewer, in.Truncated)
	}
	r := requests()
	if len(r) != 2 || !strings.Contains(r[1], `{"ids":["P1","P2","P3"]}`) {
		t.Fatalf("requests:\n%s\nwant the searches, then one read of the three PRs", strings.Join(r, "\n"))
	}
	// Each PR carries its node id and whether the viewer may close it.
	if p := in.PRs[0]; p.ID != "P1" || p.ViewerCanClose {
		t.Fatalf("id %q, viewerCanClose %v", p.ID, p.ViewerCanClose)
	}
	// A PR closed since the search (GitHub's search lags) is skipped.
	t.Setenv("GV_FAKE_GH_NODES", `{"P1":`+inboxNodeJSON("api", 1, `,"viewerCanClose":true`)+`,"P2":`+inboxNodeJSON("web", 2, `,"closed":true`)+`,"P3":`+inboxNodeJSON("infra", 3, "")+`}`)
	if in, err := FetchInbox(context.Background()); err != nil || len(in.PRs) != 2 || in.PRs[1].Number != 3 || !in.PRs[0].ViewerCanClose {
		t.Fatalf("closed skipped: %+v, %v", in.PRs, err)
	}
	// A search result that is not a pull request, and an id GitHub no longer
	// has, are skipped.
	t.Setenv("GV_FAKE_GH_INBOX", searchesJSON(searchJSON(false, "", "P1"), `{"pageInfo":{"hasNextPage":false},"nodes":[{}]}`, searchJSON(false, "", "P9")))
	if in, err := FetchInbox(context.Background()); err != nil || len(in.PRs) != 1 {
		t.Fatalf("%+v, %v", in, err)
	}
}

func TestFetchInboxFailure(t *testing.T) {
	fakeGH(t, "", "")
	t.Setenv("GV_FAKE_GH_FAIL_STDERR", "error connecting to api.github.com")
	if _, err := FetchInbox(context.Background()); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
}

// A search with more PRs than a page is read on alone, with its cursor,
// until InboxPages pages; more than that is reported as truncated. The PRs
// are read InboxBatch a call.
func TestFetchInboxPages(t *testing.T) {
	type call struct {
		aliases []string
		vars    map[string]any
	}
	var mu sync.Mutex
	var searches []call
	var reads [][]string
	gql := func(_ context.Context, query string, vars map[string]any, out any) error {
		mu.Lock()
		defer mu.Unlock()
		if ids, ok := vars["ids"].([]string); ok {
			reads = append(reads, ids)
			nodes := []json.RawMessage{}
			for _, id := range ids {
				var n int
				fmt.Sscanf(id, "P%d", &n)
				nodes = append(nodes, json.RawMessage(inboxNodeJSON("api", n, "")))
			}
			data, _ := json.Marshal(map[string]any{"nodes": nodes})
			return json.Unmarshal(data, out)
		}
		var aliases []string
		for _, s := range inboxSearches {
			if strings.Contains(query, "  "+s.alias+": search(") {
				aliases = append(aliases, s.alias)
			}
		}
		searches = append(searches, call{aliases, vars})
		page := len(searches)
		ids := func(from int) []string {
			out := []string{}
			for i := range InboxPage {
				out = append(out, fmt.Sprintf("P%d", from+i))
			}
			return out
		}
		res := map[string]json.RawMessage{"viewer": json.RawMessage(`{"login":"rin"}`)}
		for _, a := range aliases {
			switch a {
			case "authored":
				// One page and a little.
				if page == 1 {
					res[a] = json.RawMessage(searchJSON(true, "c1", ids(1)...))
				} else {
					res[a] = json.RawMessage(searchJSON(false, "", "P1000"))
				}
			case "requested":
				// More pages than are read; its first page is authored's.
				res[a] = json.RawMessage(searchJSON(true, fmt.Sprintf("r%d", page), ids(1+(page-1)*InboxPage)...))
			default:
				res[a] = json.RawMessage(searchJSON(false, ""))
			}
		}
		*(out.(*map[string]json.RawMessage)) = res
		return nil
	}
	in, err := fetchInbox(context.Background(), gql)
	if err != nil {
		t.Fatal(err)
	}
	if len(searches) != InboxPages {
		t.Fatalf("%d search calls, want %d", len(searches), InboxPages)
	}
	if got := strings.Join(searches[0].aliases, " "); got != "authored requested reviewed" {
		t.Fatalf("first call reads %s", got)
	}
	if got := strings.Join(searches[1].aliases, " "); got != "authored requested" || searches[1].vars["a0"] != "c1" || searches[1].vars["a1"] != "r1" || searches[1].vars["q1"] != inboxSearches[1].query {
		t.Fatalf("second call reads %s with %v", got, searches[1].vars)
	}
	want := InboxPages*InboxPage + 1
	// In the order the searches found them: page 1 of both, then page 2.
	if !in.Truncated || len(in.PRs) != want || in.PRs[0].Number != 1 || in.PRs[InboxPage].Number != 1000 || in.PRs[want-1].Number != 2*InboxPage {
		t.Fatalf("truncated %v, %d PRs", in.Truncated, len(in.PRs))
	}
	n := 0
	for _, r := range reads {
		if len(r) > InboxBatch {
			t.Fatalf("a read of %d PRs", len(r))
		}
		n += len(r)
	}
	if n != want || len(reads) != (want+InboxBatch-1)/InboxBatch {
		t.Fatalf("%d reads of %d PRs", len(reads), n)
	}
}

// A failed read of PRs fails the inbox with its own error.
func TestFetchInboxReadFails(t *testing.T) {
	gql := func(ctx context.Context, query string, vars map[string]any, out any) error {
		if _, ok := vars["ids"]; ok {
			if vars["ids"].([]string)[0] == "P1" {
				return fmt.Errorf("%w: Something went wrong while executing your query", ErrUnavailable)
			}
			<-ctx.Done()
			return ctx.Err()
		}
		ids := []string{}
		for i := range 2 * InboxBatch {
			ids = append(ids, fmt.Sprintf("P%d", i+1))
		}
		return json.Unmarshal([]byte(`{"viewer":{"login":"rin"},"authored":`+searchJSON(false, "", ids...)+`,"requested":`+searchJSON(false, "")+`,"reviewed":`+searchJSON(false, "")+`}`), out)
	}
	if _, err := fetchInbox(context.Background(), gql); err == nil || !strings.Contains(err.Error(), "Something went wrong") {
		t.Fatalf("err = %v", err)
	}
}

// Every fact the inbox rules use, read from one PR.
func TestFetchInboxReadsAPR(t *testing.T) {
	fakeGH(t, "", "")
	node := inboxNodeJSON("api", 5, `,"isDraft":true,"mergeable":"CONFLICTING","mergeStateStatus":"DIRTY","reviewDecision":"CHANGES_REQUESTED",
		"reviewRequests":{"nodes":[{"requestedReviewer":{"__typename":"User","login":"mira","name":""}},{"requestedReviewer":{"__typename":"Team","slug":"web","name":"Web","organization":{"login":"acme"}}},{"requestedReviewer":null},{"requestedReviewer":{"__typename":"Bot","login":"claude"}}]},
		"latestReviews":{"nodes":[{"state":"COMMENTED","submittedAt":"2026-03-02T10:00:00Z","author":{"__typename":"User","login":"rin","name":"Rin Abe"}},{"state":"COMMENTED","submittedAt":"2026-03-02T10:05:00Z","author":{"__typename":"Bot","login":"cursor"}}]},
		"latestOpinionatedReviews":{"nodes":[{"state":"APPROVED","submittedAt":"2026-03-02T09:30:00Z","author":{"login":"rin","name":"Rin Abe"}}]},
		"commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"FAILURE"}}}]},
		"timelineItems":{"nodes":[
			{"__typename":"PullRequestCommit","commit":{"committedDate":"2026-03-02T08:00:00Z","author":{"name":"Kai L","user":{"login":"kai","name":"Kai Lund"}}}},
			{"__typename":"PullRequestCommit","commit":{"committedDate":"2026-03-02T08:10:00Z","author":{"name":"Someone","user":null}}},
			{"__typename":"PullRequestReview","state":"PENDING","submittedAt":null,"author":{"login":"rin"}},
			{"__typename":"IssueComment","createdAt":"2026-03-02T08:20:00Z","author":null}]}`)
	t.Setenv("GV_FAKE_GH_INBOX", searchesJSON(searchJSON(false, "", "P5"), searchJSON(false, ""), searchJSON(false, "")))
	t.Setenv("GV_FAKE_GH_NODES", `{"P5":`+node+`}`)
	in, err := FetchInbox(context.Background())
	if err != nil || len(in.PRs) != 1 {
		t.Fatalf("%+v, %v", in, err)
	}
	p := in.PRs[0]
	at := func(s string) time.Time { v, _ := time.Parse(time.RFC3339, s); return v }
	if !p.IsDraft || p.Mergeable != "CONFLICTING" || p.MergeStateStatus != "DIRTY" || p.ReviewDecision != "CHANGES_REQUESTED" || p.Checks != "FAILURE" ||
		p.Author != (Person{Login: "kai", Name: "Kai Lund"}) || p.BaseRefName != "main" || p.Additions != 3 || p.Deletions != 1 || !p.UpdatedAt.Equal(at("2026-03-02T09:00:00Z")) {
		t.Fatalf("pr %+v", p)
	}
	if fmt.Sprint(p.Requests) != "[{false mira  false} {true acme/web Web false} {false claude  true}]" {
		t.Fatalf("requests %v", p.Requests)
	}
	if len(p.Latest) != 2 || p.Latest[0].State != "COMMENTED" || p.Latest[0].Bot || !p.Latest[1].Bot || len(p.Opinionated) != 1 || p.Opinionated[0].By.Login != "rin" {
		t.Fatalf("reviews %+v %+v", p.Latest, p.Opinionated)
	}
	want := []Event{
		{Kind: EventCommit, By: Person{Login: "kai", Name: "Kai Lund"}, At: at("2026-03-02T08:00:00Z")},
		{Kind: EventCommit, By: Person{Name: "Someone"}, At: at("2026-03-02T08:10:00Z")},
		{Kind: EventReview, By: Person{Login: "rin"}, State: "PENDING"},
		{Kind: EventComment, At: at("2026-03-02T08:20:00Z")},
	}
	if fmt.Sprint(p.Timeline) != fmt.Sprint(want) {
		t.Fatalf("timeline\n%v\nwant\n%v", p.Timeline, want)
	}
	if p.Stack != nil {
		t.Fatalf("stack of a PR in none: %+v", p.Stack)
	}
	// A PR in a GitHub stack knows its place, the stack's size and how many
	// of its PRs are merged (an entry the viewer cannot see still counts in
	// the size).
	t.Setenv("GV_FAKE_GH_NODES", `{"P5":`+inboxNodeJSON("api", 5, `,"stackEntry":{"position":3},"stack":{"number":7,"size":5,"entries":{"nodes":[
		{"pullRequest":{"state":"MERGED"}},{"pullRequest":{"state":"OPEN"}},{"pullRequest":{"state":"OPEN"}},{"pullRequest":null},{"pullRequest":{"state":"MERGED"}}]}}`)+`}`)
	in, err = FetchInbox(context.Background())
	if err != nil || len(in.PRs) != 1 || fmt.Sprint(in.PRs[0].Stack) != fmt.Sprint(&InboxStack{Number: 7, Position: 3, Size: 5, Merged: 2}) {
		t.Fatalf("stack: %+v, %v", in.PRs, err)
	}
	// A URL that is not a github.com pull request, or an id that is not a
	// node id, is refused.
	t.Setenv("GV_FAKE_GH_NODES", `{"P5":`+strings.Replace(node, "https://github.com/acme/api/pull/5", "javascript:x", 1)+`}`)
	if _, err := FetchInbox(context.Background()); err == nil || !strings.Contains(err.Error(), "not a github.com pull request URL") {
		t.Fatalf("bad URL: %v", err)
	}
	t.Setenv("GV_FAKE_GH_INBOX", searchesJSON(searchJSON(false, "", "P5/../x"), searchJSON(false, ""), searchJSON(false, "")))
	if _, err := FetchInbox(context.Background()); err == nil || !strings.Contains(err.Error(), "not a node id") {
		t.Fatalf("bad id: %v", err)
	}
}
