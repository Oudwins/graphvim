package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// TestFakeGH is not a test: run as `gh` through the script fakeGH writes, it
// appends each GraphQL request to $GV_FAKE_GH_LOG and answers from
// $GV_FAKE_GH_PENDING (the pending review id, or empty for none) and
// $GV_FAKE_GH_REFUSE (an error for any mutation: a review's, a close or a
// reopen). With
// $GV_FAKE_GH_FAIL_STDOUT or $GV_FAKE_GH_FAIL_STDERR set it prints them and
// fails, whatever it was asked. The metadata's refs and line counts are
// $GV_FAKE_GH_REFS when set, else refsJSON; the snapshot's head is
// $GV_FAKE_GH_HEAD and its base branch $GV_FAKE_GH_BRANCH when set; the PR's
// Info (snapshot and metadata) is $GV_FAKE_GH_INFO when set, else infoJSON,
// and it is open and ready to merge.
// The inbox's searches answer $GV_FAKE_GH_INBOX when set, else no PRs, and
// its reads of PRs by id each id's node in $GV_FAKE_GH_NODES (a JSON object
// of id to node), null for an id it lacks.
func TestFakeGH(t *testing.T) {
	log := os.Getenv("GV_FAKE_GH_LOG")
	if log == "" {
		t.Skip("only runs as the fake gh")
	}
	if out, errOut := os.Getenv("GV_FAKE_GH_FAIL_STDOUT"), os.Getenv("GV_FAKE_GH_FAIL_STDERR"); out+errOut != "" {
		fmt.Print(out)
		fmt.Fprint(os.Stderr, errOut)
		os.Exit(1)
	}
	in, _ := io.ReadAll(os.Stdin)
	f, _ := os.OpenFile(log, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	f.Write(append(in, '\n'))
	f.Close()
	info := or(os.Getenv("GV_FAKE_GH_INFO"), infoJSON)
	status := fmt.Sprintf(`{%s,"number":1,"state":"OPEN","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN"}`, info)
	switch {
	case strings.Contains(string(in), "search("):
		fmt.Print(or(os.Getenv("GV_FAKE_GH_INBOX"), `{"data":{"viewer":{"login":"me"},"authored":{"pageInfo":{"hasNextPage":false},"nodes":[]},"requested":{"pageInfo":{"hasNextPage":false},"nodes":[]},"reviewed":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}`))
	case strings.Contains(string(in), "nodes(ids:"):
		var req struct {
			Variables struct {
				IDs []string `json:"ids"`
			} `json:"variables"`
		}
		json.Unmarshal(in, &req)
		known := map[string]json.RawMessage{}
		json.Unmarshal([]byte(os.Getenv("GV_FAKE_GH_NODES")), &known)
		nodes := []json.RawMessage{}
		for _, id := range req.Variables.IDs {
			nodes = append(nodes, or(known[id], json.RawMessage("null")))
		}
		out, _ := json.Marshal(map[string]any{"data": map[string]any{"nodes": nodes}})
		fmt.Print(string(out))
	case strings.Contains(string(in), "reviewThreads("):
		fmt.Printf(`{"data":{"viewer":{"login":"me"},"repository":{"status":%s,"pullRequest":{%s,"id":"PR_1","headRefOid":%q,"baseRefName":%q,"baseRefOid":%q,"reviews":{"nodes":[]},"reviewThreads":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}}`, status, info, or(os.Getenv("GV_FAKE_GH_HEAD"), head), or(os.Getenv("GV_FAKE_GH_BRANCH"), "release"), base)
	case strings.Contains(string(in), infoSelection):
		fmt.Printf(`{"data":{"repository":{"status":%s,"pullRequest":{%s,%s}}}}`, status, info, or(os.Getenv("GV_FAKE_GH_REFS"), refsJSON))
	case strings.Contains(string(in), "reviews(states: PENDING"):
		nodes := "[]"
		if id := os.Getenv("GV_FAKE_GH_PENDING"); id != "" {
			nodes = fmt.Sprintf(`[{"id":%q}]`, id)
		}
		fmt.Printf(`{"data":{"repository":{"pullRequest":{"id":"PR_1","reviews":{"nodes":%s}}}}}`, nodes)
	case os.Getenv("GV_FAKE_GH_REFUSE") != "":
		fmt.Printf(`{"errors":[{"message":%q}]}`, os.Getenv("GV_FAKE_GH_REFUSE"))
		os.Exit(1)
	default:
		fmt.Print(`{"data":{}}`)
	}
	os.Exit(0)
}

// fakeGH puts a `gh` first on PATH that runs TestFakeGH, and returns the
// requests it received once the test has run them.
func fakeGH(t *testing.T, pending, refuse string) func() []string {
	dir := t.TempDir()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	script := fmt.Sprintf("#!/bin/sh\nexec %q -test.run='^TestFakeGH$' \"$@\"\n", self)
	if err := os.WriteFile(filepath.Join(dir, "gh"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	log := filepath.Join(dir, "requests")
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("GV_FAKE_GH_LOG", log)
	t.Setenv("GV_FAKE_GH_PENDING", pending)
	t.Setenv("GV_FAKE_GH_REFUSE", refuse)
	return func() []string {
		data, _ := os.ReadFile(log)
		var queries []string
		for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
			var req struct {
				Query     string         `json:"query"`
				Variables map[string]any `json:"variables"`
			}
			if err := json.Unmarshal([]byte(line), &req); err != nil {
				t.Fatalf("request %q: %v", line, err)
			}
			vars, _ := json.Marshal(req.Variables)
			queries = append(queries, strings.Fields(req.Query)[0]+" "+string(vars))
		}
		return queries
	}
}

var pr = PR{Owner: "o", Repo: "r", Number: 1}

// The commits the fake gh names.
var (
	head = strings.Repeat("1", 40)
	base = strings.Repeat("2", 64)
)

// infoJSON is the fake's Info fields of a pullRequest.
const infoJSON = `"url":"https://github.com/O/R/pull/1","title":"T","bodyHTML":"<p>b</p>","headRefName":"x","author":{"login":"a"},"repository":{"owner":{"login":"O"},"name":"R"}`

// statusJSON is the PR read again as status: open and ready to merge.
const statusJSON = `{` + infoJSON + `,"number":1,"state":"OPEN","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN"}`

// refsJSON is the fake's metadata fields of a pullRequest besides Info.
var refsJSON = refs(head, base, "main") + `,"additions":1,"deletions":2`

func refs(head, base, branch string) string {
	return fmt.Sprintf(`"baseRefName":%q,"baseRefOid":%q,"headRefOid":%q`, branch, base, head)
}

func or[T ~string | ~[]byte](s, fallback T) T {
	if len(s) == 0 {
		return fallback
	}
	return s
}

func TestSubmitReviewWithoutPendingCreatesAndSubmitsInOneCall(t *testing.T) {
	requests := fakeGH(t, "", "Can not approve your own pull request")
	err := SubmitReview(context.Background(), pr, "abc", "APPROVE", "ok")
	if err == nil || !strings.Contains(err.Error(), "Can not approve your own pull request") {
		t.Fatalf("err = %v, want GitHub's refusal", err)
	}
	got := requests()
	want := []string{
		`query($owner: {"number":1,"owner":"o","repo":"r"}`,
		`mutation($pullRequestId: {"body":"ok","commitOID":"abc","event":"APPROVE","pullRequestId":"PR_1"}`,
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("requests:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestSubmitReviewSubmitsThePendingReview(t *testing.T) {
	requests := fakeGH(t, "PRR_9", "")
	if err := SubmitReview(context.Background(), pr, "abc", "COMMENT", ""); err != nil {
		t.Fatal(err)
	}
	got := requests()
	want := `mutation($pullRequestReviewId: {"body":"","event":"COMMENT","pullRequestReviewId":"PRR_9"}`
	if len(got) != 2 || got[1] != want {
		t.Fatalf("requests:\n%s\nwant the second to be:\n%s", strings.Join(got, "\n"), want)
	}
}

// A close from the PR's page names the PR by number; GitHub's mutation wants
// its node id.
func TestNodeID(t *testing.T) {
	fakeGH(t, "PRR_9", "")
	if id, err := NodeID(context.Background(), pr); err != nil || id != "PR_1" {
		t.Fatalf("NodeID = %q, %v", id, err)
	}
}

func TestFetchSnapshotReadsBaseBranch(t *testing.T) {
	fakeGH(t, "", "")
	snap, err := FetchSnapshot(context.Background(), pr)
	if err != nil || snap.HeadOid != head || snap.BaseRefName != "release" || snap.BaseRefOid != base || snap.Viewer != "me" {
		t.Fatalf("snapshot = %+v, %v", snap, err)
	}
}

// The snapshot and the metadata read the same Info, the page's view of
// what GitHub can change without a commit, its status included.
func TestInfo(t *testing.T) {
	requests := fakeGH(t, "", "")
	want := Info{Owner: "O", Repo: "R", URL: "https://github.com/O/R/pull/1", Title: "T", BodyHTML: "<p>b</p>", Author: "a", HeadRefName: "x",
		Status: Status{State: "OPEN", Reviewers: []Reviewer{}, CI: CINone, Merge: MergeReady}}
	snap, err := FetchSnapshot(context.Background(), pr)
	if err != nil || !reflect.DeepEqual(snap.Info, want) {
		t.Fatalf("snapshot info = %+v, %v", snap.Info, err)
	}
	meta, err := FetchMetadata(context.Background(), pr)
	if err != nil || !reflect.DeepEqual(meta.Info, want) || meta.BaseRefName != "main" || meta.BaseRefOid != base || meta.HeadRefOid != head || meta.Additions != 1 || meta.Deletions != 2 {
		t.Fatalf("metadata = %+v, %v", meta, err)
	}
	// The snapshot's query, then the metadata's: one gh call reads all of it.
	if got := requests(); len(got) != 2 {
		t.Fatalf("requests:\n%s\nwant one for the snapshot and one for the metadata", strings.Join(got, "\n"))
	}
	// A deleted account is no author.
	t.Setenv("GV_FAKE_GH_INFO", strings.Replace(infoJSON, `{"login":"a"}`, "null", 1))
	if snap, err := FetchSnapshot(context.Background(), pr); err != nil || snap.Info.Author != "" {
		t.Fatalf("ghost author: %+v, %v", snap.Info, err)
	}
}

func TestHashDiff(t *testing.T) {
	text := "diff --git a/a.go b/a.go\nindex 1111111..2222222 100644\n--- a/a.go\n+++ b/a.go\n@@ -1 +1 @@\n-x\n+y\n"
	binary := "diff --git a/img.png b/img.png\nindex 3333333..4444444 100644\nBinary files a/img.png and b/img.png differ\n"
	rebasedText := strings.Replace(text, "1111111..2222222", "5555555..6666666", 1)
	if HashDiff(text+binary) != HashDiff(rebasedText+binary) {
		t.Fatal("a text file's index line must not change the hash")
	}
	changedBinary := strings.Replace(binary, "3333333..4444444", "3333333..7777777", 1)
	if HashDiff(text+binary) == HashDiff(text+changedBinary) {
		t.Fatal("a binary file's new blob must change the hash")
	}
	patch := "diff --git a/img.png b/img.png\nindex 3333333..4444444 100644\nGIT binary patch\nliteral 1\nIcmZ?d00001\n\n"
	if HashDiff(patch) == HashDiff(strings.Replace(patch, "4444444", "8888888", 1)) {
		t.Fatal("a binary patch's new blob must change the hash")
	}
	// A mode change puts the modes on their own lines and none on the index
	// line.
	modeText := "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\nindex 1111111..2222222\n--- a/run.sh\n+++ b/run.sh\n@@ -1 +1 @@\n-x\n+y\n"
	if HashDiff(modeText) != HashDiff(strings.Replace(modeText, "1111111..2222222", "5555555..6666666", 1)) {
		t.Fatal("a mode-changed text file's index line must not change the hash")
	}
	if HashDiff(modeText) == HashDiff(strings.Replace(modeText, "new mode 100755", "new mode 120000", 1)) {
		t.Fatal("a mode-changed text file's new mode must change the hash")
	}
	modeBinary := "diff --git a/img.png b/img.png\nold mode 100644\nnew mode 100755\nindex 3333333..4444444\nBinary files a/img.png and b/img.png differ\n"
	if HashDiff(modeBinary) == HashDiff(strings.Replace(modeBinary, "4444444", "7777777", 1)) {
		t.Fatal("a mode-changed binary file's new blob must change the hash")
	}
	if HashDiff(text) == HashDiff(strings.Replace(text, " 100644\n", " 100755\n", 1)) {
		t.Fatal("the mode on a text file's index line must change the hash")
	}
}

// A thread with more comments than one page holds gets all of them, and
// the paging stays out of what the page receives.
func TestFetchSnapshotPagesComments(t *testing.T) {
	answer := func(out any, body string) error { return json.Unmarshal([]byte(body), out) }
	gql := func(_ context.Context, query string, vars map[string]any, out any) error {
		if strings.Contains(query, "reviewThreads(") {
			return answer(out, `{"viewer":{"login":"me"},"repository":{"status":`+statusJSON+`,"pullRequest":{`+infoJSON+`,"headRefOid":"`+head+`","baseRefName":"main","baseRefOid":"`+base+`","reviews":{"nodes":[]},"reviewThreads":{"pageInfo":{"hasNextPage":false},"nodes":[
				{"id":"T1","path":"a.go","comments":{"pageInfo":{"hasNextPage":true,"endCursor":"c1"},"nodes":[{"id":"1"}]}},
				{"id":"T2","path":"b.go","comments":{"pageInfo":{"hasNextPage":false},"nodes":[{"id":"9"}]}}]}}}}`)
		}
		if vars["id"] != "T1" {
			t.Fatalf("comments of %v fetched", vars["id"])
		}
		if vars["after"] == "c1" {
			return answer(out, `{"node":{"comments":{"pageInfo":{"hasNextPage":true,"endCursor":"c2"},"nodes":[{"id":"2"}]}}}`)
		}
		return answer(out, `{"node":{"comments":{"pageInfo":{"hasNextPage":false},"nodes":[{"id":"3"}]}}}`)
	}
	snap, err := fetchSnapshot(context.Background(), pr, gql)
	if err != nil {
		t.Fatal(err)
	}
	ids := func(th Thread) string {
		out := ""
		for _, c := range th.Comments.Nodes {
			out += c.ID
		}
		return out
	}
	if len(snap.Threads) != 2 || ids(snap.Threads[0]) != "123" || ids(snap.Threads[1]) != "9" || snap.BaseRefOid != base {
		t.Fatalf("snapshot = %+v", snap)
	}
	data, _ := json.Marshal(snap)
	if strings.Contains(string(data), "pageInfo") {
		t.Fatalf("paging leaked: %s", data)
	}
}

// The PR's conversation comments come with the snapshot, every page of
// them, oldest first and submitted, read once however many pages of
// threads there are.
func TestFetchSnapshotReadsConversationComments(t *testing.T) {
	answer := func(out any, body string) error { return json.Unmarshal([]byte(body), out) }
	gql := func(_ context.Context, query string, vars map[string]any, out any) error {
		if strings.Contains(query, "reviewThreads(") {
			if !strings.Contains(query, "comments(first: 100) @skip(if: $paging)") {
				t.Fatalf("query reads no conversation comments: %s", query)
			}
			comments, next := `{"pageInfo":{"hasNextPage":true,"endCursor":"c1"},"nodes":[{"id":"IC1","bodyHTML":"<p>first</p>","author":{"login":"anna"}}]}`, `true,"endCursor":"t1"`
			if vars["paging"] == true {
				comments, next = `null`, `false`
			}
			return answer(out, `{"viewer":{"login":"me"},"repository":{"status":`+statusJSON+`,"pullRequest":{`+infoJSON+`,"id":"PR_1","headRefOid":"`+head+`","baseRefName":"main","baseRefOid":"`+base+`","reviews":{"nodes":[]},"comments":`+comments+`,"reviewThreads":{"pageInfo":{"hasNextPage":`+next+`},"nodes":[]}}}}`)
		}
		if vars["id"] != "PR_1" || vars["after"] != "c1" {
			t.Fatalf("comments fetched with %v", vars)
		}
		return answer(out, `{"node":{"comments":{"pageInfo":{"hasNextPage":false},"nodes":[{"id":"IC2","bodyHTML":"<p>second</p>","author":null}]}}}`)
	}
	snap, err := fetchSnapshot(context.Background(), pr, gql)
	if err != nil {
		t.Fatal(err)
	}
	want := []Comment{
		{ID: "IC1", BodyHTML: "<p>first</p>", State: "SUBMITTED", Author: &Author{Login: "anna"}},
		{ID: "IC2", BodyHTML: "<p>second</p>", State: "SUBMITTED"},
	}
	if !reflect.DeepEqual(snap.Comments, want) {
		t.Fatalf("comments = %+v", snap.Comments)
	}
}

// The snapshot carries the PR's GitHub stack in its Info, by position, each entry with
// its state, review decision and checks; an entry the viewer cannot see is
// left out, and a PR in no stack has none.
func TestFetchSnapshotReadsStack(t *testing.T) {
	stack := `null`
	gql := func(_ context.Context, query string, vars map[string]any, out any) error {
		if !strings.Contains(query, "stack { number baseRefName size entries(") {
			t.Fatalf("query reads no stack: %s", query)
		}
		return json.Unmarshal([]byte(`{"viewer":{"login":"me"},"repository":{"status":`+statusJSON+`,"pullRequest":{`+infoJSON+`,"headRefOid":"`+head+`","baseRefName":"main","baseRefOid":"`+base+`","stack":`+stack+`,"reviews":{"nodes":[]},"reviewThreads":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}`), out)
	}
	snap, err := fetchSnapshot(context.Background(), pr, gql)
	if err != nil || snap.Info.Stack != nil {
		t.Fatalf("no stack: %+v, %v", snap.Info.Stack, err)
	}
	stack = `{"number":7,"baseRefName":"main","size":4,"entries":{"nodes":[
		{"position":2,"pullRequest":{"number":42,"title":"Refresh","state":"OPEN","isDraft":false,"reviewDecision":"APPROVED","commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"SUCCESS"}}}]}}},
		{"position":1,"pullRequest":{"number":41,"title":"Store","state":"MERGED","isDraft":false,"reviewDecision":null,"commits":{"nodes":[{"commit":{"statusCheckRollup":null}}]}}},
		{"position":3,"pullRequest":null},
		{"position":4,"pullRequest":{"number":45,"title":"Delete","state":"OPEN","isDraft":true,"reviewDecision":"REVIEW_REQUIRED","commits":{"nodes":[]}}}]}}`
	snap, err = fetchSnapshot(context.Background(), pr, gql)
	if err != nil {
		t.Fatal(err)
	}
	want := &Stack{Number: 7, BaseRefName: "main", Size: 4, Entries: []StackEntry{
		{Position: 1, Number: 41, Title: "Store", State: "MERGED"},
		{Position: 2, Number: 42, Title: "Refresh", State: "OPEN", ReviewDecision: "APPROVED", Checks: "SUCCESS"},
		{Position: 4, Number: 45, Title: "Delete", State: "OPEN", IsDraft: true, ReviewDecision: "REVIEW_REQUIRED"},
	}}
	if fmt.Sprint(snap.Info.Stack) != fmt.Sprint(want) {
		t.Fatalf("stack\n%+v\nwant\n%+v", snap.Info.Stack, want)
	}
}

// The snapshot's Info carries the PR's status: its state and where its
// reviews, checks and merge stand, worked out as the inbox's rows work them
// out; a merge commit that is not an object id is rejected.
func TestFetchSnapshotReadsStatus(t *testing.T) {
	status := `{` + infoJSON + `,"number":1,"isDraft":false,"mergeable":"MERGEABLE","mergeStateStatus":"BLOCKED","reviewDecision":"CHANGES_REQUESTED",
		"reviewRequests":{"nodes":[{"requestedReviewer":{"__typename":"Team","slug":"web","name":"Web","organization":{"login":"O"}}}]},
		"latestReviews":{"nodes":[{"state":"CHANGES_REQUESTED","author":{"__typename":"User","login":"anna"}},{"state":"COMMENTED","author":{"__typename":"Bot","login":"bot"}}]},
		"latestOpinionatedReviews":{"nodes":[{"state":"CHANGES_REQUESTED","author":{"__typename":"User","login":"anna"}}]},
		"commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"PENDING"}}}]},
		"state":"MERGED","mergedAt":"2026-12-09T10:00:00Z","closedAt":"2026-12-09T10:00:00Z","mergeCommit":{"oid":%q}}`
	oid := head
	gql := func(_ context.Context, query string, vars map[string]any, out any) error {
		if !strings.Contains(query, "status: pullRequest(number: $number) { ...inboxPR") {
			t.Fatalf("query reads no status: %s", query)
		}
		return json.Unmarshal([]byte(`{"viewer":{"login":"me"},"repository":{"status":`+fmt.Sprintf(status, oid)+`,"pullRequest":{`+infoJSON+`,"headRefOid":"`+head+`","baseRefName":"main","baseRefOid":"`+base+`","reviews":{"nodes":[]},"reviewThreads":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}`), out)
	}
	snap, err := fetchSnapshot(context.Background(), pr, gql)
	if err != nil {
		t.Fatal(err)
	}
	st := snap.Info.Status
	if st.State != "MERGED" || *st.MergedAt != "2026-12-09T10:00:00Z" || *st.MergeCommit != head || st.CI != CIRunning || st.Merge != MergeBlocked || st.Blocked.Reason != BlockedChangesRequested {
		t.Fatalf("status = %+v", st)
	}
	want := []Reviewer{{Kind: "user", Login: "anna", State: ReviewChangesRequested}, {Kind: "team", Login: "O/web", Name: "Web", State: ReviewRequested}}
	if fmt.Sprint(st.Reviewers) != fmt.Sprint(want) {
		t.Fatalf("reviewers\n%+v\nwant\n%+v", st.Reviewers, want)
	}
	oid = "HEAD"
	if _, err := fetchSnapshot(context.Background(), pr, gql); err == nil || !strings.Contains(err.Error(), "not a full hex object id") {
		t.Fatalf("merge commit HEAD: %v", err)
	}
}

// Thread, comment and review ids reach request paths on the page: one
// that is not a node id is rejected where it is read.
func TestRejectsMalformedNodeIDs(t *testing.T) {
	for _, c := range []struct{ name, reviews, threads string }{
		{"review", `[{"id":"../prepare"}]`, `[]`},
		{"thread", `[]`, `[{"id":"T1/../../x","comments":{"pageInfo":{"hasNextPage":false},"nodes":[]}}]`},
		{"comment", `[]`, `[{"id":"T1","comments":{"pageInfo":{"hasNextPage":false},"nodes":[{"id":"C1?x=1"}]}}]`},
		{"conversation comment", `[]},"comments":{"pageInfo":{"hasNextPage":false},"nodes":[{"id":"IC1/../x"}]`, `[]`},
	} {
		gql := func(_ context.Context, _ string, _ map[string]any, out any) error {
			return json.Unmarshal([]byte(`{"repository":{"status":`+statusJSON+`,"pullRequest":{`+infoJSON+`,"headRefOid":"`+head+`","baseRefName":"main","baseRefOid":"`+base+`","reviews":{"nodes":`+c.reviews+`},"reviewThreads":{"pageInfo":{"hasNextPage":false},"nodes":`+c.threads+`}}}}`), out)
		}
		if _, err := fetchSnapshot(context.Background(), pr, gql); err == nil || !strings.Contains(err.Error(), "not a node id") {
			t.Fatalf("%s: %v", c.name, err)
		}
	}
}

// A PR or repository GitHub does not have is ErrNotFound, whichever gh call
// reads it, with GitHub's message; any other failure is ErrUnavailable.
// The messages are what gh prints.
func TestNotFound(t *testing.T) {
	calls := map[string]func() error{
		"metadata": func() error { _, err := FetchMetadata(context.Background(), pr); return err },
		"diff":     func() error { _, err := FetchDiff(context.Background(), pr); return err },
		"snapshot": func() error { _, err := FetchSnapshot(context.Background(), pr); return err },
	}
	cases := []struct {
		name, stdout, stderr string
		want                 error
	}{
		{"no PR", "", "GraphQL: Could not resolve to a PullRequest with the number of 9. (repository.pullRequest)", ErrNotFound},
		{"no repo", "", "GraphQL: Could not resolve to a Repository with the name 'o/r'. (repository)", ErrNotFound},
		{"REST 404", "", "gh: Not Found (HTTP 404)", ErrNotFound},
		{"GraphQL NOT_FOUND", `{"data":{"repository":null},"errors":[{"type":"NOT_FOUND","message":"Could not resolve to a Repository with the name 'o/r'."}]}`, "gh: Could not resolve to a Repository with the name 'o/r'.", ErrNotFound},
		{"offline", "", "error connecting to api.github.com", ErrUnavailable},
		{"refused", "", "gh: Sorry, the diff exceeded the maximum number of lines (20000) (HTTP 406)", ErrUnavailable},
	}
	for _, c := range cases {
		for name, call := range calls {
			t.Run(c.name+" "+name, func(t *testing.T) {
				fakeGH(t, "", "")
				t.Setenv("GV_FAKE_GH_FAIL_STDOUT", c.stdout)
				t.Setenv("GV_FAKE_GH_FAIL_STDERR", c.stderr)
				err := call()
				if !errors.Is(err, c.want) || !strings.HasPrefix(err.Error(), c.want.Error()+": ") {
					t.Fatalf("err = %v, want %v", err, c.want)
				}
			})
		}
	}
}

// Commit ids and the base branch from gh go to git as arguments: anything
// that is not a full hex object id, or not a branch name git would take, is
// rejected where it is read.
func TestRejectsMalformedRefs(t *testing.T) {
	for _, oid := range []string{"abc", "--output=/tmp/x", strings.Repeat("A", 40), strings.Repeat("1", 39), "HEAD", ""} {
		fakeGH(t, "", "")
		t.Setenv("GV_FAKE_GH_HEAD", oid)
		if oid == "" {
			continue // the fake's default head
		}
		if _, err := FetchSnapshot(context.Background(), pr); err == nil || !strings.Contains(err.Error(), "not a full hex object id") {
			t.Fatalf("snapshot head %q: %v", oid, err)
		}
	}
	for _, branch := range []string{"main:refs/heads/evil", "*", "a/../b", "a.lock", "-x y"} {
		t.Run("snapshot branch "+branch, func(t *testing.T) {
			fakeGH(t, "", "")
			t.Setenv("GV_FAKE_GH_BRANCH", branch)
			if _, err := FetchSnapshot(context.Background(), pr); err == nil || !strings.Contains(err.Error(), "not a valid branch name") {
				t.Fatalf("snapshot base branch %q: %v", branch, err)
			}
		})
	}
	// Names and the URL reach links and file paths, in the snapshot and the
	// metadata alike.
	for _, c := range []struct{ from, to, want string }{
		{`"name":"R"`, `"name":".."`, "not a valid name"},
		{`"name":"R"`, `"name":"a/b"`, "not a valid name"},
		{`{"login":"O"}`, `{"login":""}`, "not a valid name"},
		{`"url":"https://github.com/O/R/pull/1"`, `"url":"javascript:alert(1)"`, "not a github.com pull request URL"},
	} {
		t.Run("info "+c.to, func(t *testing.T) {
			fakeGH(t, "", "")
			t.Setenv("GV_FAKE_GH_INFO", strings.Replace(infoJSON, c.from, c.to, 1))
			if _, err := FetchSnapshot(context.Background(), pr); err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("snapshot %s: %v", c.to, err)
			}
			if _, err := FetchMetadata(context.Background(), pr); err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("metadata %s: %v", c.to, err)
			}
		})
	}
	cases := []struct {
		name, refs, want string
	}{
		{"good", refs(head, base, "release/1.2"), ""},
		{"short head", refs("abc", base, "main"), "not a full hex object id"},
		{"option as base", refs(head, "-x", "main"), "not a full hex object id"},
		{"refspec destination", refs(head, base, "main:refs/heads/evil"), "not a valid branch name"},
		{"pattern", refs(head, base, "*"), "not a valid branch name"},
		{"parent", refs(head, base, "a/../b"), "not a valid branch name"},
		{"lock", refs(head, base, "a.lock"), "not a valid branch name"},
		{"empty", refs(head, base, ""), "not a valid branch name"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			fakeGH(t, "", "")
			t.Setenv("GV_FAKE_GH_REFS", c.refs)
			_, err := FetchMetadata(context.Background(), pr)
			if c.want == "" && err != nil || c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)) {
				t.Fatalf("err = %v, want %q", err, c.want)
			}
		})
	}
}

func TestDiffMayDiffer(t *testing.T) {
	const head, base, baseOid = "h1", "main", "b1"
	for _, c := range []struct {
		name                   string
		head2, base2, baseOid2 string
		want                   bool
	}{
		{"nothing moved", head, base, baseOid, false},
		{"head moved", "h2", base, baseOid, true},
		{"retargeted", head, "dev", baseOid, true},
		{"base branch moved", head, base, "b2", true},
	} {
		if got := DiffMayDiffer(head, base, baseOid, c.head2, c.base2, c.baseOid2); got != c.want {
			t.Errorf("%s: DiffMayDiffer = %v, want %v", c.name, got, c.want)
		}
	}
}

// SetClosed sends one mutation by the PR's node id: closePullRequest, or
// reopenPullRequest; GitHub's refusal is its error, and an id that is not a
// node id is refused before gh runs.
func TestSetClosed(t *testing.T) {
	fakeGH(t, "", "")
	log := os.Getenv("GV_FAKE_GH_LOG")
	sent := func() []string {
		data, _ := os.ReadFile(log)
		os.Remove(log)
		var out []string
		for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
			var req struct {
				Query     string         `json:"query"`
				Variables map[string]any `json:"variables"`
			}
			if line == "" || json.Unmarshal([]byte(line), &req) != nil {
				continue
			}
			out = append(out, fmt.Sprintf("%s %v", req.Query, req.Variables))
		}
		return out
	}
	if err := SetClosed(context.Background(), "PR_kwDOA1", true); err != nil {
		t.Fatal(err)
	}
	if r := sent(); len(r) != 1 || !strings.Contains(r[0], "closePullRequest(input: {pullRequestId: $id})") || !strings.HasSuffix(r[0], "map[id:PR_kwDOA1]") {
		t.Fatalf("close sent %q", r)
	}
	if err := SetClosed(context.Background(), "PR_kwDOA1", false); err != nil {
		t.Fatal(err)
	}
	if r := sent(); len(r) != 1 || !strings.Contains(r[0], "reopenPullRequest(input: {pullRequestId: $id})") {
		t.Fatalf("reopen sent %q", r)
	}
	if err := SetClosed(context.Background(), "PR/../x", true); err == nil || !strings.Contains(err.Error(), "not a node id") {
		t.Fatalf("bad id: %v", err)
	}
	if r := sent(); len(r) != 0 {
		t.Fatalf("a bad id ran gh: %q", r)
	}
	t.Setenv("GV_FAKE_GH_REFUSE", "Resource not accessible by integration")
	if err := SetClosed(context.Background(), "PR_kwDOA1", true); !errors.Is(err, ErrUnavailable) || !errors.Is(err, ErrRefused) || !strings.Contains(err.Error(), "Resource not accessible") {
		t.Fatalf("refused: %v", err)
	}
}
