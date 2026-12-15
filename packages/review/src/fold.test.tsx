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
	Object.defineProperty(HTMLElement.prototype, "checkVisibility", {
		value(this: HTMLElement) {
			return !this.closest("[hidden]");
		},
	});
	HTMLElement.prototype.scrollIntoView = () => {};
});

// One hunk in one diff block, enough to fold.
const snapshot: Snapshot = {
	pr: {
		key: { owner: "acme", repo: "web", number: 7 },
		generation: "g1",
		owner: "acme",
		repo: "web",
		number: 7,
		url: "https://github.com/acme/web/pull/7",
		title: "A PR",
		bodyHTML: "",
		author: "kai",
		baseRefName: "main",
		headRefName: "f",
		headOid: "head",
		mergeBaseOid: "base",
		diffHash: "hash",
		additions: 1,
		deletions: 1,
		status: {
			state: "OPEN",
			isDraft: false,
			reviewers: [],
			ci: "passed",
			merge: "ready",
		},
	},
	files: [
		{
			path: "a.ts",
			oldPath: "a.ts",
			status: "modified",
			binary: false,
			hunks: ["h1"],
		},
	],
	hunks: [
		{
			id: "h1",
			path: "a.ts",
			header: "@@ -1,2 +1,2 @@",
			context: "",
			lines: [
				{ t: " ", o: 1, n: 1, text: "a" },
				{ t: "-", o: 2, text: "old" },
				{ t: "+", n: 2, text: "new" },
			],
		},
	],
	tabs: [
		{
			id: "review",
			title: "Review",
			blocks: [
				{ id: "diff", type: "diff", hunks: ["h1"], folded: [], files: [] },
			],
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
	const [live] = createSignal<Live>({
		viewer: "rin",
		headOid: "head",
		baseRefName: "main",
		baseRefOid: "base",
		diffHash: "hash",
		viewerReview: "",
		pendingReviewId: "",
		comments: [],
		threads: [],
	});
	const host: Host = {
		snapshot: () => snapshot,
		live,
		connection: () => "live",
		engines: {
			markdown: async ({ text }) => text,
			highlight: async ({ text }) => text.split("\n"),
			layout: () => Promise.reject(new Error("unused")),
			signature: async () => [],
		},
		storage,
		mutations: {
			showVersion: async () => {},
			dismiss: async () => {},
			retry: async () => {},
			addThread: async () => {},
			addReply: async () => {},
			resolveThread: async () => {},
			deleteComment: async () => {},
			addComment: async () => {},
			submitReview: async () => {},
			merge: async () => {},
			close: async () => {},
			attach: async () => "",
		},
	};
	const root = document.createElement("div");
	document.body.append(root);
	dispose = render(() => <Review host={host} />, root);
	return root;
}

const settle = async () => {
	for (let i = 0; i < 5; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		flush();
	}
};

const press = async (key: string, ctrlKey = false) => {
	window.dispatchEvent(
		new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true }),
	);
	flush();
	await settle();
};

describe("Ctrl-y", () => {
	it("folds and unfolds the hunk under the cursor, as za does, in visual mode too", async () => {
		const root = mount();
		await settle();
		const body = () =>
			root
				.querySelector('[data-hunk="h1"] .gv-fold-body')
				?.hasAttribute("hidden");
		await press("]");
		await press("u");
		await press("j");
		await press("y", true);
		expect(root.querySelector("[data-cursor]")?.classList).toContain(
			"gv-hunk-head",
		);
		expect(body()).toBe(true);
		await press("y", true);
		expect(body()).toBe(false);
		await press("j");
		await press("V");
		await press("y", true);
		expect(body()).toBe(true);
	});
});
