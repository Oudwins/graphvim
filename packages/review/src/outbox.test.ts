import type {
	Comment,
	Live,
	OutboxEntry,
	OutboxWrite,
	Reviewer,
	Thread,
} from "@graphvim/protocol";
import { describe, expect, it } from "vitest";
import { applyOutbox, applyReviews, isQueued, mergeEntries } from "./outbox.ts";

const comment = (id: string, login: string, state: Comment["state"]) => ({
	id,
	bodyHTML: `<p>${id}</p>`,
	createdAt: "2026-03-02T09:00:00Z",
	url: "",
	state,
	author: { login },
});

const thread = (id: string, comments: Comment[]): Thread => ({
	id,
	isResolved: false,
	isOutdated: false,
	path: "src/limits.ts",
	diffSide: "RIGHT",
	line: 4,
	startLine: null,
	originalLine: 4,
	originalStartLine: null,
	comments: { nodes: comments },
});

const live: Live = {
	viewer: "rin",
	headOid: "head",
	baseRefName: "main",
	baseRefOid: "base",
	diffHash: "h",
	viewerReview: "PENDING",
	pendingReviewId: "PRR_1",
	comments: [],
	threads: [
		thread("T1", [
			comment("C1", "kai", "SUBMITTED"),
			comment("C2", "rin", "PENDING"),
		]),
		thread("T2", [comment("C3", "rin", "PENDING")]),
	],
};

const entry = (
	id: string,
	write: OutboxWrite,
	state: OutboxEntry["state"] = "pending",
	more: Partial<OutboxEntry> = {},
): OutboxEntry => ({
	...write,
	id,
	pr: { owner: "acme", repo: "widgets", number: 7 },
	state,
	at: "2026-03-02T10:00:00Z",
	...more,
});

const shape = (next: Live | undefined) =>
	next?.threads.map(
		(t) =>
			`${t.id}${t.isResolved ? " resolved" : ""}: ${t.comments.nodes.map((c) => `${c.id} ${c.state}`).join(", ")}`,
	);

describe("applyOutbox", () => {
	it("shows a new thread, a reply, a resolve and a delete at once", () => {
		const next = applyOutbox(live, [
			entry("w1", {
				kind: "thread",
				path: "src/limits.ts",
				line: 9,
				side: "LEFT",
				startLine: 7,
				body: "a <b> & c\nd",
			}),
			entry("w2", { kind: "reply", thread: "T1", body: "agreed" }, "sending"),
			entry("w3", { kind: "resolve", thread: "T1", resolved: true }),
			entry("w4", { kind: "delete", comment: "C3" }),
		]);
		expect(shape(next)).toEqual([
			"T1 resolved: C1 SUBMITTED, C2 PENDING, outbox:w2 PENDING",
			"outbox:w1: outbox:w1 PENDING",
		]);
		const added = next?.threads[1];
		expect(added).toMatchObject({
			path: "src/limits.ts",
			diffSide: "LEFT",
			line: 9,
			startLine: 7,
		});
		expect(added?.comments.nodes[0]).toMatchObject({
			bodyHTML: "<p>a &#60;b&#62; &#38; c<br>d</p>",
			author: { login: "rin" },
		});
		expect(isQueued(added?.id ?? "")).toBe(true);
		expect(isQueued("T1")).toBe(false);
	});

	it("keeps a new thread's replies in it as they become writes of their own", () => {
		const write = { kind: "thread" as const, path: "src/limits.ts", line: 9 };
		const before = applyOutbox({ ...live, threads: [] }, [
			entry("w1", { ...write, body: "a", replies: ["b", "c"] }),
		]);
		expect(shape(before)).toEqual([
			"outbox:w1: outbox:w1 PENDING, outbox:w1-1 PENDING, outbox:w1-2 PENDING",
		]);
		const after = applyOutbox({ ...live, threads: [] }, [
			entry("w1", { ...write, body: "a", thread: "T9" }, "done", {
				result: "C9",
			}),
			entry("w1-1", { kind: "reply", thread: "T9", body: "b" }, "sending"),
			entry("w1-2", { kind: "reply", thread: "T9", body: "c" }),
		]);
		expect(shape(after)).toEqual([
			"T9: outbox:w1 PENDING, outbox:w1-1 PENDING, outbox:w1-2 PENDING",
		]);
	});

	it("shows a comment on the PR's conversation at once, and once GitHub has it only GitHub's", () => {
		const write = entry("w1", { kind: "comment", body: "ship it" });
		const next = applyOutbox(
			{ ...live, comments: [comment("IC1", "kai", "SUBMITTED")] },
			[write],
		);
		expect(next?.comments.map((c) => `${c.id} ${c.state}`)).toEqual([
			"IC1 SUBMITTED",
			"outbox:w1 PENDING",
		]);
		const done = { ...write, state: "done" as const, result: "IC2" };
		const fetched = {
			...live,
			comments: [
				comment("IC1", "kai", "SUBMITTED"),
				comment("IC2", "rin", "SUBMITTED"),
			],
		};
		expect(applyOutbox(fetched, [done])?.comments.map((c) => c.id)).toEqual([
			"IC1",
			"IC2",
		]);
		expect(
			applyOutbox(live, [{ ...write, state: "failed" }])?.comments,
		).toEqual([]);
	});

	it("submits the viewer's pending comments with the review, not later ones", () => {
		const next = applyOutbox(live, [
			entry("w1", { kind: "review", event: "APPROVE", body: "" }),
			entry("w2", { kind: "reply", thread: "T2", body: "after" }),
		]);
		expect(next?.viewerReview).toBe("APPROVED");
		expect(next?.pendingReviewId).toBe("");
		expect(shape(next)).toEqual([
			"T1: C1 SUBMITTED, C2 SUBMITTED",
			"T2: C3 SUBMITTED, outbox:w2 PENDING",
		]);
	});

	it("shows the viewer's review among the reviewers at once", () => {
		const review = (
			event: "APPROVE" | "REQUEST_CHANGES" | "COMMENT",
			reviewers: Reviewer[],
			state: OutboxEntry["state"] = "pending",
		) =>
			applyReviews(reviewers, live.viewer, [
				entry("w1", { kind: "review", event, body: "" }, state),
			]);
		const kai = { kind: "user", login: "kai", state: "approved" } as const;
		const rin = { kind: "user", login: "rin", state: "requested" } as const;
		expect(review("APPROVE", [rin, kai])).toEqual([
			{ ...rin, state: "approved" },
			kai,
		]);
		expect(review("REQUEST_CHANGES", [kai])).toEqual([
			kai,
			{ kind: "user", login: "rin", state: "changes_requested" },
		]);
		// A comment leaves a standing approval standing.
		expect(review("COMMENT", [{ ...rin, state: "approved" }])).toEqual([
			{ ...rin, state: "approved" },
		]);
		// A failed review is rolled back; before the viewer is known, the
		// reviewers are GitHub's.
		expect(review("APPROVE", [rin], "failed")).toEqual([rin]);
		expect(
			applyReviews([rin], undefined, [
				entry("w1", { kind: "review", event: "APPROVE", body: "" }),
			]),
		).toEqual([rin]);
	});

	it("rolls back a failed write", () => {
		const next = applyOutbox(live, [
			entry("w1", { kind: "resolve", thread: "T1", resolved: true }, "failed", {
				error: "GitHub refused",
			}),
		]);
		expect(next).toBe(live);
	});

	it("does not show a done thread twice once the snapshot has it", () => {
		const done = entry(
			"w1",
			{ kind: "reply", thread: "T2", body: "x" },
			"done",
			{
				result: "C9",
			},
		);
		expect(shape(applyOutbox(live, [done]))?.[1]).toBe(
			"T2: C3 PENDING, outbox:w1 PENDING",
		);
		const refreshed = {
			...live,
			threads: [
				live.threads[0],
				thread("T2", [
					comment("C3", "rin", "PENDING"),
					comment("C9", "rin", "PENDING"),
				]),
			],
		};
		expect(shape(applyOutbox(refreshed, [done]))?.[1]).toBe(
			"T2: C3 PENDING, C9 PENDING",
		);
	});

	it("changes nothing for writes the page does not show, or before live", () => {
		const writes = [
			entry("w1", { kind: "merge", method: "SQUASH" }),
			entry("w2", { kind: "close", node: "PR_7" }),
		];
		expect(applyOutbox(live, writes)).toBe(live);
		expect(applyOutbox(undefined, writes)).toBeUndefined();
	});
});

describe("mergeEntries", () => {
	it("keeps the daemon's entry over the page's own with its id", () => {
		const server = [entry("w1", { kind: "comment", body: "a" }, "sending")];
		const local = [
			entry("w1", { kind: "comment", body: "a" }),
			entry("w2", { kind: "comment", body: "b" }),
		];
		expect(
			mergeEntries(server, local).map((e) => `${e.id} ${e.state}`),
		).toEqual(["w1 sending", "w2 pending"]);
	});
});
