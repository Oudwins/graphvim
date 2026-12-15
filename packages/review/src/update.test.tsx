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
		status: {
			state: "OPEN",
			isDraft: false,
			reviewers: [],
			ci: "passed",
			merge: "ready",
		},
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

function mount(initial = snapshot) {
	const values: Partial<UiState> = {};
	const storage: Storage = {
		get: (key) => values[key],
		set: (key, value) => {
			values[key] = value;
		},
	};
	const [doc, setDoc] = createSignal(initial);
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

// On a private repository GitHub signs a description's image URLs anew at
// every read: a description that changed only in those keeps its elements,
// so its images do not load again, and its links take the new URLs.
describe("a new description that changed only its signed image URLs", () => {
	const signed = (jwt: string, text = "notes") =>
		`<p>${text}</p><p><a href="https://private-user-images.githubusercontent.com/1/a.png?jwt=${jwt}"><img src="https://private-user-images.githubusercontent.com/1/a.png?jwt=${jwt}" alt="a"></a></p>`;
	const described: Snapshot = {
		...snapshot,
		pr: { ...snapshot.pr, bodyHTML: signed("eyJ.1") },
		tabs: [
			{
				id: "description",
				title: "Description",
				blocks: [{ id: "description", type: "description" }],
			},
			...snapshot.tabs,
		],
	};
	const withBody = (bodyHTML: string) => ({
		...described,
		pr: { ...described.pr, bodyHTML },
	});

	it("keeps the description's elements and takes the new link", async () => {
		const { root, setDoc } = mount(described);
		await settle();
		const image = root.querySelector(".gv-description img");
		expect(image).not.toBeNull();
		setDoc(withBody(signed("eyJ.2")));
		await settle();
		expect(root.querySelector(".gv-description img")).toBe(image);
		expect(image?.getAttribute("src")).toContain("jwt=eyJ.1");
		expect(
			root.querySelector(".gv-description a")?.getAttribute("href"),
		).toContain("jwt=eyJ.2");
		setDoc(withBody(signed("eyJ.1")));
		await settle();
		expect(root.querySelector(".gv-description img")).toBe(image);
		expect(
			root.querySelector(".gv-description a")?.getAttribute("href"),
		).toContain("jwt=eyJ.1");
	});

	it("shows a changed text, also one that reads jwt=", async () => {
		const { root, setDoc } = mount(withBody(signed("eyJ.1", "jwt=old")));
		await settle();
		setDoc(withBody(signed("eyJ.2", "jwt=new")));
		await settle();
		expect(root.querySelector(".gv-description p")?.textContent).toBe(
			"jwt=new",
		);
	});
});

// A new diff rebuilds the hunks: the files whose hunks did not change keep
// their elements, only the changed file's hunk is built again.
describe("a new document that changed one file's hunk", () => {
	it("keeps the elements of the other files", async () => {
		const { root, setDoc } = mount();
		await settle();
		const file = (path: string) =>
			root
				.querySelector(
					`.gv-file-head[data-vim-key$="/${path}:h${path === "a.ts" ? 1 : 2}"]`,
				)
				?.closest(".gv-file");
		const a = file("a.ts");
		const b = file("b.ts");
		expect(a).toBeTruthy();
		expect(b).toBeTruthy();
		const changed = hunk("h2", "b.ts");
		setDoc({
			...snapshot,
			hunks: [
				snapshot.hunks[0],
				{
					...changed,
					lines: [...changed.lines, { t: "+", n: 3, text: "more" }],
				},
			],
		});
		await settle();
		expect(file("a.ts")).toBe(a);
		expect(file("b.ts")).toBe(b);
		expect(file("b.ts")?.textContent).toContain("more");
	});
});
