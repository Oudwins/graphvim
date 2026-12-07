import type { Live, Snapshot } from "@graphvim/protocol";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Host, Storage, UiState } from "./host.ts";
import { Review } from "./Review.tsx";

// happy-dom has no layout: a row is visible unless something hides it.
beforeAll(() => {
	Object.defineProperty(HTMLElement.prototype, "offsetParent", {
		get(this: HTMLElement) {
			return this.closest("[hidden]") ? null : document.body;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "getClientRects", {
		value(this: HTMLElement) {
			return this.closest("[hidden]") ? [] : [{}];
		},
	});
	HTMLElement.prototype.scrollIntoView = () => {};
});

const hunk = (id: string, path: string) => ({
	id,
	path,
	header: "@@ -1,2 +1,2 @@",
	context: "",
	lines: [
		{ t: " " as const, o: 1, n: 1, text: "a" },
		{ t: "-" as const, o: 2, text: "old" },
		{ t: "+" as const, n: 2, text: "new" },
	],
});

const snapshot: Snapshot = {
	pr: {
		key: { owner: "acme", repo: "web", number: 7 },
		generation: "g1",
		owner: "acme",
		repo: "web",
		number: 7,
		url: "https://github.com/acme/web/pull/7",
		title: "A PR",
		bodyHTML: '<p><img src="https://example.com/a.png?jwt=1"></p>',
		author: "kai",
		baseRefName: "main",
		headRefName: "f",
		headOid: "head",
		mergeBaseOid: "base",
		diffHash: "hash",
		additions: 2,
		deletions: 2,
	},
	files: ["a.ts", "b.ts"].map((path, i) => ({
		path,
		oldPath: path,
		status: "modified",
		binary: false,
		hunks: [`h${i + 1}`],
	})),
	hunks: [hunk("h1", "a.ts"), hunk("h2", "b.ts")],
	tabs: [
		{
			id: "review",
			title: "Review",
			blocks: [
				{
					id: "diff",
					type: "diff",
					hunks: ["h1", "h2"],
					folded: [],
					files: [],
				},
			],
		},
		{
			id: "notes",
			title: "Notes",
			blocks: [{ id: "p", type: "prose", markdown: "hello" }],
		},
	],
	sources: {},
	issues: [],
	stale: false,
};

let dispose: (() => void) | undefined;
afterEach(() => {
	dispose?.();
	document.body.innerHTML = "";
});

function mount() {
	const values: Partial<UiState> = {};
	const storage: Storage = {
		get: (key) => values[key],
		set: (key, value) => {
			values[key] = value;
		},
	};
	const [doc, setDoc] = createSignal(snapshot);
	const [live] = createSignal<Live>({
		viewer: "rin",
		headOid: "head",
		baseRefName: "main",
		baseRefOid: "base",
		diffHash: "hash",
		viewerReview: "",
		pendingReviewId: "",
		threads: [],
	});
	const host: Host = {
		snapshot: doc,
		live,
		connection: () => "live",
		engines: {
			markdown: async ({ text }) => text,
			highlight: async ({ text }) => text.split("\n"),
			layout: () => Promise.reject(new Error("unused")),
			signature: async () => [],
		},
		storage,
	};
	const root = document.createElement("div");
	document.body.append(root);
	dispose = render(() => <Review host={host} />, root);
	return { root, setDoc };
}

const settle = async () => {
	for (let i = 0; i < 5; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		flush();
	}
};

// The daemon polls a PR every 30 s and sends its document again when any
// part changed: a description's signed image URLs change at every read. The
// host keeps the parts that did not change, so the review keeps its
// elements instead of building every tab, file and hunk again.
describe("a new document that changed only the PR", () => {
	it("keeps the elements of the tabs, files and hunks, and the cursor", async () => {
		const { root, setDoc } = mount();
		await settle();
		const elements = () => [
			...root.querySelectorAll(".gv-tab, .gv-file, [data-hunk]"),
		];
		const before = elements();
		expect(before.length).toBeGreaterThanOrEqual(5);
		const cursor = root.querySelector("[data-cursor]");
		expect(cursor).not.toBeNull();
		setDoc({
			...snapshot,
			pr: {
				...snapshot.pr,
				bodyHTML: '<p><img src="https://example.com/a.png?jwt=2"></p>',
			},
		});
		await settle();
		const after = elements();
		expect(after).toHaveLength(before.length);
		expect(after.every((el, i) => el === before[i])).toBe(true);
		expect(root.querySelector("[data-cursor]")).toBe(cursor);
	});
});
