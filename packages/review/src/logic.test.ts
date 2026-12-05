import type {
	Hunk,
	Live,
	SnapshotIssue,
	SnapshotPr,
	Tab,
	Thread,
} from "@graphvim/protocol";
import { describe, expect, it } from "vitest";
import { sliceOf } from "./code/slice.ts";
import { isTest, progress, visibleBlocks, visibleTabs } from "./state.ts";
import {
	anchorThreads,
	commitOid,
	ownPending,
	pendingCount,
	pickThread,
	prChanged,
	sameDiff,
} from "./threads/logic.ts";
import { yankText } from "./yank.ts";

// @@ -10,5 +10,6 @@
const hunk: Hunk = {
	id: "h1",
	path: "src/a.ts",
	header: "@@ -10,5 +10,6 @@",
	context: "function a()",
	lines: [
		{ t: " ", o: 10, n: 10, text: "a" },
		{ t: "-", o: 11, text: "old b" },
		{ t: "-", o: 12, text: "old c" },
		{ t: "+", n: 11, text: "b" },
		{ t: "+", n: 12, text: "c" },
		{ t: "+", n: 13, text: "d" },
		{ t: " ", o: 13, n: 14, text: "e" },
		{ t: "-", o: 14, text: "f" },
		{ t: " ", o: 15, n: 15, text: "g" },
	],
};

// A file the PR deletes: only old line numbers.
const deletion: Hunk = {
	id: "h2",
	path: "src/gone.ts",
	header: "@@ -1,3 +0,0 @@",
	context: "",
	lines: [
		{ t: "-", o: 1, text: "x" },
		{ t: "-", o: 2, text: "y" },
		{ t: "-", o: 3, text: "z" },
	],
};

const pr: SnapshotPr = {
	key: { owner: "o", repo: "r", number: 1 },
	generation: "g1",
	owner: "o",
	repo: "r",
	number: 1,
	url: "",
	title: "",
	bodyHTML: "",
	author: "",
	baseRefName: "main",
	headRefName: "f",
	baseRefOid: "base-1",
	headOid: "head-1",
	mergeBaseOid: "base",
	diffHash: "hash-1",
	additions: 0,
	deletions: 0,
};

const thread = (over: Partial<Thread>): Thread => ({
	id: "t",
	isResolved: false,
	isOutdated: false,
	path: "src/a.ts",
	diffSide: "RIGHT",
	line: 11,
	startLine: null,
	originalLine: 11,
	originalStartLine: null,
	comments: { nodes: [] },
	...over,
});

const live = (over: Partial<Live>): Live => ({
	viewer: "me",
	headOid: "head-1",
	baseRefName: "main",
	baseRefOid: "base-1",
	diffHash: "hash-1",
	viewerReview: "",
	pendingReviewId: "",
	threads: [],
	...over,
});

describe("sliceOf", () => {
	it("is the whole hunk without lines", () => {
		expect(sliceOf(hunk)).toEqual({ from: 0, to: 8 });
		expect(sliceOf(hunk, [])).toEqual({ from: 0, to: 8 });
	});

	it("picks by new line numbers and takes the deletions an addition replaces", () => {
		expect(sliceOf(hunk, [11, 12])).toEqual({
			from: 1,
			to: 4,
			range: [11, 12],
		});
	});

	it("does not reach back over context", () => {
		expect(sliceOf(hunk, [14, 15])).toEqual({
			from: 6,
			to: 8,
			range: [14, 15],
		});
	});

	it("starts at a context line without taking anything before it", () => {
		expect(sliceOf(hunk, [10, 10])).toEqual({
			from: 0,
			to: 0,
			range: [10, 10],
		});
	});

	it("does not take deletions before a context line", () => {
		expect(sliceOf(hunk, [15, 15])).toEqual({
			from: 8,
			to: 8,
			range: [15, 15],
		});
	});

	it("falls back to old line numbers for removed code, taking only its range", () => {
		expect(sliceOf(deletion, [2, 3])).toEqual({
			from: 1,
			to: 2,
			range: [2, 3],
		});
		expect(sliceOf(deletion, [1, 1])).toEqual({
			from: 0,
			to: 0,
			range: [1, 1],
		});
	});

	it("prefers new numbers when both sides match", () => {
		// 13 is "d" on the new side and "e" on the old side.
		expect(sliceOf(hunk, [13, 13])).toEqual({
			from: 5,
			to: 5,
			range: [13, 13],
		});
	});

	it("is undefined for lines not in the hunk", () => {
		expect(sliceOf(hunk, [40, 50])).toBeUndefined();
	});
});

describe("anchorThreads", () => {
	it("puts a thread under its line by side, number and path", () => {
		const right = thread({ id: "r", line: 12 });
		const left = thread({ id: "l", diffSide: "LEFT", line: 11 });
		const { byAnchor, orphans } = anchorThreads([right, left], [hunk]);
		expect(byAnchor.get("RIGHT:12:src/a.ts")).toEqual([right]);
		expect(byAnchor.get("LEFT:11:src/a.ts")).toEqual([left]);
		expect(orphans).toEqual([]);
	});

	it("puts a LEFT thread on an unchanged line under that line", () => {
		const left = thread({ id: "l", diffSide: "LEFT", line: 13 });
		const { byAnchor, orphans } = anchorThreads([left], [hunk]);
		expect(byAnchor.get("RIGHT:14:src/a.ts")).toEqual([left]);
		expect(orphans).toEqual([]);
	});

	it("anchors a multi-line thread on its last line", () => {
		const range = thread({ id: "m", startLine: 11, line: 13 });
		expect(
			anchorThreads([range], [hunk]).byAnchor.get("RIGHT:13:src/a.ts"),
		).toEqual([range]);
	});

	it("keeps threads on one line together", () => {
		const a = thread({ id: "a" });
		const b = thread({ id: "b" });
		expect(
			anchorThreads([a, b], [hunk]).byAnchor.get("RIGHT:11:src/a.ts"),
		).toEqual([a, b]);
	});

	it("orphans outdated threads and lines outside the diff", () => {
		const outdated = thread({ id: "o", line: null, isOutdated: true });
		const elsewhere = thread({ id: "e", line: 99 });
		const wrongSide = thread({
			id: "w",
			diffSide: "LEFT",
			line: 11,
			path: "x.ts",
		});
		expect(
			anchorThreads([outdated, elsewhere, wrongSide], [hunk]).orphans,
		).toEqual([outdated, elsewhere, wrongSide]);
	});

	it("matches GitHub's paths only against hunks stored under the real name", () => {
		// A name with the byte 0xff is stored `a\xff.txt`; the valid name
		// `a\xff.txt` is stored `a\\xff.txt`. GitHub calls the second one
		// `a\xff.txt`.
		const invalid = { ...hunk, id: "bad", path: "a\\xff.txt" };
		const literal = { ...hunk, id: "lit", path: "a\\\\xff.txt" };
		const onLiteral = thread({ id: "l", path: "a\\xff.txt", line: 12 });
		const { byAnchor, orphans } = anchorThreads(
			[onLiteral],
			[invalid, literal],
		);
		expect(byAnchor.size).toBe(0);
		expect(orphans).toEqual([onLiteral]);
	});
});

describe("commitOid", () => {
	it("uses the document's head without live state", () => {
		expect(commitOid(pr, undefined)).toBe("head-1");
	});

	it("moves to the new head when the diff is the same", () => {
		const moved = live({ headOid: "head-2" });
		expect(sameDiff(pr, moved)).toBe(true);
		expect(commitOid(pr, moved)).toBe("head-2");
		expect(prChanged(pr, moved)).toBe(false);
	});

	it("stays on the document's head when the diff changed", () => {
		const changed = live({ headOid: "head-2", diffHash: "hash-2" });
		expect(commitOid(pr, changed)).toBe("head-1");
		expect(prChanged(pr, changed)).toBe(true);
	});

	it("never calls diffs the same without a document hash", () => {
		const { diffHash: _, ...unhashed } = pr;
		const moved = live({ headOid: "head-2" });
		expect(sameDiff(unhashed, moved)).toBe(false);
		expect(commitOid(unhashed, moved)).toBe("head-1");
	});

	it("is unchanged while the head and base are the same", () => {
		expect(prChanged(pr, live({ diffHash: "other" }))).toBe(false);
		expect(prChanged(pr, undefined)).toBe(false);
	});

	it("is changed when the PR is retargeted to another base branch", () => {
		const retargeted = live({ baseRefName: "release", diffHash: "hash-2" });
		expect(prChanged(pr, retargeted)).toBe(true);
		expect(commitOid(pr, retargeted)).toBe("head-1");
		expect(prChanged(pr, { ...retargeted, diffHash: "hash-1" })).toBe(false);
	});

	it("is changed when the base branch gets a commit that changes the diff", () => {
		const moved = live({ baseRefOid: "base-2", diffHash: "hash-2" });
		expect(prChanged(pr, moved)).toBe(true);
		expect(prChanged(pr, { ...moved, diffHash: "hash-1" })).toBe(false);
	});

	it("is changed when the document does not say which base commit it was built on", () => {
		const { baseRefOid: _, ...unknownBase } = pr;
		expect(prChanged(unknownBase, live({ diffHash: "hash-2" }))).toBe(true);
	});
});

describe("threads", () => {
	const comment = (
		id: string,
		state: "PENDING" | "SUBMITTED",
		login: string,
	) => ({
		id,
		bodyHTML: "",
		createdAt: "",
		url: "",
		state,
		author: { login },
	});

	it("counts pending comments", () => {
		const t = thread({
			comments: {
				nodes: [comment("1", "SUBMITTED", "a"), comment("2", "PENDING", "me")],
			},
		});
		expect(pendingCount(live({ threads: [t, t] }))).toBe(2);
		expect(pendingCount(undefined)).toBe(0);
	});

	it("picks an open thread first", () => {
		const resolved = thread({ id: "r", isResolved: true });
		const open = thread({ id: "o" });
		expect(pickThread([resolved, open])).toBe(open);
		expect(pickThread([resolved])).toBe(resolved);
	});

	it("finds the viewer's last pending comment", () => {
		const t = thread({
			comments: {
				nodes: [
					comment("1", "PENDING", "me"),
					comment("2", "PENDING", "other"),
					comment("3", "PENDING", "me"),
					comment("4", "SUBMITTED", "me"),
				],
			},
		});
		expect(ownPending(t, "me")?.id).toBe("3");
		expect(ownPending(t, "nobody")).toBeUndefined();
	});
});

describe("reviewed", () => {
	it("counts reviewed hunks by id", () => {
		expect(progress([hunk, deletion], new Set([deletion.id]))).toEqual({
			done: 1,
			total: 2,
		});
	});

	it("recognises test files", () => {
		for (const path of [
			"a.test.ts",
			"x/a_test.go",
			"test_a.py",
			"src/__tests__/a.ts",
			"spec/a.rb",
		])
			expect(isTest(path)).toBe(true);
		for (const path of ["src/a.ts", "src/latest.ts", "contest/a.ts"])
			expect(isTest(path)).toBe(false);
	});
});

describe("yankText", () => {
	it("yanks one line as path:line", () => {
		expect(yankText([{ line: { path: "a.ts", num: 3 }, text: "x" }])).toEqual({
			text: "a.ts:3",
			code: true,
		});
	});

	it("yanks a range of one file as path:start-end", () => {
		expect(
			yankText([
				{ line: { path: "a.ts", num: 3 }, text: "x" },
				{ line: { path: "a.ts", num: 5 }, text: "y" },
			]).text,
		).toBe("a.ts:3-5");
	});

	it("yanks text when the rows are not all lines of one file", () => {
		expect(
			yankText([
				{ line: { path: "a.ts", num: 3 }, text: " x " },
				{ text: "a comment" },
			]),
		).toEqual({ text: "x\na comment", code: false });
		expect(
			yankText([
				{ line: { path: "a.ts", num: 3 }, text: "x" },
				{ line: { path: "b.ts", num: 3 }, text: "y" },
			]).code,
		).toBe(false);
	});
});

describe("visibleBlocks and visibleTabs", () => {
	const prose = (id: string) => ({ id, type: "prose" as const, markdown: id });
	const tab: Tab = {
		id: "t",
		title: "T",
		stale: true,
		blocks: [
			prose("ok"),
			prose("gone"),
			{
				id: "s",
				type: "section",
				title: "S",
				blocks: [prose("inner"), prose("inner-gone")],
			},
			{ id: "empty", type: "section", title: "E", blocks: [prose("deep")] },
		],
	};
	const issue = (tab: string, block: string): SnapshotIssue => ({
		tab,
		block,
		path: "",
		message: "m",
	});
	const issues = [
		issue("t", "gone"),
		issue("t", "inner-gone"),
		issue("t", "deep"),
		issue("other", "ok"),
	];

	it("drops blocks with issues at any depth in a stale tab", () => {
		expect(visibleBlocks(tab, issues)).toEqual([
			prose("ok"),
			{ id: "s", type: "section", title: "S", blocks: [prose("inner")] },
		]);
	});

	it("leaves a tab that is not stale alone", () => {
		const fresh = { ...tab, stale: false };
		expect(visibleBlocks(fresh, issues)).toBe(fresh.blocks);
	});

	it("drops stale tabs with nothing left", () => {
		const fresh: Tab = { id: "f", title: "F", blocks: [prose("gone")] };
		const dead: Tab = {
			id: "d",
			title: "D",
			stale: true,
			blocks: [prose("x")],
		};
		const tabs = visibleTabs({
			tabs: [fresh, tab, dead],
			issues: [...issues, issue("f", "gone"), issue("d", "x")],
		});
		expect(tabs.map((t) => t.id)).toEqual(["f", "t"]);
		expect(tabs[0]).toBe(fresh);
		expect(tabs[1]?.blocks).toEqual(visibleBlocks(tab, issues));
	});
});
