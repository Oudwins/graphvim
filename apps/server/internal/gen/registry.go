package gen

import (
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/api"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/all"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
)

// Schemas for git types: git owns the structs, these only add the string
// enums to the generated TS (git does not validate with Zog).
var (
	fileSchema = z.Struct(z.Shape{
		"status": z.String().OneOf([]string{"added", "deleted", "modified", "renamed", "copied", "typechanged"}),
	})
	lineSchema = z.Struct(z.Shape{
		"t": z.String().OneOf([]string{"+", "-", " "}),
	})
)

// Schemas for the GitHub enums the page branches on.
var (
	diffSide = []string{"LEFT", "RIGHT"}

	liveSchema = z.Struct(z.Shape{
		"viewerReview": z.String().OneOf([]string{"", "PENDING", "COMMENTED", "APPROVED", "CHANGES_REQUESTED", "DISMISSED"}),
	})
	threadSchema = z.Struct(z.Shape{
		"diffSide": z.String().OneOf(diffSide),
	})
	commentSchema = z.Struct(z.Shape{
		"state": z.String().OneOf([]string{"PENDING", "SUBMITTED"}),
	})
	addThreadSchema = z.Struct(z.Shape{
		"side":      z.String().OneOf(diffSide),
		"startSide": z.Ptr(z.String().OneOf(diffSide)),
	})
	submitReviewSchema = z.Struct(z.Shape{
		"event": z.String().OneOf([]string{"APPROVE", "REQUEST_CHANGES", "COMMENT"}),
	})
)

// Schemas for the doc API enums.
var (
	diffKinds     = []string{prs.DiffNew, prs.DiffUnchanged, prs.DiffChanged}
	prepareSchema = z.Struct(z.Shape{
		"diff": z.String().OneOf(diffKinds),
	})
	baseEventSchema = z.Struct(z.Shape{
		"diff": z.String().OneOf([]string{prs.DiffNew, prs.DiffChanged}),
	})
)

// Schemas for the inbox enums.
var (
	inboxGroupSchema = z.Struct(z.Shape{
		"id": z.String().OneOf(inbox.Groups),
	})
	inboxPRSchema = z.Struct(z.Shape{
		"group": z.String().OneOf(inbox.Groups),
		"ci":    z.String().OneOf([]string{inbox.CIPassed, inbox.CIFailed, inbox.CIRunning, inbox.CINone}),
		"merge": z.String().OneOf([]string{inbox.MergeReady, inbox.MergeBehind, inbox.MergeConflicts, inbox.MergeBlocked, inbox.MergeDraft, inbox.MergeUnknown}),
		"doc":   z.String().OneOf([]string{inbox.DocNone, inbox.DocWritten, inbox.DocStale}),
	})
	reviewerSchema = z.Struct(z.Shape{
		"kind":  z.String().OneOf([]string{"user", "team"}),
		"state": z.String().OneOf([]string{inbox.ReviewApproved, inbox.ReviewChangesRequested, inbox.ReviewCommented, inbox.ReviewRequested}),
	})
	blockedSchema = z.Struct(z.Shape{
		"reason": z.String().OneOf([]string{inbox.BlockedChangesRequested, inbox.BlockedChecksFailing, inbox.BlockedApprovalRequired, inbox.BlockedChecksRunning, inbox.BlockedOther}),
	})
	activitySchema = z.Struct(z.Shape{
		"kind": z.String().OneOf([]string{inbox.ActivityApproved, inbox.ActivityChangesRequested, inbox.ActivityCommented, inbox.ActivityReviewed, inbox.ActivityCommitted}),
	})
	snoozeKinds  = []string{inbox.SnoozeTime, inbox.SnoozeActivity}
	snoozeSchema = z.Struct(z.Shape{
		"kind": z.String().OneOf(snoozeKinds),
	})
	wokeSchema = z.Struct(z.Shape{
		"reason": z.String().OneOf(snoozeKinds),
	})
)

// DefaultRegistry is every type written to packages/protocol/src. Add a
// type with one Register call; a new group name adds a new <group>.gen.ts.
func DefaultRegistry() *Registry {
	reg := &Registry{}

	reg.Register("File", "doc", reflect.TypeOf(git.File{}), fileSchema)
	reg.Register("Hunk", "doc", reflect.TypeOf(git.Hunk{}), nil)
	reg.Register("Line", "doc", reflect.TypeOf(git.Line{}), lineSchema)
	reg.Register("PrKey", "doc", reflect.TypeOf(paths.PR{}), nil)
	reg.Register("Pr", "doc", reflect.TypeOf(doc.Pr{}), nil)
	reg.Register("SnapshotPr", "doc", reflect.TypeOf(doc.SnapshotPr{}), nil)
	reg.Register("Tab", "doc", reflect.TypeOf(doc.Tab{}), nil)
	reg.Register("Doc", "doc", reflect.TypeOf(doc.Doc{}), nil)
	reg.Register("Snapshot", "doc", reflect.TypeOf(doc.Snapshot{}), nil)
	reg.Register("SnapshotIssue", "doc", reflect.TypeOf(doc.SnapshotIssue{}), nil)

	reg.Register("Ref", "blocks", reflect.TypeOf(catalog.Ref{}), catalog.RefSchema())
	reg.Register("Code", "blocks", reflect.TypeOf(catalog.Code{}), catalog.CodeSchema())

	// Live review state from GitHub and the bodies of the routes that change it.
	reg.Register("Live", "api", reflect.TypeOf(github.Snapshot{}), liveSchema)
	reg.Register("Thread", "api", reflect.TypeOf(github.Thread{}), threadSchema)
	reg.Register("ThreadComments", "api", reflect.TypeOf(github.ThreadComments{}), nil)
	reg.Register("Comment", "api", reflect.TypeOf(github.Comment{}), commentSchema)
	reg.Register("Author", "api", reflect.TypeOf(github.Author{}), nil)
	reg.Register("AddThreadInput", "api", reflect.TypeOf(api.AddThreadInput{}), addThreadSchema)
	reg.Register("AddReplyInput", "api", reflect.TypeOf(api.AddReplyInput{}), nil)
	reg.Register("ResolveThreadInput", "api", reflect.TypeOf(api.ResolveThreadInput{}), nil)
	reg.Register("AddCommentInput", "api", reflect.TypeOf(api.AddCommentInput{}), nil)
	reg.Register("SubmitReviewInput", "api", reflect.TypeOf(api.SubmitReviewInput{}), submitReviewSchema)

	// Doc API: health, PR index, prepare, doc writes and their SSE events.
	reg.Register("Health", "api", reflect.TypeOf(api.Health{}), nil)
	reg.Register("PRSummary", "api", reflect.TypeOf(api.PRSummary{}), nil)
	reg.Register("PrepareInput", "api", reflect.TypeOf(api.PrepareInput{}), nil)
	reg.Register("PrepareResult", "api", reflect.TypeOf(api.PrepareResult{}), prepareSchema)
	reg.Register("PutTabInput", "api", reflect.TypeOf(api.PutTabInput{}), nil)
	reg.Register("MoveBlockInput", "api", reflect.TypeOf(api.MoveBlockInput{}), nil)
	reg.Register("ValidationError", "api", reflect.TypeOf(api.ValidationError{}), nil)
	reg.Register("Issue", "api", reflect.TypeOf(catalog.Issue{}), nil)
	reg.Register("DocEvent", "api", reflect.TypeOf(api.DocEvent{}), nil)
	reg.Register("BaseEvent", "api", reflect.TypeOf(api.BaseEvent{}), baseEventSchema)

	// GET /api/config: the user's config file, passed through.
	reg.Register("Config", "api", reflect.TypeOf(api.Config{}), nil)

	// The inbox: GET /api/inbox and the answer of PUT and DELETE .../snooze and POST .../close and .../reopen; SnoozeInput is the body of PUT.
	reg.Register("Inbox", "inbox", reflect.TypeOf(inbox.Inbox{}), nil)
	reg.Register("InboxGroup", "inbox", reflect.TypeOf(inbox.Group{}), inboxGroupSchema)
	reg.Register("InboxPR", "inbox", reflect.TypeOf(inbox.PR{}), inboxPRSchema)
	reg.Register("Person", "inbox", reflect.TypeOf(github.Person{}), nil)
	reg.Register("Reviewer", "inbox", reflect.TypeOf(inbox.Reviewer{}), reviewerSchema)
	reg.Register("Blocked", "inbox", reflect.TypeOf(inbox.Blocked{}), blockedSchema)
	reg.Register("Activity", "inbox", reflect.TypeOf(inbox.Activity{}), activitySchema)
	reg.Register("Snooze", "inbox", reflect.TypeOf(inbox.Snooze{}), snoozeSchema)
	reg.Register("Woke", "inbox", reflect.TypeOf(inbox.Woke{}), wokeSchema)
	reg.Register("SnoozeInput", "inbox", reflect.TypeOf(inbox.SnoozeInput{}), snoozeSchema)

	reg.RegisterBlocks()
	return reg
}
