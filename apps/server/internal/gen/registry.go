package gen

import (
	"reflect"

	z "github.com/Oudwins/zog"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/api"
	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/all"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/outbox"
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
	statusSchema = z.Struct(z.Shape{
		"state": z.String().OneOf([]string{"OPEN", "MERGED", "CLOSED"}),
		"ci":    z.String().OneOf(ciStates),
		"merge": z.String().OneOf(mergeStates),
	})
	stackEntrySchema = z.Struct(z.Shape{
		"state":          z.String().OneOf([]string{"OPEN", "MERGED", "CLOSED"}),
		"reviewDecision": z.String().OneOf([]string{"", "APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"}),
		"checks":         z.String().OneOf([]string{"", "SUCCESS", "FAILURE", "ERROR", "PENDING", "EXPECTED"}),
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
	mergeMethod = z.String().OneOf([]string{"MERGE", "SQUASH", "REBASE"})
	mergeSchema = z.Struct(z.Shape{
		"method": mergeMethod,
	})
)

// Schemas for the outbox's enums: a write and an entry, which holds one.
var (
	outboxWriteShape = z.Shape{
		"kind":      z.String().OneOf(outbox.Kinds),
		"side":      z.String().OneOf(diffSide),
		"startSide": z.Ptr(z.String().OneOf(diffSide)),
		"event":     z.String().OneOf([]string{"APPROVE", "REQUEST_CHANGES", "COMMENT"}),
		"method":    mergeMethod,
	}
	outboxWriteSchema = z.Struct(outboxWriteShape)
	outboxEntrySchema = z.Struct(z.Shape{
		"kind":      outboxWriteShape["kind"],
		"side":      outboxWriteShape["side"],
		"startSide": outboxWriteShape["startSide"],
		"event":     outboxWriteShape["event"],
		"method":    outboxWriteShape["method"],
		"state":     z.String().OneOf(outbox.States),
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
	checkoutSchema = z.Struct(z.Shape{
		"state": z.String().OneOf([]string{prs.CheckoutNone, prs.CheckoutQueued, prs.CheckoutCloning, prs.CheckoutFetching, prs.CheckoutReady, prs.CheckoutFailed, prs.CheckoutRemoved}),
	})
)

// Where a PR's checks and merge stand, in the inbox's rows and the PR's status.
var (
	ciStates    = []string{github.CIPassed, github.CIFailed, github.CIRunning, github.CINone}
	mergeStates = []string{github.MergeReady, github.MergeBehind, github.MergeConflicts, github.MergeBlocked, github.MergeDraft, github.MergeUnknown}
)

// Schemas for the inbox enums.
var (
	inboxPRSchema = z.Struct(z.Shape{
		"ci":    z.String().OneOf(ciStates),
		"merge": z.String().OneOf(mergeStates),
		"doc":   z.String().OneOf([]string{inbox.DocNone, inbox.DocWritten, inbox.DocStale}),
	})
	reviewerSchema = z.Struct(z.Shape{
		"kind":  z.String().OneOf([]string{"user", "team"}),
		"state": z.String().OneOf([]string{github.ReviewApproved, github.ReviewChangesRequested, github.ReviewCommented, github.ReviewRequested}),
	})
	blockedSchema = z.Struct(z.Shape{
		"reason": z.String().OneOf([]string{github.BlockedChangesRequested, github.BlockedChecksFailing, github.BlockedApprovalRequired, github.BlockedChecksRunning, github.BlockedOther}),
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

// Schemas for the agent chat's enums.
var (
	chatEventSchema = z.Struct(z.Shape{
		"type":   z.String().OneOf([]string{agents.EventChat, agents.EventTurnQueued, agents.EventTurnRemoved, agents.EventTurnStarted, agents.EventItemStarted, agents.EventItemDelta, agents.EventItemUpdated, agents.EventItemCompleted, agents.EventTurnEnded}),
		"status": z.String().OneOf([]string{"", agents.TurnCompleted, agents.TurnInterrupted, agents.TurnFailed}),
	})
	chatStateSchema = z.Struct(z.Shape{
		"status": z.String().OneOf([]string{agents.StatusIdle, agents.StatusRunning, agents.StatusFailed}),
	})
	chatItemSchema = z.Struct(z.Shape{
		"kind":   z.String().OneOf([]string{agents.KindText, agents.KindReasoning, agents.KindPlan, agents.KindTool, agents.KindBlocks, agents.KindCite}),
		"status": z.String().OneOf([]string{"", agents.ToolPending, agents.ToolInProgress, agents.ToolCompleted, agents.ToolFailed}),
	})
	citeSchema = z.Struct(z.Shape{
		"side": z.String().OneOf(diffSide),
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
	reg.Register("Stack", "doc", reflect.TypeOf(github.Stack{}), nil)
	reg.Register("StackEntry", "doc", reflect.TypeOf(github.StackEntry{}), stackEntrySchema)
	reg.Register("Status", "doc", reflect.TypeOf(github.Status{}), statusSchema)
	reg.Register("Tab", "doc", reflect.TypeOf(doc.Tab{}), nil)
	reg.Register("Doc", "doc", reflect.TypeOf(doc.Doc{}), nil)
	reg.Register("Snapshot", "doc", reflect.TypeOf(doc.Snapshot{}), nil)
	reg.Register("SnapshotIssue", "doc", reflect.TypeOf(doc.SnapshotIssue{}), nil)
	reg.Register("TabHistory", "doc", reflect.TypeOf(doc.TabHistory{}), nil)
	reg.Register("TabVersion", "doc", reflect.TypeOf(doc.TabVersion{}), nil)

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
	reg.Register("DeleteCommentInput", "api", reflect.TypeOf(api.DeleteCommentInput{}), nil)
	reg.Register("MergeInput", "api", reflect.TypeOf(api.MergeInput{}), mergeSchema)

	// The outbox: the answer of every write to GitHub and of DELETE
	// .../outbox/{id} and POST .../outbox/{id}/retry, and the "outbox" event.
	reg.Register("Outbox", "api", reflect.TypeOf(outbox.View{}), nil)
	reg.Register("OutboxEntry", "api", reflect.TypeOf(outbox.Entry{}), outboxEntrySchema)
	reg.Register("OutboxWrite", "api", reflect.TypeOf(outbox.Write{}), outboxWriteSchema)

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
	// The SSE "checkout" event: the PR's checkout status.
	reg.Register("Checkout", "api", reflect.TypeOf(prs.Checkout{}), checkoutSchema)

	// The page's view state: in the document (Snapshot.view), the "view" SSE
	// event, and the body of PATCH .../view.
	reg.Register("View", "doc", reflect.TypeOf(doc.View{}), nil)
	reg.Register("ViewState", "doc", reflect.TypeOf(doc.ViewState{}), nil)
	reg.Register("SuggestionReply", "doc", reflect.TypeOf(doc.SuggestionReply{}), nil)
	reg.Register("ViewInput", "api", reflect.TypeOf(api.ViewInput{}), nil)

	// GET /api/config: the user's config file, passed through.
	reg.Register("Config", "api", reflect.TypeOf(api.Config{}), nil)

	// The inbox: GET /api/inbox and the answer of PUT and DELETE .../snooze and POST .../close and .../reopen; SnoozeInput is the body of PUT.
	// GET /api/inbox/events pushes the Inbox as its "inbox" events.
	reg.Register("Inbox", "inbox", reflect.TypeOf(inbox.Inbox{}), nil)
	reg.Register("InboxGroup", "inbox", reflect.TypeOf(inbox.Group{}), nil)
	reg.Register("InboxPR", "inbox", reflect.TypeOf(inbox.PR{}), inboxPRSchema)
	reg.Register("Person", "inbox", reflect.TypeOf(github.Person{}), nil)
	reg.Register("InboxStack", "inbox", reflect.TypeOf(github.InboxStack{}), nil)
	reg.Register("Reviewer", "inbox", reflect.TypeOf(github.Reviewer{}), reviewerSchema)
	reg.Register("Blocked", "inbox", reflect.TypeOf(github.Blocked{}), blockedSchema)
	reg.Register("Activity", "inbox", reflect.TypeOf(inbox.Activity{}), activitySchema)
	reg.Register("Snooze", "inbox", reflect.TypeOf(inbox.Snooze{}), snoozeSchema)
	reg.Register("Woke", "inbox", reflect.TypeOf(inbox.Woke{}), wokeSchema)
	reg.Register("SnoozeInput", "inbox", reflect.TypeOf(inbox.SnoozeInput{}), snoozeSchema)
	reg.Register("CloseInput", "inbox", reflect.TypeOf(api.CloseInput{}), nil)

	// The agent chat: GET .../chat/events streams ChatEvents; the bodies of
	// its routes; GET /api/agents.
	reg.Register("ChatEvent", "chat", reflect.TypeOf(agents.Event{}), chatEventSchema)
	reg.Register("ChatState", "chat", reflect.TypeOf(agents.ChatState{}), chatStateSchema)
	reg.Register("ChatItem", "chat", reflect.TypeOf(agents.Item{}), chatItemSchema)
	reg.Register("ChatModel", "chat", reflect.TypeOf(agents.Model{}), nil)
	reg.Register("ChatCommand", "chat", reflect.TypeOf(agents.Command{}), nil)
	reg.Register("PlanStep", "chat", reflect.TypeOf(agents.PlanStep{}), nil)
	reg.Register("TurnContext", "chat", reflect.TypeOf(agents.TurnContext{}), nil)
	reg.Register("Screen", "chat", reflect.TypeOf(agents.Screen{}), nil)
	reg.Register("ScreenLines", "chat", reflect.TypeOf(agents.ScreenLines{}), nil)
	reg.Register("ScreenGraph", "chat", reflect.TypeOf(agents.ScreenGraph{}), nil)
	reg.Register("Cite", "chat", reflect.TypeOf(agents.Cite{}), citeSchema)
	reg.Register("TurnInput", "chat", reflect.TypeOf(api.TurnInput{}), nil)
	reg.Register("ImageInput", "chat", reflect.TypeOf(api.ImageInput{}), nil)
	reg.Register("ChatImage", "chat", reflect.TypeOf(agents.Image{}), nil)
	reg.Register("AgentInput", "chat", reflect.TypeOf(api.AgentInput{}), nil)
	reg.Register("VersionInput", "chat", reflect.TypeOf(api.VersionInput{}), nil)
	reg.Register("PinInput", "chat", reflect.TypeOf(api.PinInput{}), nil)
	reg.Register("Agents", "chat", reflect.TypeOf(api.Agents{}), nil)

	reg.RegisterBlocks()
	return reg
}
