import { GRAPH_BINDINGS } from "@graphvim/graph";
import type {
	AddThreadInput,
	CloseInput,
	Hunk,
	Live,
	MergeInput,
	Outbox,
	Snapshot,
	StackEntry,
	Status,
	SubmitReviewInput,
} from "@graphvim/protocol";
import { configureKeys, defaultBindings } from "@graphvim/vim";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Host, Storage, UiState } from "./host.ts";
import { REVIEW_BINDINGS } from "./keys.ts";
import { Review } from "./Review.tsx";

// happy-dom has no layout: a row is visible unless something hides it.
beforeAll(() => {
	Object.defineProperty(HTMLElement.prototype, "offsetParent", {
		get(this: HTMLElement) {
			return this.closest("[hidden]") ? null : document.body;
		},
	});
	// happy-dom gives every element a box, hidden or not.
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

const hunk = (id: string, path: string, start: number): Hunk => ({
	id,
	path,
	header: `@@ -${start},2 +${start},2 @@`,
	context: "",
	lines: [
		{ t: " ", o: start, n: start, text: `${id} a` },
		{ t: "-", o: start + 1, text: `${id} old` },
		{ t: "+", n: start + 1, text: `${id} new` },
	],
});

const snapshot: Snapshot = {
	pr: {
		key: { owner: "o", repo: "r", number: 7 },
		generation: "g1",
		owner: "o",
		repo: "r",
		number: 7,
		url: "https://github.com/o/r/pull/7",
		title: "A PR",
		bodyHTML: "",
		author: "a",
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
	files: [
		{
			path: "a.ts",
			oldPath: "a.ts",
			status: "modified",
			binary: false,
			hunks: ["h1"],
		},
		{
			path: "b.ts",
			oldPath: "b.ts",
			status: "modified",
			binary: false,
			hunks: ["h2"],
		},
	],
	hunks: [hunk("h1", "a.ts", 1), hunk("h2", "b.ts", 10)],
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
		{
			id: "more",
			title: "More",
			blocks: [{ id: "p", type: "prose", markdown: "first\n\nsecond" }],
		},
	],
	sources: {},
	issues: [],
	stale: false,
};

const live: Live = {
	viewer: "me",
	headOid: "head",
	baseRefName: "main",
	baseRefOid: "base",
	diffHash: "hash",
	viewerReview: "",
	pendingReviewId: "",
	comments: [],
	threads: [
		{
			id: "t1",
			isResolved: false,
			isOutdated: false,
			path: "b.ts",
			diffSide: "RIGHT",
			line: 11,
			startLine: null,
			originalLine: 11,
			originalStartLine: null,
			comments: {
				nodes: [
					{
						id: "c1",
						bodyHTML: "<p>why?</p>",
						createdAt: "2026-01-01T00:00:00Z",
						url: "",
						state: "SUBMITTED",
						author: { login: "bob" },
					},
				],
			},
		},
	],
};

function mount(values: Partial<UiState> = {}, overrides: Partial<Host> = {}) {
	const storage: Storage = {
		get: (key) => values[key],
		set: (key, value) => {
			values[key] = value;
		},
	};
	const addThread = vi.fn((_: AddThreadInput) => Promise.resolve());
	const resolveThread = vi.fn(() => Promise.resolve());
	const [liveState] = createSignal(live);
	const host: Host = {
		snapshot: () => snapshot,
		live: liveState,
		connection: () => "live",
		engines: {
			// Answers a moment later, like the worker.
			markdown: ({ text }) =>
				new Promise((resolve) =>
					setTimeout(() =>
						resolve(
							text
								.split("\n\n")
								.map((p) => `<p>${p}</p>`)
								.join(""),
						),
					),
				),
			highlight: ({ text }) =>
				Promise.resolve(text.split("\n").map((line) => `<span>${line}</span>`)),
			layout: () => Promise.reject(new Error("unused")),
			signature: () => Promise.resolve([]),
		},
		storage,
		mutations: {
			showVersion: async () => {},
			dismiss: async () => {},
			retry: async () => {},
			addThread,
			addReply: () => Promise.resolve(),
			resolveThread,
			deleteComment: () => Promise.resolve(),
			addComment: () => Promise.resolve(),
			submitReview: () => Promise.resolve(),
			merge: () => Promise.resolve(),
			close: () => Promise.resolve(),
			attach: () => Promise.resolve(""),
		},
		...overrides,
	};
	const root = document.createElement("div");
	document.body.append(root);
	const dispose = render(() => <Review host={host} />, root);
	cleanups.push(() => {
		dispose();
		root.remove();
	});
	return { root, values, addThread, resolveThread };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const fn of cleanups.splice(0)) fn();
});

const settle = async () => {
	for (let i = 0; i < 5; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		flush();
	}
};

const press = async (...keys: string[]) => {
	for (const key of keys) {
		const [mod, name] =
			key.includes("-") && key.length > 1 ? key.split("-") : [];
		window.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: name ?? key,
				metaKey: mod === "Meta",
				ctrlKey: mod === "Ctrl",
				altKey: mod === "Alt",
				bubbles: true,
				cancelable: true,
			}),
		);
		flush();
	}
	await settle();
};

// Holds a modifier on its own past the moment the tabs' keys wait for; the
// returned function lets go.
const hold = async (key: string) => {
	window.dispatchEvent(new KeyboardEvent("keydown", { key }));
	await new Promise((resolve) => setTimeout(resolve, 200));
	flush();
	return () => {
		window.dispatchEvent(new KeyboardEvent("keyup", { key }));
		flush();
	};
};

// The key each tab shows over its label, null when it shows none.
const tabKeys = (root: Element) =>
	[...root.querySelectorAll(".gv-tabbar button")].map((el) =>
		el.getAttribute("data-key"),
	);

const cursor = (root: Element) => root.querySelector("[data-cursor]");

describe("Review", () => {
	it("renders hunks, highlighted code and threads under their line", async () => {
		const { root } = mount();
		await settle();
		expect(root.querySelectorAll(".gv-hunk")).toHaveLength(2);
		expect(
			root.querySelector('.gv-line.is-add[data-line="2"] .gv-code span')
				?.textContent,
		).toBe("h1 new");
		const row = root.querySelector(
			'.gv-line.is-add[data-path="b.ts"][data-line="11"]',
		);
		expect(row?.nextElementSibling?.getAttribute("data-thread")).toBe("t1");
		expect(root.querySelector(".gv-statusline-right")?.textContent).toBe(
			"0/2 reviewed",
		);
	});

	it("moves between hunks and marks them reviewed", async () => {
		const { root, values } = mount();
		await settle();
		await press("]", "u");
		expect(cursor(root)?.textContent).toContain("@@ -1,2 +1,2 @@");
		await press("x");
		expect(root.querySelector('[data-hunk="h1"]')?.classList).toContain(
			"is-reviewed",
		);
		expect(
			root
				.querySelector('[data-hunk="h1"] .gv-fold-body')
				?.hasAttribute("hidden"),
		).toBe(true);
		// x moves on to the next hunk.
		expect(
			cursor(root)?.closest("[data-hunk]")?.getAttribute("data-hunk"),
		).toBe("h2");
		expect(values.reviewed).toEqual({ h1: true });
		await press("[", "u");
		expect(
			cursor(root)?.closest("[data-hunk]")?.getAttribute("data-hunk"),
		).toBe("h2");
	});

	it("goes to the inbox with gi, and gg, gt and g? still do theirs", async () => {
		const home = vi.fn();
		const { root } = mount({}, { home });
		await settle();
		const stops = () => [...root.querySelectorAll(".gv-main [data-vim-stop]")];
		await press("j", "j", "g", "g");
		expect(cursor(root)).toBe(stops()[0]);
		await press("g", "i");
		expect(home).toHaveBeenCalledTimes(1);
		const tab = () => root.querySelector(".gv-tabbar .is-active")?.textContent;
		const before = tab();
		await press("g", "t");
		expect(tab()).not.toBe(before);
		await press("g", "?");
		const keys = [...root.querySelectorAll(".gv-help kbd")].map(
			(el) => el.textContent,
		);
		expect(keys).toContain("gi");
		expect(keys).toContain("gg");
		expect(home).toHaveBeenCalledTimes(1);
	});

	it("shows the tabs' keys over their labels only while Meta is held on its own", async () => {
		const { root } = mount();
		await settle();
		const none = tabKeys(root).map(() => null);
		expect(tabKeys(root)).toEqual(none);
		// Meta pressed and let go at once: a shortcut, not a look at the keys.
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "Meta" }));
		window.dispatchEvent(new KeyboardEvent("keyup", { key: "Meta" }));
		await new Promise((resolve) => setTimeout(resolve, 200));
		flush();
		expect(tabKeys(root)).toEqual(none);
		const release = await hold("Meta");
		expect(tabKeys(root)[0]).toBe("1");
		expect(root.querySelector(".gv-tabbar button")?.textContent).not.toContain(
			"1",
		);
		release();
		expect(tabKeys(root)).toEqual(none);
	});

	it("has no gi where there is no inbox", async () => {
		const { root } = mount({}, { home: undefined });
		await settle();
		await press("g", "?");
		const keys = [...root.querySelectorAll(".gv-help kbd")].map(
			(el) => el.textContent,
		);
		expect(keys).toContain("g?");
		expect(keys).not.toContain("gi");
	});

	it("folds the hunk under the cursor and keeps the cursor on its head", async () => {
		const { root } = mount();
		await settle();
		await press("]", "u", "j", "j", "z", "a");
		expect(cursor(root)?.classList).toContain("gv-hunk-head");
		expect(
			root
				.querySelector('[data-hunk="h1"] .gv-fold-body')
				?.hasAttribute("hidden"),
		).toBe(true);
		await press("o");
		expect(
			root
				.querySelector('[data-hunk="h1"] .gv-fold-body')
				?.hasAttribute("hidden"),
		).toBe(false);
	});

	it("folds and unfolds everything at once", async () => {
		const { root, values } = mount();
		await settle();
		await press("z", "M");
		const hidden = () =>
			[...root.querySelectorAll(".gv-fold-body")].map((el) =>
				el.hasAttribute("hidden"),
			);
		expect(hidden()).toEqual([true, true, true, true]);
		expect(Object.values(values.folds ?? {})).toEqual([true, true, true, true]);
		await press("z", "R");
		expect(hidden()).toEqual([false, false, false, false]);
	});

	it("keeps and shows the reviewed marks and folds another browser tab stores", async () => {
		const values: Partial<UiState> = {};
		let changed = () => {};
		const storage: Storage = {
			get: (key) => values[key],
			set: (key, value) => {
				values[key] = value;
			},
			onChange: (listener) => {
				changed = listener;
				return () => {};
			},
		};
		const { root } = mount(values, { storage });
		await settle();
		const status = () =>
			root.querySelector(".gv-statusline-right")?.textContent;
		// The other tab marks h2 before this page has heard of it.
		values.reviewed = { h2: true };
		await press("]", "u", "x");
		expect(values.reviewed).toEqual({ h2: true, h1: true });
		expect(status()).toBe("2/2 reviewed");

		values.reviewed = {};
		changed();
		await settle();
		expect(status()).toBe("0/2 reviewed");

		await press("z", "M");
		const hidden = () =>
			[...root.querySelectorAll(".gv-fold-body")].map((el) =>
				el.hasAttribute("hidden"),
			);
		expect(hidden()).toEqual([true, true, true, true]);
		values.folds = Object.fromEntries(
			Object.keys(values.folds ?? {}).map((key) => [key, false]),
		);
		changed();
		await settle();
		expect(hidden()).toEqual([false, false, false, false]);
	});

	it("moves the cursor to the head of a fold another browser tab closed over it", async () => {
		const values: Partial<UiState> = {};
		let changed = () => {};
		const storage: Storage = {
			get: (key) => values[key],
			set: (key, value) => {
				values[key] = value;
			},
			onChange: (listener) => {
				changed = listener;
				return () => {};
			},
		};
		const { root } = mount(values, { storage });
		await settle();
		await press("]", "u", "j", "j");
		expect(cursor(root)?.getAttribute("data-hunk")).toBe("h1");
		expect(cursor(root)?.classList).toContain("gv-line");
		// The other tab marks h1 reviewed, which folds it here.
		values.reviewed = { h1: true };
		changed();
		await settle();
		expect(cursor(root)?.classList).toContain("gv-hunk-head");
		expect(cursor(root)?.textContent).toContain("@@ -1,2 +1,2 @@");
		await press("j");
		expect(cursor(root)?.classList).toContain("gv-file-head");
		expect(cursor(root)?.textContent).toContain("b.ts");

		// A key pressed before the next frame starts from the head too.
		await press("k", "o", "j");
		expect(cursor(root)?.getAttribute("data-hunk")).toBe("h1");
		values.folds = { ...values.folds, "review/diff/h1": true };
		changed();
		flush();
		await Promise.resolve();
		await press("j");
		expect(cursor(root)?.textContent).toContain("b.ts");
	});

	it("drops a selection whose rows a fold closed elsewhere hid", async () => {
		const values: Partial<UiState> = {};
		let changed = () => {};
		const storage: Storage = {
			get: (key) => values[key],
			set: (key, value) => {
				values[key] = value;
			},
			onChange: (listener) => {
				changed = listener;
				return () => {};
			},
		};
		const { root } = mount(values, { storage });
		await settle();
		await press("]", "u", "j", "V", "j");
		expect(root.querySelectorAll("[data-visual]")).toHaveLength(2);
		values.reviewed = { h1: true };
		changed();
		await settle();
		expect(root.querySelectorAll("[data-visual]")).toHaveLength(0);
		expect(cursor(root)?.classList).toContain("gv-hunk-head");
	});

	it("enters the tab shown when a new document hides the one the cursor was in", async () => {
		const [doc, setDoc] = createSignal(snapshot);
		const { root, values } = mount(
			{ tab: "more", cursors: { more: "more/p:1" } },
			{ snapshot: doc },
		);
		await settle();
		expect(cursor(root)?.textContent).toBe("second");
		// "More" was written for an earlier diff and its only block broke.
		setDoc({
			...snapshot,
			tabs: snapshot.tabs.map((tab) =>
				tab.id === "more" ? { ...tab, stale: true } : tab,
			),
			issues: [{ tab: "more", block: "p", path: "", message: "gone" }],
		});
		await settle();
		expect(root.querySelector(".gv-tabbar .is-active")?.textContent).toContain(
			"Review",
		);
		await press("j");
		expect(values.cursors?.review).toBe(
			cursor(root)?.getAttribute("data-vim-key"),
		);
		expect(values.cursors?.more).toBe("more/p:1");
	});

	it("moves the cursor to the head of a fold a new document closed over it", async () => {
		const [doc, setDoc] = createSignal(snapshot);
		const { root } = mount({}, { snapshot: doc });
		await settle();
		await press("]", "u", "j", "j");
		expect(cursor(root)?.getAttribute("data-hunk")).toBe("h1");
		// The agent's diff block now starts h1 folded.
		setDoc({
			...snapshot,
			tabs: snapshot.tabs.map((tab) => ({
				...tab,
				blocks: tab.blocks.map((block) =>
					block.type === "diff" ? { ...block, folded: ["h1"] } : block,
				),
			})),
		});
		flush();
		await Promise.resolve();
		await press("j");
		expect(cursor(root)?.classList).toContain("gv-file-head");
		expect(cursor(root)?.textContent).toContain("b.ts");
	});

	it("jumps to threads and comments on a selected range", async () => {
		const { root, addThread } = mount();
		await settle();
		await press("]", "c");
		expect(cursor(root)?.getAttribute("data-line")).toBe("11");
		await press("g", "g", "]", "u", "j", "V", "j", "c");
		const textarea = root.querySelector("textarea");
		expect(root.querySelector(".gv-statusline-message")?.textContent).toBe("");
		expect(textarea).not.toBeNull();
		if (!textarea) return;
		textarea.value = "looks off";
		textarea.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "Enter",
				metaKey: true,
				bubbles: true,
			}),
		);
		await settle();
		expect(addThread).toHaveBeenCalledWith({
			id: expect.any(String),
			commitOid: "head",
			path: "a.ts",
			line: 2,
			side: "LEFT",
			startLine: 1,
			startSide: "RIGHT",
			body: "looks off",
		});
		expect(root.querySelector("textarea")).toBeNull();
	});

	it("takes no comment on a file shown under its escaped name", async () => {
		// Stored `a\xff.ts`: the name has the byte 0xff, which GitHub's path
		// would not spell this way.
		const escaped = {
			...snapshot,
			hunks: [hunk("h1", "a\\xff.ts", 1), hunk("h2", "b.ts", 10)],
		};
		const { root, addThread } = mount({}, { snapshot: () => escaped });
		await settle();
		await press("]", "u", "j", "c");
		expect(root.querySelector("textarea")).toBeNull();
		expect(root.querySelector(".gv-statusline-message")?.textContent).toBe(
			"No comments on a\\xff.ts: its name is shown escaped, not as GitHub knows it",
		);
		expect(addThread).not.toHaveBeenCalled();
	});

	it("says when GitHub no longer has the PR and the page stopped following it", async () => {
		const { root } = mount({}, { connection: () => "gone" });
		await settle();
		expect(root.querySelector(".gv-banner")?.textContent).toBe(
			"GitHub says this pull request or its repository no longer exists, or gh cannot see it, so the page stopped following it.",
		);
	});

	describe("header", () => {
		const header = async (
			over: Partial<Status>,
			liveOver: Partial<Live> = {},
		) => {
			const status = { ...snapshot.pr.status, ...over };
			const { root } = mount(
				{},
				{
					snapshot: () => ({ ...snapshot, pr: { ...snapshot.pr, status } }),
					live: () => ({ ...live, ...liveOver }),
				},
			);
			await settle();
			const pill = root.querySelector<HTMLElement>(".gv-state");
			return {
				root,
				pill,
				tip: pill?.dataset.tip,
				reviewers: Array.from(
					root.querySelectorAll(".gv-reviewers > *"),
					(el) => el.textContent,
				),
			};
		};
		const reviewers: Status["reviewers"] = [
			{ kind: "user", login: "me", state: "requested" },
			{ kind: "user", login: "kai", state: "approved" },
			{ kind: "team", login: "acme/web", state: "requested" },
		];

		it("shows an open PR's CI and merge marks, spelled out on hover, and no Approve button", async () => {
			const { pill, tip, reviewers: shown } = await header({ reviewers });
			expect(pill?.dataset.state).toBe("open");
			expect(pill?.textContent).toBe("open✓◆");
			expect(tip).toBe("Open\n✓ Checks passed\n◆ Ready to merge");
			expect(shown).toEqual(["?me", "+kai", "?web"]);
			expect(
				pill?.closest(".gv-review")?.querySelector(".gv-approve"),
			).toBeNull();
		});

		it("shows the PR's state and reviewers before the live state", async () => {
			const { root } = mount(
				{},
				{
					snapshot: () => ({
						...snapshot,
						pr: {
							...snapshot.pr,
							status: { ...snapshot.pr.status, reviewers },
						},
					}),
					live: () => undefined,
				},
			);
			await settle();
			expect(root.querySelector(".gv-state")?.textContent).toBe("open✓◆");
			expect(
				Array.from(
					root.querySelectorAll(".gv-reviewers > *"),
					(el) => el.textContent,
				),
			).toEqual(["?me", "+kai", "?web"]);
		});

		it("says why an open PR cannot merge", async () => {
			const { tip } = await header({
				ci: "running",
				merge: "conflicts",
			});
			expect(tip).toBe("Open\n● Checks running\n⚑ Merge conflicts with main");
		});

		it("lists the viewer first", async () => {
			const shown = async (over: Partial<Status>) => {
				cleanups.splice(0).forEach((fn) => {
					fn();
				});
				return (await header(over)).reviewers;
			};
			expect(await shown({ reviewers: reviewers.slice(1) })).toEqual([
				"+kai",
				"?web",
			]);
			expect(
				await shown({ reviewers: [reviewers[1], reviewers[2], reviewers[0]] }),
			).toEqual(["?me", "+kai", "?web"]);
		});

		it("shows a merged PR as a record: when, into what, and no marks", async () => {
			const {
				root,
				pill,
				tip,
				reviewers: shown,
			} = await header({
				state: "MERGED",
				mergedAt: new Date(Date.now() - 2 * 864e5).toISOString(),
				mergeCommit: "a9f3c1e0b7d24c6e8f1a3b5c7d9e0f2a4b6c8d0e",
				reviewers,
			});
			expect(root.querySelector(".gv-header")?.getAttribute("data-state")).toBe(
				"merged",
			);
			expect(pill?.textContent).toBe("merged · 2d ago");
			expect(tip).toBe("Merged into main 2d ago as a9f3c1e");
			expect(root.querySelector(".gv-head")).toBeNull();
			expect(root.querySelector(".gv-base")?.textContent).toBe(
				"⇒ main (a9f3c1e)",
			);
			expect(shown).toEqual(["?me", "+kai", "?web"]);
		});

		it("shows a closed PR and a draft, with a draft's CI under the title", async () => {
			const closed = await header({
				state: "CLOSED",
				closedAt: new Date(Date.now() - 5 * 36e5).toISOString(),
			});
			expect(closed.pill?.textContent).toBe("closed · 5h ago");
			expect(closed.tip).toBe("Closed without merging 5h ago");
			cleanups.splice(0).forEach((fn) => {
				fn();
			});
			const draft = await header({
				isDraft: true,
				merge: "draft",
				ci: "running",
			});
			expect(draft.pill?.textContent).toBe("draft");
			expect(draft.tip).toBe("Draft: not ready for review\n● Checks running");
			expect(
				draft.root.querySelector(".gv-signals [data-ci]")?.textContent,
			).toBe("● running");
		});
	});

	it("refuses a dropped file that is not an image", async () => {
		const { root } = mount();
		await settle();
		await press("]", "u", "j", "c");
		const drop = Object.assign(
			new Event("drop", { bubbles: true, cancelable: true }),
			{
				dataTransfer: {
					files: [new File(["x"], "a.pdf", { type: "application/pdf" })],
				},
			},
		);
		root.querySelector("textarea")?.dispatchEvent(drop);
		await settle();
		expect(drop.defaultPrevented).toBe(true);
		expect(root.querySelector(".gv-editor-note")?.textContent).toBe(
			"Only images can be attached",
		);
	});

	it("leaves the draft as it was when an image upload fails", async () => {
		const { root } = mount(
			{},
			{
				mutations: {
					showVersion: async () => {},
					dismiss: async () => {},
					retry: async () => {},
					addThread: () => Promise.resolve(),
					addReply: () => Promise.resolve(),
					resolveThread: () => Promise.resolve(),
					deleteComment: () => Promise.resolve(),
					addComment: () => Promise.resolve(),
					submitReview: () => Promise.resolve(),
					merge: () => Promise.resolve(),
					close: () => Promise.resolve(),
					attach: () => Promise.reject(new Error("too big")),
				},
			},
		);
		await settle();
		await press("]", "u", "j", "c");
		const textarea = root.querySelector("textarea");
		if (!textarea) throw new Error("no editor");
		textarea.value = "before after";
		textarea.setSelectionRange(7, 7);
		textarea.dispatchEvent(
			Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
				clipboardData: {
					files: [new File(["x"], "a.png", { type: "image/png" })],
				},
			}),
		);
		expect(textarea.value).toContain("Uploading a.png");
		await settle();
		expect(textarea.value).toBe("before after");
		expect(root.querySelector(".gv-statusline-message")?.textContent).toBe(
			"Upload failed: too big",
		);
	});

	it("shows an upload's failure after a new document re-rendered the editor", async () => {
		const [doc, setDoc] = createSignal(snapshot);
		let fail = (_: Error) => {};
		const { root } = mount(
			{},
			{
				snapshot: doc,
				mutations: {
					showVersion: async () => {},
					dismiss: async () => {},
					retry: async () => {},
					addThread: () => Promise.resolve(),
					addReply: () => Promise.resolve(),
					resolveThread: () => Promise.resolve(),
					deleteComment: () => Promise.resolve(),
					addComment: () => Promise.resolve(),
					submitReview: () => Promise.resolve(),
					merge: () => Promise.resolve(),
					close: () => Promise.resolve(),
					attach: () =>
						new Promise<string>((_, reject) => {
							fail = reject;
						}),
				},
			},
		);
		await settle();
		await press("]", "u", "j", "c");
		const textarea = root.querySelector("textarea");
		if (!textarea) throw new Error("no editor");
		textarea.dispatchEvent(
			Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
				clipboardData: {
					files: [new File(["x"], "a.png", { type: "image/png" })],
				},
			}),
		);
		setDoc(structuredClone(snapshot));
		await settle();
		expect(root.querySelector("textarea")).not.toBe(textarea);
		fail(new Error("too big"));
		await settle();
		expect(root.querySelector(".gv-statusline-message")?.textContent).toBe(
			"Upload failed: too big",
		);
	});

	it("keeps what was typed when a new document arrives", async () => {
		const [doc, setDoc] = createSignal(snapshot);
		const { root } = mount({}, { snapshot: doc });
		await settle();
		await press("]", "u", "j", "c");
		const textarea = root.querySelector("textarea");
		if (!textarea) throw new Error("no editor");
		textarea.value = "half a thought";
		textarea.dispatchEvent(new Event("input", { bubbles: true }));
		setDoc(structuredClone(snapshot));
		await settle();
		const next = root.querySelector("textarea");
		expect(next).not.toBe(textarea);
		expect(next?.value).toBe("half a thought");
	});

	// A key as the browser sends it: to the focused element, then up to the
	// window.
	const typeKey = async (...keys: string[]) => {
		for (const key of keys) {
			(document.activeElement ?? document.body).dispatchEvent(
				new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
			);
			flush();
		}
		await settle();
	};

	// happy-dom does not move focus off a textarea a fold hides, so the page
	// has to, for the keys to reach it.
	it("keeps an open editor's draft when a fold hides it, and shows it again with its row", async () => {
		const values: Partial<UiState> = {};
		let changed = () => {};
		const storage: Storage = {
			get: (key) => values[key],
			set: (key, value) => {
				values[key] = value;
			},
			onChange: (listener) => {
				changed = listener;
				return () => {};
			},
		};
		const { root } = mount(values, { storage });
		await settle();
		await press("]", "u", "j", "c");
		const textarea = root.querySelector("textarea");
		if (!textarea) throw new Error("no editor");
		textarea.value = "half a thought";
		textarea.dispatchEvent(new Event("input", { bubbles: true }));
		// Another browser tab marks h1 reviewed, which folds it here.
		values.reviewed = { h1: true };
		changed();
		await settle();
		expect(textarea.closest("[hidden]")).not.toBeNull();
		expect(document.activeElement).not.toBe(textarea);
		expect(cursor(root)?.classList).toContain("gv-hunk-head");
		await typeKey("j");
		expect(cursor(root)?.textContent).toContain("b.ts");
		await typeKey("k", "o");
		expect(root.querySelector("textarea")?.closest("[hidden]")).toBeNull();
		expect(root.querySelector("textarea")?.value).toBe("half a thought");
	});

	it("gives the keys back when a new document hides the tab of an open editor, and shows it again with the tab", async () => {
		const [doc, setDoc] = createSignal(snapshot);
		const { root } = mount({}, { snapshot: doc });
		await settle();
		await press("]", "u", "j", "c");
		const textarea = root.querySelector("textarea");
		if (!textarea) throw new Error("no editor");
		textarea.value = "half a thought";
		textarea.dispatchEvent(new Event("input", { bubbles: true }));
		// "Review" was written for an earlier diff and its only block broke.
		setDoc({
			...snapshot,
			tabs: snapshot.tabs.map((tab) =>
				tab.id === "review" ? { ...tab, stale: true } : tab,
			),
			issues: [{ tab: "review", block: "diff", path: "", message: "gone" }],
		});
		await settle();
		expect(root.querySelector(".gv-tabbar .is-active")?.textContent).toContain(
			"Notes",
		);
		expect(cursor(root)?.textContent).toBe("hello");
		await typeKey("V");
		expect(root.querySelectorAll("[data-visual]")).toHaveLength(1);
		await typeKey("Escape");
		setDoc(snapshot);
		await settle();
		expect(root.querySelector("textarea")?.value).toBe("half a thought");
		expect(document.activeElement).not.toBe(root.querySelector("textarea"));
	});

	it("leaves focus on the page when a new document re-renders an editor that did not have it", async () => {
		const [doc, setDoc] = createSignal(snapshot);
		const { root } = mount({}, { snapshot: doc });
		await settle();
		await press("]", "u", "j", "c");
		const textarea = root.querySelector("textarea");
		if (!textarea) throw new Error("no editor");
		expect(document.activeElement).toBe(textarea);
		textarea.value = "half a thought";
		textarea.dispatchEvent(new Event("input", { bubbles: true }));
		// The user goes back to the page (a click on a row, say).
		textarea.blur();
		const before = cursor(root)?.getAttribute("data-vim-key");
		setDoc(structuredClone(snapshot));
		await settle();
		const next = root.querySelector("textarea");
		expect(next).not.toBe(textarea);
		expect(document.activeElement).not.toBe(next);
		await typeKey("j");
		expect(cursor(root)?.getAttribute("data-vim-key")).not.toBe(before);
		expect(root.querySelector("textarea")?.value).toBe("half a thought");
	});

	it("keeps focus and the caret in an editor a new document re-renders", async () => {
		const [doc, setDoc] = createSignal(snapshot);
		const { root } = mount({}, { snapshot: doc });
		await settle();
		await press("]", "u", "j", "c");
		const textarea = root.querySelector("textarea");
		if (!textarea) throw new Error("no editor");
		textarea.value = "half a thought";
		textarea.dispatchEvent(new Event("input", { bubbles: true }));
		textarea.setSelectionRange(5, 6);
		setDoc(structuredClone(snapshot));
		await settle();
		const next = root.querySelector("textarea");
		expect(next).not.toBe(textarea);
		expect(document.activeElement).toBe(next);
		expect(next?.value).toBe("half a thought");
		expect([next?.selectionStart, next?.selectionEnd]).toEqual([5, 6]);
	});

	it("takes a failure's message down when the host says it is over, unless another replaced it", async () => {
		let report: Parameters<NonNullable<Host["onFailure"]>>[0] = () => {};
		const { root } = mount(
			{},
			{
				onFailure: (listener) => {
					report = listener;
					return () => {};
				},
			},
		);
		await settle();
		const message = () =>
			root.querySelector(".gv-statusline-message")?.textContent;
		const first = report("could not reload");
		await settle();
		expect(message()).toBe("GitHub: could not reload");
		first?.();
		await settle();
		expect(message()).toBe("");
		const second = report("could not reload");
		report("review refused");
		second?.();
		await settle();
		expect(message()).toBe("GitHub: review refused");
	});

	it("finishes an upload in the editor a new document re-rendered", async () => {
		const [doc, setDoc] = createSignal(snapshot);
		let finish = (_: string) => {};
		const { root } = mount(
			{},
			{
				snapshot: doc,
				mutations: {
					showVersion: async () => {},
					dismiss: async () => {},
					retry: async () => {},
					addThread: () => Promise.resolve(),
					addReply: () => Promise.resolve(),
					resolveThread: () => Promise.resolve(),
					deleteComment: () => Promise.resolve(),
					addComment: () => Promise.resolve(),
					submitReview: () => Promise.resolve(),
					merge: () => Promise.resolve(),
					close: () => Promise.resolve(),
					attach: () =>
						new Promise<string>((resolve) => {
							finish = resolve;
						}),
				},
			},
		);
		await settle();
		await press("]", "u", "j", "c");
		const textarea = root.querySelector("textarea");
		if (!textarea) throw new Error("no editor");
		textarea.value = "see ";
		textarea.setSelectionRange(4, 4);
		textarea.dispatchEvent(
			Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
				clipboardData: {
					files: [new File(["x"], "a.png", { type: "image/png" })],
				},
			}),
		);
		setDoc(structuredClone(snapshot));
		await settle();
		const next = root.querySelector("textarea");
		expect(next).not.toBe(textarea);
		expect(next?.value).toContain("Uploading a.png");
		finish("![a.png](https://x/a.png)");
		await settle();
		expect(next?.value).toBe("see ![a.png](https://x/a.png)\n");
	});

	// A comment whose request is held until the test answers it, on a page
	// whose document the test replaces.
	const posting = async () => {
		const [doc, setDoc] = createSignal(snapshot);
		let answer = { resolve: () => {}, reject: (_: Error) => {} };
		const addThread = vi.fn(
			(_: AddThreadInput) =>
				new Promise<void>((resolve, reject) => {
					answer = { resolve, reject };
				}),
		);
		const { root } = mount(
			{},
			{
				snapshot: doc,
				mutations: {
					showVersion: async () => {},
					dismiss: async () => {},
					retry: async () => {},
					addThread,
					addReply: () => Promise.resolve(),
					resolveThread: () => Promise.resolve(),
					deleteComment: () => Promise.resolve(),
					addComment: () => Promise.resolve(),
					submitReview: () => Promise.resolve(),
					merge: () => Promise.resolve(),
					close: () => Promise.resolve(),
					attach: () => Promise.resolve(""),
				},
			},
		);
		await settle();
		await press("]", "u", "j", "c");
		const textarea = root.querySelector("textarea");
		if (!textarea) throw new Error("no editor");
		textarea.value = "looks off";
		textarea.dispatchEvent(new Event("input", { bubbles: true }));
		textarea.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "Enter",
				metaKey: true,
				bubbles: true,
			}),
		);
		await settle();
		// The comment shows at once, and its editor and draft are gone.
		expect(root.querySelector("textarea")).toBeNull();
		expect(root.textContent).toContain("looks off");
		return { root, setDoc, addThread, answer: () => answer };
	};

	it("closes the editor at once and keeps the comment once posted", async () => {
		const { root, answer, addThread } = await posting();
		answer().resolve();
		await settle();
		expect(root.querySelector("textarea")).toBeNull();
		await press("c");
		expect(root.querySelector("textarea")?.value).toBe("");
		expect(addThread).toHaveBeenCalledTimes(1);
	});

	it("takes a refused comment off the page and brings its draft back in its editor", async () => {
		const { root, answer } = await posting();
		answer().reject(new Error("GitHub said no"));
		await settle();
		const textarea = root.querySelector("textarea");
		expect(textarea?.value).toBe("looks off");
		expect(root.querySelector(".gv-editor-note")?.textContent).toBe(
			"GitHub said no",
		);
		expect(root.textContent).not.toContain("looks off");
	});

	it("keeps a new draft over a refused comment's", async () => {
		const { root, answer } = await posting();
		await press("c");
		const textarea = root.querySelector("textarea");
		if (!textarea) throw new Error("no editor");
		textarea.value = "second thought";
		textarea.dispatchEvent(new Event("input", { bubbles: true }));
		answer().reject(new Error("GitHub said no"));
		await settle();
		expect(root.querySelector("textarea")?.value).toBe("second thought");
		expect(root.querySelector(".gv-editor-note")?.textContent).toBe(
			"GitHub said no",
		);
	});

	it("shows a refusal in the status line when an update hid the editor's tab, and in the editor once the tab is back", async () => {
		const { root, setDoc, answer } = await posting();
		// "Review" was written for an earlier diff and its only block broke.
		setDoc({
			...snapshot,
			tabs: snapshot.tabs.map((tab) =>
				tab.id === "review" ? { ...tab, stale: true } : tab,
			),
			issues: [{ tab: "review", block: "diff", path: "", message: "gone" }],
		});
		await settle();
		answer().reject(new Error("GitHub said no"));
		await settle();
		expect(root.querySelector(".gv-statusline-message")?.textContent).toBe(
			"GitHub said no",
		);
		setDoc(snapshot);
		await settle();
		expect(root.querySelector("textarea")?.value).toBe("looks off");
		expect(root.querySelector(".gv-editor-note")?.textContent).toBe(
			"GitHub said no",
		);
	});

	it("shows a refusal in the status line when a fold closed over the editor, and in the editor once the fold opens", async () => {
		const { root, setDoc, answer } = await posting();
		// The agent's diff block now starts h1 folded.
		setDoc({
			...snapshot,
			tabs: snapshot.tabs.map((tab) => ({
				...tab,
				blocks: tab.blocks.map((block) =>
					block.type === "diff" ? { ...block, folded: ["h1"] } : block,
				),
			})),
		});
		await settle();
		answer().reject(new Error("GitHub said no"));
		await settle();
		expect(root.querySelector("textarea")?.closest("[hidden]")).not.toBeNull();
		expect(root.querySelector(".gv-statusline-message")?.textContent).toBe(
			"GitHub said no",
		);
		setDoc(snapshot);
		await settle();
		const textarea = root.querySelector("textarea");
		expect(textarea?.closest("[hidden]")).toBeNull();
		expect(textarea?.value).toBe("looks off");
		expect(root.querySelector(".gv-editor-note")?.textContent).toBe(
			"GitHub said no",
		);
	});

	// A page with one failed write whose dismiss and retry are held until
	// the test answers them.
	const failedWrite = async () => {
		const entry = {
			id: "w1",
			pr: snapshot.pr.key,
			kind: "resolve" as const,
			thread: "t1",
			resolved: true,
			at: "2026-01-01T00:00:00Z",
		};
		const [outbox, setOutbox] = createSignal<Outbox>({
			seq: 1,
			entries: [{ ...entry, state: "failed" as const, error: "nope" }],
		});
		let answer = { resolve: () => {}, reject: (_: Error) => {} };
		const held = () =>
			new Promise<void>((resolve, reject) => {
				answer = { resolve, reject };
			});
		const { root } = mount(
			{},
			{
				outbox,
				mutations: {
					showVersion: async () => {},
					dismiss: held,
					retry: held,
					addThread: () => Promise.resolve(),
					addReply: () => Promise.resolve(),
					resolveThread: () => Promise.resolve(),
					deleteComment: () => Promise.resolve(),
					addComment: () => Promise.resolve(),
					submitReview: () => Promise.resolve(),
					merge: () => Promise.resolve(),
					close: () => Promise.resolve(),
					attach: () => Promise.resolve(""),
				},
			},
		);
		await settle();
		const button = (name: string) =>
			[...root.querySelectorAll(".gv-write-failed button")].find(
				(el): el is HTMLButtonElement =>
					el instanceof HTMLButtonElement && el.textContent === name,
			);
		return { root, entry, setOutbox, button, answer: () => answer };
	};

	it("takes a dismissed write's banner down at once, and puts it back when refused", async () => {
		const { root, button, answer } = await failedWrite();
		button("Dismiss")?.click();
		await settle();
		expect(root.querySelector(".gv-write-failed")).toBeNull();
		answer().reject(new Error("daemon said no"));
		await settle();
		expect(root.querySelector(".gv-write-failed")).not.toBeNull();
		expect(root.querySelector(".gv-statusline-message")?.textContent).toBe(
			"daemon said no",
		);
	});

	it("shows a write sent again as sending at once", async () => {
		const { root, entry, setOutbox, button, answer } = await failedWrite();
		button("Retry")?.click();
		await settle();
		expect(root.querySelector(".gv-write-failed")).toBeNull();
		expect(root.querySelector(".gv-sending")?.textContent).toBe("1 sending");
		setOutbox({ seq: 2, entries: [{ ...entry, state: "pending" }] });
		answer().resolve();
		await settle();
		expect(root.querySelector(".gv-write-failed")).toBeNull();
		expect(root.querySelector(".gv-sending")?.textContent).toBe("1 sending");
	});

	it("shows a tab's version put back at once, and the document's when the daemon refuses", async () => {
		const notes = snapshot.tabs[1];
		if (!notes) throw new Error("no notes tab");
		const history = {
			notes: {
				versions: [
					{
						tab: {
							...notes,
							blocks: [{ id: "p", type: "prose" as const, markdown: "older" }],
						},
					},
					{ tab: notes },
				],
				shown: 1,
			},
		};
		let fail = (_: Error) => {};
		const { root } = mount(
			{ tab: "notes" },
			{
				snapshot: () => ({ ...snapshot, history }),
				mutations: {
					showVersion: () =>
						new Promise<void>((_, reject) => {
							fail = reject;
						}),
					dismiss: async () => {},
					retry: async () => {},
					addThread: () => Promise.resolve(),
					addReply: () => Promise.resolve(),
					resolveThread: () => Promise.resolve(),
					deleteComment: () => Promise.resolve(),
					addComment: () => Promise.resolve(),
					submitReview: () => Promise.resolve(),
					merge: () => Promise.resolve(),
					close: () => Promise.resolve(),
					attach: () => Promise.resolve(""),
				},
			},
		);
		await settle();
		const tab = () => root.querySelector(".gv-tab:not([hidden])");
		expect(tab()?.textContent).toContain("hello");
		await press("u");
		expect(tab()?.textContent).toContain("older");
		expect(tab()?.textContent).toContain("Change 0 of 1");
		fail(new Error("daemon said no"));
		await settle();
		expect(tab()?.textContent).toContain("hello");
		expect(root.querySelector(".gv-statusline-message")?.textContent).toBe(
			"daemon said no",
		);
	});

	// A hunk of `length` added lines, "line 0" on.
	const longHunk = (id: string, path: string, length: number) => ({
		...hunk(id, path, 1),
		lines: Array.from({ length }, (_, i) => ({
			t: "+" as const,
			n: i + 1,
			text: `line ${i}`,
		})),
	});
	// The snapshot with one more tab, "Huge", a diff of hunks.
	const withTab = (hunks: Hunk[]) => () => ({
		...snapshot,
		hunks: [...snapshot.hunks, ...hunks],
		tabs: [
			...snapshot.tabs,
			{
				id: "huge",
				title: "Huge",
				blocks: [
					{
						id: "d",
						type: "diff" as const,
						hunks: hunks.map((h) => h.id),
						folded: [],
						files: [],
					},
				],
			},
		],
	});

	it("renders the hidden tabs once idle, but one of many lines only when shown", async () => {
		const hunks = Array.from({ length: 6 }, (_, i) =>
			longHunk(`l${i}`, `l${i}.ts`, 900),
		);
		const { root } = mount({}, { snapshot: withTab(hunks) });
		await settle();
		await new Promise((resolve) => setTimeout(resolve, 800));
		await settle();
		expect(root.querySelectorAll(".gv-tab")).toHaveLength(snapshot.tabs.length);
		await press("4", "g", "t");
		expect(root.querySelectorAll(".gv-tab")).toHaveLength(
			snapshot.tabs.length + 1,
		);
		expect(
			root.querySelector(".gv-tab:not([hidden])")?.querySelectorAll(".gv-line"),
		).toHaveLength(5400);
	});

	it("renders only the rows of a very long hunk near the viewport, in a box as tall as all of them", async () => {
		const { root } = mount(
			{ tab: "huge" },
			{ snapshot: withTab([longHunk("big", "c.ts", 50_000)]) },
		);
		await settle();
		const tab = root.querySelector(".gv-tab:not([hidden])");
		const rows = tab?.querySelectorAll(".gv-line").length ?? 0;
		expect(rows).toBeGreaterThan(0);
		expect(rows).toBeLessThan(500);
		expect(tab?.textContent).toContain("line 0");
		expect(tab?.textContent).not.toContain("line 49999");
		const box = tab?.querySelector<HTMLElement>(".gv-rows-window");
		expect(Number.parseInt(box?.style.height ?? "0", 10)).toBeGreaterThan(
			50_000 * 10,
		);
		// The rows are cursor stops like any other.
		await press("j", "j");
		expect(cursor(root)?.getAttribute("data-vim-key")).toMatch(/^huge\/d\//);
	});

	it("keeps a tab redone before its undo's document came on the version redone", async () => {
		const notes = snapshot.tabs[1];
		if (!notes) throw new Error("no notes tab");
		const older = {
			...notes,
			blocks: [{ id: "p", type: "prose" as const, markdown: "older" }],
		};
		// The document with version `shown` of the tab put back.
		const at = (shown: number) => ({
			...snapshot,
			tabs: snapshot.tabs.map((t) =>
				t.id === "notes" ? (shown ? notes : older) : t,
			),
			history: { notes: { versions: [{ tab: older }, { tab: notes }], shown } },
		});
		const [doc, setDoc] = createSignal<Snapshot>(at(1));
		const { root } = mount({ tab: "notes" }, { snapshot: doc });
		await settle();
		const tab = () => root.querySelector(".gv-tab:not([hidden])");
		await press("u");
		expect(tab()?.textContent).toContain("older");
		await press("Ctrl-r");
		expect(tab()?.textContent).toContain("hello");
		// The undo's document comes after the redo was asked.
		setDoc(at(0));
		await settle();
		expect(tab()?.textContent).toContain("hello");
		setDoc(at(1));
		await settle();
		expect(tab()?.textContent).toContain("hello");
	});

	it("leaves the commands that write out of a read-only palette", async () => {
		mount({}, { mutations: undefined, download: () => {} });
		await settle();
		await press("Meta-k");
		const labels = [...document.querySelectorAll(".gv-palette-label")].map(
			(el) => el.textContent,
		);
		expect(labels).toContain("Other: Download as one file");
		expect(labels).toContain("Review: Fold or unfold");
		expect(labels.filter((label) => label?.startsWith("Comments:"))).toEqual([
			"Comments: Expand or collapse threads",
		]);
	});

	it("lists the commands that write in the palette of a live page", async () => {
		mount();
		await settle();
		await press("Meta-k");
		const labels = [...document.querySelectorAll(".gv-palette-label")].map(
			(el) => el.textContent,
		);
		expect(labels).toEqual(
			expect.arrayContaining([
				"Comments: Resolve or unresolve thread",
				"Comments: Submit pending review",
				"Comments: Comment on line or selection",
				"Comments: Reply to thread",
				"Comments: General comment on the PR",
			]),
		);
	});

	it("lists each cancel key once in the help", async () => {
		mount();
		await settle();
		await press("g", "?");
		const keys = [...document.querySelectorAll(".gv-help-row kbd")].map(
			(el) => el.textContent,
		);
		expect(keys.filter((key) => key === "Escape")).toHaveLength(1);
		expect(keys.filter((key) => key === "Ctrl-c")).toHaveLength(1);
	});

	it("lists cancel once in the palette", async () => {
		mount();
		await settle();
		await press("Meta-k");
		const labels = [...document.querySelectorAll(".gv-palette-label")].map(
			(el) => el.textContent,
		);
		expect(labels.filter((label) => label?.includes("Cancel"))).toEqual([
			"Other: Cancel; closes help and the palette",
		]);
	});

	it("folds a section from its head with keys and a click", async () => {
		const sections: Snapshot = {
			...snapshot,
			tabs: [
				{
					id: "s",
					title: "Sections",
					blocks: [
						{
							id: "flow",
							type: "section",
							title: "Flow",
							blocks: [{ id: "p", type: "prose", markdown: "inside" }],
						},
					],
				},
			],
		};
		const { root, values } = mount({}, { snapshot: () => sections });
		await settle();
		const body = () =>
			root
				.querySelector('[data-fold="s/flow"] > .gv-fold-body')
				?.hasAttribute("hidden");
		await press("g", "g");
		expect(cursor(root)?.classList).toContain("gv-section-head");
		await press("z", "a");
		expect(body()).toBe(true);
		expect(values.folds).toEqual({ "s/flow": true });
		root
			.querySelector(".gv-section-head h2")
			?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		flush();
		expect(body()).toBe(false);
		expect(values.folds).toEqual({ "s/flow": false });
	});

	it("resolves the thread under the cursor from the command line", async () => {
		const { root, resolveThread } = mount();
		await settle();
		const run = async (line: string) => {
			await press(":");
			const prompt = document.querySelector<HTMLInputElement>(".gv-prompt");
			expect(prompt).not.toBeNull();
			if (!prompt) return;
			prompt.value = `:${line}`;
			prompt.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
			await settle();
		};
		await press("]", "c");
		await run("res");
		expect(resolveThread).not.toHaveBeenCalled();
		expect(root.querySelector(".gv-statusline")?.textContent).toContain(
			"Not a command: res (resolve)",
		);
		await run("resolve");
		expect(resolveThread).toHaveBeenCalledWith("t1", {
			id: expect.any(String),
			resolved: true,
		});
		expect(cursor(root)).not.toBeNull();
	});

	it("merges the document's head, not a newer one with the same diff", async () => {
		const merge = vi.fn((_: MergeInput) => Promise.resolve());
		const mutations = {
			showVersion: async () => {},
			dismiss: async () => {},
			retry: async () => {},
			addThread: () => Promise.resolve(),
			addReply: () => Promise.resolve(),
			resolveThread: () => Promise.resolve(),
			deleteComment: () => Promise.resolve(),
			addComment: () => Promise.resolve(),
			submitReview: () => Promise.resolve(),
			merge,
			close: () => Promise.resolve(),
			attach: () => Promise.resolve(""),
		};
		mount({}, { live: () => ({ ...live, headOid: "rebased" }), mutations });
		await settle();
		await press(":");
		const prompt = document.querySelector<HTMLInputElement>(".gv-prompt");
		if (!prompt) throw new Error("no prompt");
		prompt.value = ":merge squash";
		prompt.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
		);
		await settle();
		expect(merge).toHaveBeenCalledWith({
			id: expect.any(String),
			commitOid: "head",
			method: "SQUASH",
		});
	});

	it("closes an open PR, and says a closed one is closed already", async () => {
		const close = vi.fn((_: CloseInput) => Promise.resolve());
		const mutations = {
			showVersion: async () => {},
			dismiss: async () => {},
			retry: async () => {},
			addThread: () => Promise.resolve(),
			addReply: () => Promise.resolve(),
			resolveThread: () => Promise.resolve(),
			deleteComment: () => Promise.resolve(),
			addComment: () => Promise.resolve(),
			submitReview: () => Promise.resolve(),
			merge: () => Promise.resolve(),
			close,
			attach: () => Promise.resolve(""),
		};
		const run = async (line: string) => {
			await press(":");
			const prompt = document.querySelector<HTMLInputElement>(".gv-prompt");
			if (!prompt) throw new Error("no prompt");
			prompt.value = line;
			prompt.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
			await settle();
		};
		mount({}, { mutations });
		await settle();
		await run(":close");
		expect(close).toHaveBeenCalledWith({ id: expect.any(String) });
		for (const fn of cleanups.splice(0)) fn();

		close.mockClear();
		const status = { ...snapshot.pr.status, state: "CLOSED" as const };
		mount(
			{},
			{
				snapshot: () => ({ ...snapshot, pr: { ...snapshot.pr, status } }),
				mutations,
			},
		);
		await settle();
		await run(":close");
		expect(close).not.toHaveBeenCalled();
	});

	it("runs no animation frame's cursor work once it is gone", async () => {
		const { root, values } = mount();
		await settle();
		// A change to the rows queues the frame that puts the cursor back.
		root.querySelector("[data-cursor]")?.remove();
		await Promise.resolve();
		for (const fn of cleanups.splice(0)) fn();
		const cursors = values.cursors;
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(values.cursors).toBe(cursors);
	});

	it("switches tabs and remembers them", async () => {
		const { root, values } = mount();
		await settle();
		await press("g", "t");
		expect(values.tab).toBe("notes");
		expect(root.querySelector(".gv-prose")?.textContent).toBe("hello");
		expect(cursor(root)?.textContent).toBe("hello");
		await press("Meta-1");
		expect(values.tab).toBe("review");
	});

	it("comes back with each tab's scroll and the comment begun", async () => {
		const buffer = {
			scrolls: new Map(),
			drafts: new Map(),
			uploading: new Map(),
		};
		const values = {};
		mount(values, { buffer });
		await settle();
		await press("]", "u", "j", "c");
		const editor = document.querySelector("textarea");
		if (!editor) throw new Error("no editor");
		editor.value = "half a thought";
		editor.dispatchEvent(new Event("input", { bubbles: true }));
		editor.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
		);
		await settle();
		window.scrollTo(0, 120);
		await press("g", "t");
		window.scrollTo(0, 340);
		for (const fn of cleanups.splice(0)) fn();
		window.scrollTo(0, 0);
		mount(values, { buffer });
		expect(window.scrollY).toBe(340);
		await settle();
		await press("Meta-1");
		expect(window.scrollY).toBe(120);
		await press("c");
		expect(document.querySelector("textarea")?.value).toBe("half a thought");
	});

	it("puts the cursor back on a row that renders after the tab opens", async () => {
		const { root } = mount({ tab: "more", cursors: { more: "more/p:1" } });
		await settle();
		expect(cursor(root)?.textContent).toBe("second");
	});
});

describe("a GitHub stack", () => {
	// #7 is second of three in stack 4 on main: #6 below it, merged, and #8
	// above it, a draft.
	const entry = (
		position: number,
		number: number,
		rest: Partial<StackEntry> = {},
	): StackEntry => ({
		position,
		number,
		title: `PR ${number}`,
		state: "OPEN",
		isDraft: false,
		reviewDecision: "REVIEW_REQUIRED",
		checks: "SUCCESS",
		...rest,
	});
	const stack = {
		number: 4,
		baseRefName: "main",
		size: 3,
		entries: [
			entry(1, 6, { state: "MERGED", reviewDecision: "APPROVED" }),
			entry(2, 7, { reviewDecision: "CHANGES_REQUESTED", checks: "FAILURE" }),
			entry(3, 8, { isDraft: true, checks: "" }),
		],
	};
	const stacked: Snapshot = { ...snapshot, pr: { ...snapshot.pr, stack } };
	const withDescription: Snapshot = {
		...stacked,
		tabs: [
			{
				id: "description",
				title: "Description",
				blocks: [{ id: "d", type: "description" }],
			},
			...snapshot.tabs,
		],
	};
	const message = (root: Element) =>
		root.querySelector(".gv-statusline-message")?.textContent;
	const flat = (el: Element | null | undefined) =>
		el?.textContent?.replace(/\s+/g, " ").trim();

	it("shows the PR's place next to its number, with the PRs below and above it, before the live state comes", async () => {
		const openPr = vi.fn();
		const { root } = mount(
			{},
			{ snapshot: () => stacked, live: () => undefined, openPr },
		);
		await settle();
		expect(flat(root.querySelector(".gv-header .gv-stack"))).toBe(
			"2/3 ↓#6 ↑#8",
		);
		root
			.querySelector<HTMLButtonElement>(".gv-stack button:last-child")
			?.click();
		expect(openPr).toHaveBeenLastCalledWith(8);
	});

	it("goes up with ]s and Ctrl-k, down with [s and Ctrl-j, and says when there is no PR there", async () => {
		const openPr = vi.fn();
		mount({}, { snapshot: () => stacked, openPr });
		await settle();
		await press("]", "s");
		expect(openPr).toHaveBeenLastCalledWith(8);
		await press("[", "s");
		expect(openPr).toHaveBeenLastCalledWith(6);
		await press("Ctrl-k");
		expect(openPr).toHaveBeenLastCalledWith(8);
		await press("Ctrl-j");
		expect(openPr).toHaveBeenLastCalledWith(6);
		expect(document.querySelector(".gv-palette")).toBeNull();
		for (const fn of cleanups.splice(0)) fn();
		const top: Snapshot = {
			...snapshot,
			pr: {
				...snapshot.pr,
				stack: { ...stack, entries: stack.entries.slice(0, 2), size: 2 },
			},
		};
		const { root } = mount({}, { snapshot: () => top, openPr });
		await settle();
		await press("]", "s");
		expect(message(root)).toBe("#7 is the top of its stack");
		expect(flat(root.querySelector(".gv-stack"))).toBe("2/2 ↓#6 ↑top");
		expect(openPr).toHaveBeenCalledTimes(4);
	});

	it("says a PR in no stack has none, and shows no stack line", async () => {
		const openPr = vi.fn();
		const { root } = mount({}, { openPr });
		await settle();
		expect(root.querySelector(".gv-stack")).toBeNull();
		await press("]", "s");
		expect(message(root)).toBe("This PR is in no GitHub stack");
		expect(openPr).not.toHaveBeenCalled();
	});

	it("lists the whole stack beside the description, top first, and opens a PR clicked", async () => {
		const openPr = vi.fn();
		const { root } = mount({}, { snapshot: () => withDescription, openPr });
		await settle();
		const rungs = [...root.querySelectorAll(".gv-ladder li")];
		expect(
			rungs.map((rung) =>
				[...rung.querySelectorAll(".gv-ladder-pr, .gv-ladder-state")]
					.map(flat)
					.join(" | "),
			),
		).toEqual([
			"3/3 #8 PR 8 | ◌ draft",
			"2/3 #7 PR 7 | changes requested ✕",
			"1/3 #6 PR 6 | merged ✓",
			"main",
		]);
		expect(rungs[1]?.classList.contains("is-on")).toBe(true);
		rungs[2]?.querySelector("button")?.click();
		expect(openPr).toHaveBeenLastCalledWith(6);
		// The PR shown is not a link to itself.
		expect(rungs[1]?.querySelector("button")?.disabled).toBe(true);
	});

	it("has no ]s or [s, and no links, where no other PR's page opens", async () => {
		const { root } = mount({}, { snapshot: () => stacked });
		await settle();
		expect(root.querySelector(".gv-stack button")).toBeNull();
		expect(flat(root.querySelector(".gv-stack"))).toBe("2/3 ↓#6 ↑#8");
		await press("g", "?");
		const keys = [...root.querySelectorAll(".gv-help kbd")].map(
			(el) => el.textContent,
		);
		expect(keys).not.toContain("]s");
	});
});

describe("the config file's keys", () => {
	const path = "/home/rin/.config/graphvim/config.json";
	const configure = (keys: Record<string, Record<string, string[]>>) =>
		configureKeys(
			{
				vim: defaultBindings(),
				review: REVIEW_BINDINGS,
				graph: GRAPH_BINDINGS,
			},
			[["vim", "review", "graph"]],
			{ path, config: { keys } },
		);
	const texts = (root: Element, selector: string) =>
		[...root.querySelectorAll(selector)].map((el) => el.textContent);

	it("replace the defaults, and the help, palette and tab bar show them", async () => {
		const { root, values } = mount(
			{},
			{
				keys: configure({
					vim: { "move.first": ["Home"] },
					review: {
						"review.toggleReviewed": ["X"],
						"ui.help": ["H"],
						"ui.palette": ["Ctrl-p"],
						"tab.1": [],
						"tab.2": ["Alt-2"],
					},
				}),
			},
		);
		await settle();
		expect(root.querySelector(".gv-keys-error")).toBeNull();
		expect(texts(root, ".gv-tabbar button")).toEqual([
			"Review",
			"Notes",
			"More",
		]);
		let release = await hold("Alt");
		expect(tabKeys(root)).toEqual([null, "2", null]);
		release();
		release = await hold("Meta");
		expect(tabKeys(root)).toEqual([null, null, "3"]);
		release();
		await press("]", "u", "x");
		expect(values.reviewed).toBeUndefined();
		await press("X");
		expect(values.reviewed).toEqual({ h1: true });
		const first = root.querySelector(".gv-main [data-vim-stop]");
		await press("j", "g", "g");
		expect(cursor(root)).not.toBe(first);
		await press("Home");
		expect(cursor(root)).toBe(first);
		await press("g", "?");
		expect(root.querySelector(".gv-help")).toBeNull();
		await press("H");
		const listed = texts(root, ".gv-help kbd");
		expect(listed).toEqual(
			expect.arrayContaining(["Home", "X", "H", "Ctrl-p", "Alt-2", "Meta-3"]),
		);
		for (const gone of [
			"gg",
			"x",
			"g?",
			"Meta-k",
			"Meta-1",
			"Ctrl-1",
			"Meta-2",
		])
			expect(listed).not.toContain(gone);
		await press("Escape");
		await press("Ctrl-p");
		const rows = [...root.querySelectorAll(".gv-palette-item")].filter((row) =>
			row.textContent?.includes("Go to tab"),
		);
		expect(
			rows.map((row) => [
				row.querySelector(".gv-palette-label")?.textContent,
				texts(row, "kbd"),
			]),
		).toEqual([
			["Go to tab: Review", []],
			["Go to tab: Notes", ["Alt-2"]],
			["Go to tab: More", ["Meta-3", "Ctrl-3"]],
		]);
		await press("Escape");
		await press("Alt-2");
		expect(root.querySelector(".gv-tabbar .is-active")?.textContent).toBe(
			"Notes",
		);
	});

	it("are not used at all when one entry is wrong, and the page says why", async () => {
		const { root } = mount(
			{},
			{ keys: configure({ review: { "ui.help": ["g"], "tab.next": ["L"] } }) },
		);
		await settle();
		const error = root.querySelector(".gv-keys-error")?.textContent ?? "";
		expect(error).toContain(
			`${path}: keys.review["ui.help"] "g": runs at once, so "gg" (vim move.first) could never be typed`,
		);
		expect(error).toContain(". Every key is the default.");
		const release = await hold("Meta");
		expect(tabKeys(root)[0]).toBe("1");
		release();
		await press("g", "?");
		expect(root.querySelector(".gv-help")).not.toBeNull();
	});
});

describe("suggested comments", () => {
	// Two on lines of the Review tab's diff, one on the PR, in a tab of their
	// own.
	const withSuggestions: Snapshot = {
		...snapshot,
		tabs: [
			...snapshot.tabs,
			{
				id: "suggested",
				title: "Suggested",
				blocks: [
					{
						id: "s",
						type: "suggestions",
						items: [
							{
								id: "s1",
								kind: "error",
								severity: "high",
								title: "First",
								body: "fix a",
								path: "a.ts",
								side: "RIGHT",
								lines: [1, 2],
							},
							{
								id: "s2",
								kind: "flag",
								severity: "low",
								title: "On the PR",
								body: "tests?",
							},
							{
								id: "s3",
								kind: "error",
								severity: "low",
								title: "Second",
								body: "fix b",
								path: "b.ts",
								side: "RIGHT",
								lines: [11, 11],
							},
						],
					},
				],
			},
		],
	};
	const heads = (root: Element) =>
		[...root.querySelectorAll(".gv-suggestion")].map((el) => [
			el.getAttribute("data-suggestion"),
			el.className.match(/is-(\w+)/)?.[1],
		]);

	it("shows each under its last line in the Review tab's diff", async () => {
		const { root } = mount({}, { snapshot: () => withSuggestions });
		await settle();
		const row = root.querySelector(
			'.gv-line.is-add[data-path="a.ts"][data-line="2"]',
		);
		expect(row?.nextElementSibling?.getAttribute("data-suggestion")).toBe("s1");
		expect(heads(root)).toEqual([
			["s1", "open"],
			["s3", "open"],
		]);
	});

	it("approves, denies and skips decided ones with ]d", async () => {
		const { root, values } = mount({}, { snapshot: () => withSuggestions });
		await settle();
		await press("]", "d");
		expect(
			cursor(root)
				?.closest("[data-suggestion]")
				?.getAttribute("data-suggestion"),
		).toBe("s1");
		await press("Ctrl-y");
		expect(values.suggestions).toEqual({ s1: "approved" });
		expect(root.querySelector(".is-reviewed")).toBeNull();
		// On the line above it, dd leaves it be.
		await press("k", "d", "d");
		expect(values.suggestions).toEqual({ s1: "approved" });
		await press("g", "g", "]", "d");
		expect(
			cursor(root)
				?.closest("[data-suggestion]")
				?.getAttribute("data-suggestion"),
		).toBe("s3");
		await press("d", "d");
		expect(values.suggestions).toEqual({ s1: "approved", s3: "denied" });
		await press("d", "d");
		expect(values.suggestions).toEqual({ s1: "approved", s3: "open" });
	});

	it(":send posts every one not denied, then submits the review", async () => {
		const addThread = vi.fn((_: AddThreadInput) => Promise.resolve());
		const submitReview = vi.fn(() => Promise.resolve());
		const mutations = {
			showVersion: async () => {},
			dismiss: async () => {},
			retry: async () => {},
			addThread,
			addReply: () => Promise.resolve(),
			resolveThread: () => Promise.resolve(),
			deleteComment: () => Promise.resolve(),
			addComment: () => Promise.resolve(),
			submitReview,
			merge: () => Promise.resolve(),
			close: () => Promise.resolve(),
			attach: () => Promise.resolve(""),
		};
		const { root, values } = mount(
			{ suggestions: { s3: "denied" } },
			{ snapshot: () => withSuggestions, mutations },
		);
		await settle();
		await press(":");
		const prompt = document.querySelector<HTMLInputElement>(".gv-prompt");
		if (!prompt) throw new Error("no prompt");
		prompt.value = ":send approve LGTM";
		prompt.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
		);
		await settle();
		expect(addThread.mock.calls.map(([input]) => input)).toEqual([
			{
				id: expect.any(String),
				commitOid: "head",
				path: "a.ts",
				line: 2,
				side: "RIGHT",
				startLine: 1,
				startSide: "RIGHT",
				body: "fix a",
			},
		]);
		expect(submitReview).toHaveBeenCalledWith({
			id: expect.any(String),
			commitOid: "head",
			event: "APPROVE",
			body: "LGTM\n\ntests?",
		});
		expect(values.suggestions).toEqual({
			s1: "sent",
			s2: "sent",
			s3: "denied",
		});
		expect(heads(root)).toEqual([["s3", "denied"]]);
	});

	it("keeps replies and edits with the suggestion: denied, none is sent; taken back, all are", async () => {
		const addThread = vi.fn((_: AddThreadInput) => Promise.resolve());
		const submitReview = vi.fn((_: SubmitReviewInput) => Promise.resolve());
		const { root, values } = mount(
			{},
			{
				snapshot: () => withSuggestions,
				mutations: {
					showVersion: async () => {},
					dismiss: async () => {},
					retry: async () => {},
					addThread,
					addReply: () => Promise.resolve(),
					resolveThread: () => Promise.resolve(),
					deleteComment: () => Promise.resolve(),
					addComment: () => Promise.resolve(),
					submitReview,
					merge: () => Promise.resolve(),
					close: () => Promise.resolve(),
					attach: () => Promise.resolve(""),
				},
			},
		);
		const run = async (line: string) => {
			await press(":");
			const prompt = document.querySelector<HTMLInputElement>(".gv-prompt");
			if (!prompt) throw new Error("no prompt");
			prompt.value = line;
			prompt.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
			await settle();
		};
		// Types `text` in the editor open on s1 and submits it; answers what it
		// started with.
		const write = async (text: string) => {
			const box = root.querySelector<HTMLTextAreaElement>(
				'[data-suggestion="s1"] textarea',
			);
			if (!box) throw new Error("no editor on s1");
			const before = box.value;
			box.value = text;
			box.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Enter",
					metaKey: true,
					bubbles: true,
				}),
			);
			await settle();
			return before;
		};
		const replies = () =>
			[...root.querySelectorAll('[data-suggestion="s1"] [data-reply]')].map(
				(el) => el.querySelector(".gv-comment-body")?.textContent,
			);
		await settle();
		await press("]", "d", "r");
		expect(await write("one")).toBe("");
		// From the line it is under too, as with a thread.
		await press("k", "r");
		await write("two");
		await press("r");
		await write("three");
		expect(replies()).toEqual(["one", "two", "three"]);
		await run(":delete");
		expect(replies()).toEqual(["one", "two"]);
		await press("e");
		expect(await write("fix a, please")).toBe("fix a");
		await press("g", "g", "]", "d", "k", "e");
		expect(await write("fix a, please")).toBe("fix a, please");
		root
			.querySelector('[data-suggestion="s1"] [data-reply] .gv-comment-meta')
			?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		await press("e");
		expect(await write("one!")).toBe("one");
		expect(replies()).toEqual(["one!", "two"]);

		// Denied from a reply: the whole of it folds, takes no more, and stays.
		await press("d", "d");
		expect(replies()).toEqual([]);
		await press("r");
		expect(root.querySelector("textarea")).toBeNull();
		await press("t");
		expect(replies()).toEqual(["one!", "two"]);
		await run(":send");
		expect(addThread.mock.calls.map(([input]) => input.path)).toEqual(["b.ts"]);
		expect(submitReview.mock.calls[0]?.[0].body).toBe("tests?");

		await press("d", "d");
		expect(values.suggestions).toMatchObject({ s1: "open", s3: "sent" });
		await run(":send");
		expect(addThread.mock.calls[1]?.[0]).toMatchObject({
			path: "a.ts",
			body: "fix a, please",
			replies: ["one!", "two"],
		});
	});

	it("sends the replies to one on the PR after it in the review's body", async () => {
		const submitReview = vi.fn((_: SubmitReviewInput) => Promise.resolve());
		mount(
			{
				suggestions: { s1: "denied", s3: "denied" },
				edits: { s2: "any tests?" },
				replies: {
					r2: { suggestion: "s2", body: "later", at: "2026-01-02T00:00:00Z" },
					r1: { suggestion: "s2", body: "first", at: "2026-01-01T00:00:00Z" },
					r0: { suggestion: "s2", body: "", at: "2026-01-01T00:00:00Z" },
				},
			},
			{
				snapshot: () => withSuggestions,
				mutations: {
					showVersion: async () => {},
					dismiss: async () => {},
					retry: async () => {},
					addThread: () => Promise.resolve(),
					addReply: () => Promise.resolve(),
					resolveThread: () => Promise.resolve(),
					deleteComment: () => Promise.resolve(),
					addComment: () => Promise.resolve(),
					submitReview,
					merge: () => Promise.resolve(),
					close: () => Promise.resolve(),
					attach: () => Promise.resolve(""),
				},
			},
		);
		await settle();
		await press(":");
		const prompt = document.querySelector<HTMLInputElement>(".gv-prompt");
		if (!prompt) throw new Error("no prompt");
		prompt.value = ":send";
		prompt.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
		);
		await settle();
		expect(submitReview.mock.calls[0]?.[0].body).toBe(
			"any tests?\n\nfirst\n\nlater",
		);
	});

	it("a second :send while the first is queuing sends nothing more", async () => {
		let release = () => {};
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		const addThread = vi.fn((_: AddThreadInput) => pending);
		const submitReview = vi.fn(() => Promise.resolve());
		const mutations = {
			showVersion: async () => {},
			dismiss: async () => {},
			retry: async () => {},
			addThread,
			addReply: () => Promise.resolve(),
			resolveThread: () => Promise.resolve(),
			deleteComment: () => Promise.resolve(),
			addComment: () => Promise.resolve(),
			submitReview,
			merge: () => Promise.resolve(),
			close: () => Promise.resolve(),
			attach: () => Promise.resolve(""),
		};
		mount({}, { snapshot: () => withSuggestions, mutations });
		await settle();
		for (let i = 0; i < 2; i++) {
			await press(":");
			const prompt = document.querySelector<HTMLInputElement>(".gv-prompt");
			if (!prompt) throw new Error("no prompt");
			prompt.value = ":send";
			prompt.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
			await settle();
		}
		release();
		await settle();
		expect(addThread).toHaveBeenCalledTimes(2);
		expect(submitReview).toHaveBeenCalledTimes(1);
	});
});
