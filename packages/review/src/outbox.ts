import type {
	Comment,
	Live,
	OutboxEntry,
	Reviewer,
	Thread,
} from "@graphvim/protocol";

// What the page shows of a write GitHub does not have yet carries an id of
// its own: no write can name it (reply to it, resolve or delete it).
const queuedPrefix = "outbox:";
export const isQueued = (id: string) => id.startsWith(queuedPrefix);

// The PR's writes to GitHub: the daemon's outbox, then the page's own the
// daemon has not answered yet, which the outbox replaces by id.
export const mergeEntries = (
	outbox: readonly OutboxEntry[],
	local: readonly OutboxEntry[],
) => {
	const ids = new Set(outbox.map((entry) => entry.id));
	return [...outbox, ...local.filter((entry) => !ids.has(entry.id))];
};

const escapeHtml = (text: string) =>
	text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// A comment of the viewer's pending review, as GitHub will have it: its
// markdown shown as text until GitHub renders it.
const pendingComment = (
	entry: Pick<OutboxEntry, "id" | "body" | "at">,
	viewer: string,
): Comment => ({
	id: queuedPrefix + entry.id,
	bodyHTML: `<p>${escapeHtml(entry.body ?? "").replace(/\n/g, "<br>")}</p>`,
	createdAt: entry.at,
	url: "",
	state: "PENDING",
	author: { login: viewer },
});

const reviewStates: Record<string, Live["viewerReview"]> = {
	APPROVE: "APPROVED",
	REQUEST_CHANGES: "CHANGES_REQUESTED",
	COMMENT: "COMMENTED",
};

// The viewer among the reviewers once their review is in: an approval or
// change request is their standing review; a comment leaves one standing.
const reviewed = (
	reviewers: Reviewer[],
	viewer: string,
	event: string,
): Reviewer[] => {
	const state =
		event === "APPROVE"
			? "approved"
			: event === "REQUEST_CHANGES"
				? "changes_requested"
				: "commented";
	const me = reviewers.find((r) => r.kind === "user" && r.login === viewer);
	if (!me) return [...reviewers, { kind: "user", login: viewer, state }];
	const keep =
		state === "commented" &&
		(me.state === "approved" || me.state === "changes_requested");
	return reviewers.map((r) => (r === me && !keep ? { ...r, state } : r));
};

// The PR's reviewers as they will be once the viewer's reviews not on
// GitHub yet are in; a failed one is rolled back. Who the viewer is comes
// with the live state, so until then the reviewers are GitHub's.
export const applyReviews = (
	reviewers: Reviewer[],
	viewer: string | undefined,
	entries: readonly OutboxEntry[],
) =>
	viewer === undefined
		? reviewers
		: entries.reduce(
				(next, entry) =>
					entry.kind === "review" && entry.state !== "failed"
						? reviewed(next, viewer, entry.event ?? "COMMENT")
						: next,
				reviewers,
			);

const changeThread = (
	live: Live,
	id: string | undefined,
	change: (thread: Thread) => Thread,
) => ({
	...live,
	threads: live.threads.map((thread) =>
		thread.id === id ? change(thread) : thread,
	),
});

// live with one write applied, as GitHub will have it once it is sent.
function apply(live: Live, entry: OutboxEntry): Live {
	switch (entry.kind) {
		case "thread":
			return {
				...live,
				threads: [
					...live.threads,
					{
						// Once done, the thread its replies in the outbox name.
						id: entry.thread ?? queuedPrefix + entry.id,
						isResolved: false,
						isOutdated: false,
						path: entry.path ?? "",
						diffSide: entry.side ?? "RIGHT",
						line: entry.line ?? null,
						startLine: entry.startLine ?? null,
						originalLine: entry.line ?? null,
						originalStartLine: entry.startLine ?? null,
						comments: {
							nodes: [
								pendingComment(entry, live.viewer),
								// Under the ids the outbox gives them once they are
								// entries of their own (outbox.Entry).
								...(entry.replies ?? []).map((body, i) =>
									pendingComment(
										{ id: `${entry.id}-${i + 1}`, body, at: entry.at },
										live.viewer,
									),
								),
							],
						},
					},
				],
			};
		case "reply":
			return changeThread(live, entry.thread, (thread) => ({
				...thread,
				comments: {
					nodes: [...thread.comments.nodes, pendingComment(entry, live.viewer)],
				},
			}));
		case "resolve":
			return changeThread(live, entry.thread, (thread) => ({
				...thread,
				isResolved: Boolean(entry.resolved),
			}));
		case "delete":
			// GitHub drops a thread with its last comment.
			return {
				...live,
				threads: live.threads.flatMap((thread) => {
					const nodes = thread.comments.nodes.filter(
						(comment) => comment.id !== entry.comment,
					);
					if (nodes.length === thread.comments.nodes.length) return [thread];
					return nodes.length ? [{ ...thread, comments: { nodes } }] : [];
				}),
			};
		case "review":
			return {
				...live,
				viewerReview: reviewStates[entry.event ?? "COMMENT"] ?? "COMMENTED",
				pendingReviewId: "",
				threads: live.threads.map((thread) => ({
					...thread,
					comments: {
						nodes: thread.comments.nodes.map((comment) =>
							comment.state === "PENDING" &&
							comment.author?.login === live.viewer
								? { ...comment, state: "SUBMITTED" }
								: comment,
						),
					},
				})),
			};
		case "comment":
			return {
				...live,
				comments: [...live.comments, pendingComment(entry, live.viewer)],
			};
	}
	// A close, a reopen or a merge: the page shows none of them.
	return live;
}

// The live state from GitHub as it will be once the writes reach GitHub:
// each that has not failed applied, in order. A failed one is not: it is
// rolled back, and the page says why. A thread, reply or comment done whose
// comment the snapshot shows already is not applied twice.
export const applyOutbox = (
	live: Live | undefined,
	entries: readonly OutboxEntry[],
) => {
	if (!live) return live;
	const shown = new Set([
		...live.threads.flatMap((thread) => thread.comments.nodes.map((c) => c.id)),
		...live.comments.map((c) => c.id),
	]);
	return entries.reduce(
		(next, entry) =>
			entry.state === "failed" || (entry.result && shown.has(entry.result))
				? next
				: apply(next, entry),
		live,
	);
};

// What a write does, for the message of one that failed.
export const describeWrite = (entry: OutboxEntry) =>
	({
		thread: `comment on ${entry.path}:${entry.line}`,
		reply: "reply to the thread",
		resolve: entry.resolved ? "resolve the thread" : "unresolve the thread",
		delete: "delete the comment",
		comment: "comment on the PR",
		review: "submit the review",
		close: "close the PR",
		reopen: "reopen the PR",
		merge: "merge the PR",
	})[entry.kind];
