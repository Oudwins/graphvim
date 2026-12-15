import type { Block, Hunk, Snapshot } from "@graphvim/protocol";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { fileRules } from "../files.ts";
import type { Engines, Host, Storage, UiState } from "../host.ts";
import { Review } from "../Review.tsx";

// happy-dom has no layout: a row is visible unless something hides it.
beforeAll(() => {
	Object.defineProperty(HTMLElement.prototype, "offsetParent", {
		get(this: HTMLElement) {
			return this.closest("[hidden]") ? null : document.body;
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

const snapshot = (
	blocks: Block[],
	bodyHTML = "",
	doc: Partial<Snapshot> = {},
): Snapshot => ({
	pr: {
		key: { owner: "o", repo: "r", number: 7 },
		generation: "g1",
		owner: "o",
		repo: "r",
		number: 7,
		url: "https://github.com/o/r/pull/7",
		title: "A PR",
		bodyHTML,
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
	files: [],
	hunks: [
		hunk("h1", "src/a.ts", 1),
		hunk("h2", "src/b.ts", 10),
		hunk("h3", "src/a.test.ts", 1),
	],
	tabs: [
		{ id: "one", title: "One", blocks },
		{
			id: "two",
			title: "Two",
			blocks: [{ id: "p", type: "prose", markdown: "two" }],
		},
	],
	sources: { "base:src/c.ts:1-2": ["c one", "c two"] },
	issues: [],
	stale: false,
	...doc,
});

// Engines that answer at once and record what was asked.
function engines() {
	const calls: { method: string; input: unknown }[] = [];
	const answer = <T,>(method: string, input: unknown, result: T) => {
		calls.push({ method, input });
		return Promise.resolve(result);
	};
	const value: Engines = {
		markdown: (input) => answer("markdown", input, `<p>${input.text}</p>`),
		highlight: (input) =>
			answer(
				"highlight",
				input,
				input.text.split("\n").map((line) => `<span>${line}</span>`),
			),
		signature: (input) => {
			const after = input.signature.split("\n");
			const lines = input.previous
				? [
						...input.previous
							.split("\n")
							.map((text) => ({ t: "-" as const, text, html: text })),
						...after.map((text) => ({ t: "+" as const, text, html: text })),
					]
				: after.map((text) => ({ text, html: text }));
			return answer("signature", input, lines);
		},
		layout: (input) =>
			answer("layout", input, {
				width: 400,
				height: 100 * input.nodes.length,
				groups: [],
				edges: input.edges.map(() => ({ points: [] })),
				nodes: Object.fromEntries(
					input.nodes.map((node, i) => [
						node.id,
						{
							x: 0,
							y: i * 100,
							width: 200,
							height: 80,
							lines: Math.min(12, node.signature?.split("\n").length ?? 0),
						},
					]),
				),
			}),
	};
	return { value, calls };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const fn of cleanups.splice(0)) fn();
});

function mount(
	blocks: Block[],
	bodyHTML = "",
	doc: Partial<Snapshot> = {},
	values: Partial<UiState> = {},
	overrides: Partial<Host> = {},
) {
	const storage: Storage = {
		get: (key) => values[key],
		set: (key, value) => {
			values[key] = value;
		},
	};
	const { value, calls } = engines();
	const host: Host = {
		snapshot: () => snapshot(blocks, bodyHTML, doc),
		live: () => undefined,
		connection: () => "offline",
		engines: value,
		storage,
		...overrides,
	};
	const root = document.createElement("div");
	document.body.append(root);
	const dispose = render(() => <Review host={host} />, root);
	cleanups.push(() => {
		dispose();
		root.remove();
	});
	return { root, calls, values };
}

const settle = async () => {
	for (let i = 0; i < 6; i++) {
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
				bubbles: true,
				cancelable: true,
			}),
		);
		flush();
	}
	await settle();
};

const cursor = (root: Element) =>
	root.querySelector(".gv-main [data-cursor]:not(g)");
const texts = (root: Element, selector: string) =>
	[...root.querySelectorAll(selector)].map((el) => el.textContent?.trim());
// Whether a fold around the element hides it.
const folded = (el: Element | null | undefined) =>
	Boolean(el?.closest("[data-folded]"));

describe("highlights", () => {
	const block: Block = {
		id: "q",
		type: "highlights",
		items: [
			{
				concern: "endpoints",
				title: "POST /x",
				note: "the route",
				flag: "look here",
				code: [{ hunk: "h1" }, { hunk: "h3" }],
			},
			{
				concern: "outside",
				title: "shared",
				note: "elsewhere",
				code: [{ path: "src/c.ts", lines: [1, 2], side: "base" }],
			},
		],
	};

	it("lists concerns in order with items, flags and their code", async () => {
		const { root } = mount([block]);
		await settle();
		expect(texts(root, ".gv-highlights .gv-section-head")).toEqual([
			"Outside the feature",
			"Endpoints",
			"Data and DB",
			"Security",
			"Performance",
		]);
		expect(texts(root, ".gv-finding-head")).toEqual(["shared", "POST /x"]);
		expect(root.querySelector(".gv-flag")?.textContent).toBe("look here");
		// Changed code is diff lines that take comments.
		const line = root.querySelector('.gv-line[data-hunk="h1"][data-line="2"]');
		expect(line?.getAttribute("data-vim-stop")).toBe("line");
		expect(folded(line)).toBe(false);
		// Test files and excerpts start folded.
		expect(folded(root.querySelector('.gv-line[data-hunk="h3"]'))).toBe(true);
		expect(
			folded(
				root.querySelector(".gv-line[data-unchanged][data-path='src/c.ts']"),
			),
		).toBe(true);
	});

	it("moves between items with }", async () => {
		const { root } = mount([block]);
		await settle();
		await press("}");
		expect(cursor(root)?.textContent).toBe("shared");
		// The excerpt's head, then the next item.
		await press("}", "}");
		expect(cursor(root)?.textContent).toBe("POST /x");
	});
});

describe("pseudocode", () => {
	it("shows steps as rows and the hunks folded per file", async () => {
		const { root } = mount([
			{
				id: "ps",
				type: "pseudocode",
				sections: [
					{
						title: "Flow",
						why: "why",
						pseudocode: ["a", "  b"],
						hunks: ["h1", "h2", "h3"],
					},
				],
			},
		]);
		await settle();
		expect(texts(root, ".gv-section-head h2")).toEqual(["1. Flow"]);
		expect(
			[...root.querySelectorAll(".gv-step")].map((el) =>
				el.getAttribute("data-vim-stop"),
			),
		).toEqual(["text", "text"]);
		expect(texts(root, ".gv-file-head .gv-path")).toEqual([
			"src/a.ts",
			"src/b.ts",
			"src/a.test.ts",
		]);
		expect(folded(root.querySelector('.gv-line[data-hunk="h1"]'))).toBe(true);
	});
});

describe("findings", () => {
	it("orders by severity within kinds and shows the refs", async () => {
		const { root } = mount([
			{
				id: "f",
				type: "findings",
				items: [
					{ title: "low", severity: "low", note: "n", refs: [{ hunk: "h1" }] },
					{ title: "high", severity: "high", note: "n", refs: [] },
					{ title: "mid", severity: "medium", note: "n", refs: [] },
				],
			},
		]);
		await settle();
		expect(texts(root, ".gv-finding-head")).toEqual([
			"high high",
			"medium mid",
			"low low",
		]);
		expect(
			root.querySelector(".gv-finding-head .gv-badge.high"),
		).not.toBeNull();
		expect(
			root.querySelectorAll('.gv-findings .gv-line[data-hunk="h1"]'),
		).toHaveLength(3);
	});
});

describe("excerpt", () => {
	it("shows its code open", async () => {
		const { root } = mount([
			{
				id: "e",
				type: "excerpt",
				caption: "cap",
				code: [
					{ path: "src/c.ts", lines: [1, 2], side: "base" },
					{ hunk: "h2" },
				],
			},
		]);
		await settle();
		const rows = root.querySelectorAll(".gv-excerpt-block .gv-line");
		expect(rows).toHaveLength(5);
		expect(folded(rows[0])).toBe(false);
		// Code from before the PR is numbered on the old side.
		expect(rows[0]?.querySelector(".gv-ln")?.textContent).toBe("1");
	});

	it("labels a slice with the range its ref names, from one side", async () => {
		const shifted: Hunk = {
			id: "s",
			path: "src/s.ts",
			header: "@@ -10,3 +20,4 @@",
			context: "",
			lines: [
				{ t: " ", o: 10, n: 20, text: "a" },
				{ t: "-", o: 11, text: "old b" },
				{ t: "+", n: 21, text: "b" },
				{ t: "+", n: 22, text: "c" },
				{ t: " ", o: 12, n: 23, text: "d" },
			],
		};
		const { root } = mount(
			[
				{
					id: "e",
					type: "excerpt",
					caption: "cap",
					code: [
						{ hunk: "s", lines: [21, 22] },
						{ hunk: "s", lines: [11, 11] },
					],
				},
			],
			"",
			{ hunks: [shifted] },
		);
		await settle();
		expect(texts(root, ".gv-hunk-head .gv-path")).toEqual([
			"src/s.ts:21-22",
			"src/s.ts:11-11",
		]);
	});
});

describe("table", () => {
	it("makes the header and each row a stop", async () => {
		const { root } = mount([
			{
				id: "t",
				type: "table",
				columns: ["A", "B"],
				rows: [
					["1", "`2`"],
					["3", "4"],
				],
			},
		]);
		await settle();
		const rows = [...root.querySelectorAll(".gv-table-row")];
		expect(rows.map((row) => row.getAttribute("data-vim-stop"))).toEqual([
			"block-head",
			"text",
			"text",
		]);
		expect(rows[1]?.querySelectorAll(".gv-table-cell")).toHaveLength(2);
		// Cells are markdown but not rows of their own.
		expect(rows[1]?.querySelector("[data-vim-stop]")).toBeNull();
	});
});

describe("html", () => {
	const block: Block = {
		id: "h",
		type: "html",
		title: "Delays",
		html: '<p id="x">x</p>',
	};
	const frameOf = (root: Element) => {
		const frame = root.querySelector<HTMLIFrameElement>(".gv-html iframe");
		if (!frame) throw new Error("no frame");
		return frame;
	};
	const post = (source: unknown, data: unknown) =>
		window.dispatchEvent(
			new MessageEvent("message", { data, source } as MessageEventInit),
		);

	it("sandboxes the markup with scripts only, behind a CSP that comes first", async () => {
		const { root } = mount([block]);
		await settle();
		const frame = frameOf(root);
		expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
		expect(frame.getAttribute("tabindex")).toBe("-1");
		const doc = frame.getAttribute("srcdoc") ?? "";
		expect(doc).toMatch(
			/^<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:">/,
		);
		expect(doc).toContain('<style id="gv-theme">:root {');
		expect(doc).toContain("color-scheme: ");
		// The bootstrap runs before the author's markup.
		expect(doc.indexOf("<script>")).toBeLessThan(doc.indexOf('<p id="x">'));
		expect(doc.endsWith('<body><p id="x">x</p></body></html>')).toBe(true);
	});

	it("takes the height its own frame reports, clamped, and ignores other senders", async () => {
		const { root } = mount([block]);
		await settle();
		const frame = frameOf(root);
		post(frame.contentWindow, { gv: "height", value: 200 });
		flush();
		expect(frame.style.height).toBe("200px");
		post(window, { gv: "height", value: 300 });
		post(null, { gv: "height", value: 300 });
		flush();
		expect(frame.style.height).toBe("200px");
		post(frame.contentWindow, { gv: "height", value: 10 });
		flush();
		expect(frame.style.height).toBe("80px");
		post(frame.contentWindow, { gv: "height", value: 100_000 });
		flush();
		expect(frame.style.height).toBe(
			`${Math.round(window.innerHeight * 0.7)}px`,
		);
	});

	it("keeps the height the block asks for", async () => {
		const { root } = mount([{ ...block, height: 240 }]);
		await settle();
		const frame = frameOf(root);
		post(frame.contentWindow, { gv: "height", value: 500 });
		flush();
		expect(frame.style.height).toBe("240px");
	});

	it("focuses the frame with Enter on its head and gives keys back on Escape", async () => {
		const { root } = mount([block]);
		await settle();
		const head = root.querySelector(".gv-html-head");
		expect(head?.getAttribute("data-vim-stop")).toBe("block-head");
		// The first stop of the tab is the html block's head.
		expect(cursor(root)).toBe(head);
		await press("Enter");
		const frame = frameOf(root);
		expect(document.activeElement).toBe(frame);
		post(frame.contentWindow, { gv: "key", key: "Escape" });
		await settle();
		expect(document.activeElement).not.toBe(frame);
		expect(cursor(root)).toBe(head);
	});
});

describe("entities", () => {
	it("lists fields with change marks and previous types", async () => {
		const { root } = mount([
			{
				id: "d",
				type: "entities",
				entities: [
					{
						name: "uploads",
						kind: "table",
						changed: "modified",
						description: "files",
						fields: [
							{ name: "a", type: "int", change: "added" },
							{
								name: "b",
								type: "bigint",
								previousType: "int",
								change: "modified",
							},
							{ name: "c", type: "text", change: "removed" },
						],
						refs: [{ hunk: "h1" }],
					},
				],
			},
		]);
		await settle();
		expect(texts(root, ".gv-field .gv-sign")).toEqual(["+", "~", "−"]);
		expect(root.querySelector(".gv-field.modified s")?.textContent).toBe("int");
		expect(root.querySelector(".gv-code-toggle-head")?.textContent).toBe(
			"Code (1)",
		);
		expect(
			folded(root.querySelector('.gv-entities .gv-line[data-hunk="h1"]')),
		).toBe(true);
	});
});

const contracts: Block = {
	id: "c",
	type: "interfaces",
	nodes: [
		{
			id: "route",
			label: "POST /x",
			kind: "route",
			tier: "stored-or-wire",
			changed: "modified",
			description: "the route",
			signature: "f(o: Options): Mode",
			previousSignature: "f(): Mode",
			pseudocode: [],
			refs: [{ hunk: "h1" }],
			types: [
				{ id: "options", expanded: [] },
				{ id: "mode", expanded: [] },
			],
		},
		{
			id: "plain",
			label: "plain",
			tier: "cross-feature",
			changed: "added",
			description: "no types",
			pseudocode: ["step"],
			refs: [],
			types: [],
		},
	],
	edges: [{ from: "route", to: "plain", label: "calls" }],
	types: [
		{
			id: "mode",
			name: "Mode",
			source: { path: "src/a.ts", line: 1, side: "head" },
			inline: true,
			type: '"a" | "b"',
			fields: [],
		},
		{
			id: "options",
			name: "Options",
			source: { path: "src/a.ts", line: 3, side: "head" },
			inline: true,
			fields: [
				{ name: "mode", type: "Mode", ref: "mode" },
				{ name: "next?", type: "Options", ref: "options" },
			],
		},
	],
};

describe("graph and interfaces", () => {
	it("asks for every signature and the layout when it mounts", async () => {
		const { calls } = mount([contracts]);
		await settle();
		expect(calls.filter((c) => c.method === "signature")).toEqual([
			{
				method: "signature",
				input: {
					signature: "f(o: Options): Mode",
					previous: "f(): Mode",
					path: "src/a.ts",
				},
			},
		]);
		// Laid out once, with the card text as drawn: diff signs and alias values.
		const layouts = calls.filter((c) => c.method === "layout");
		expect(layouts).toHaveLength(1);
		expect(layouts[0]?.input).toMatchObject({
			nodes: [
				{
					id: "route",
					tier: "stored-or-wire",
					signature:
						'- f(): Mode = "a" | "b"\n+ f(o: Options): Mode = "a" | "b"',
					types: [{ id: "options" }, { id: "mode" }],
				},
				{ id: "plain", tier: "cross-feature" },
			],
		});
	});

	it("draws cards with type links and jumps from a node to its details", async () => {
		const { root } = mount([contracts]);
		await settle();
		const card = root.querySelector('[data-node-id="route"] .gv-graph-card');
		expect(card?.querySelectorAll(".gv-sig")).toHaveLength(2);
		expect(
			card?.querySelector(".gv-type-link")?.getAttribute("data-type-id"),
		).toBe("options");
		expect(card?.querySelector(".gv-type-inline")?.textContent).toBe(
			' = "a" | "b"',
		);
		expect(texts(root, ".gv-detail h2")).toEqual([
			"POST /x modified",
			"plain added",
		]);
		// The graph is the first thing on the tab.
		await press("g", "g");
		expect(
			root.querySelector('[data-node-id="route"]')?.hasAttribute("data-cursor"),
		).toBe(true);
		await press("Enter");
		expect(cursor(root)?.getAttribute("data-vim-key")).toBe("one/c/route");
		await press("Ctrl-o");
		expect(
			root.querySelector('[data-node-id="route"]')?.hasAttribute("data-cursor"),
		).toBe(true);
	});

	it("inspects, pins and closes the types of the contract under the cursor", async () => {
		const { root } = mount([contracts]);
		await settle();
		await press("g", "g", "g", "d");
		const inspector = root.querySelector(".gv-inspector");
		expect(inspector?.querySelector(".gv-inspector-title")?.textContent).toBe(
			"POST /x",
		);
		expect(cursor(root)?.closest(".gv-inspector")).not.toBeNull();
		expect(cursor(root)?.textContent).toContain("Options");
		expect(texts(root, ".gv-type-definition-head")).toEqual([
			"Optionssrc/a.ts:3",
			"Modesrc/a.ts:1",
		]);
		// A self-reference stops instead of recursing.
		await press("z", "R");
		expect(root.querySelector(".gv-type-recursive")).not.toBeNull();
		// gq closes it and goes back to the node.
		await press("g", "q");
		expect(root.querySelector(".gv-inspector")).toBeNull();
		expect(
			root.querySelector('[data-node-id="route"]')?.hasAttribute("data-cursor"),
		).toBe(true);
		// On a contract without types, gd says so.
		await press("g", "d", "Escape");
		await press("g", "p");
		expect(root.querySelector(".gv-statusline-message")?.textContent).toBe(
			"Inspector pinned: it follows the cursor",
		);
	});

	it("closes a pinned inspector whose node a new document removed", async () => {
		const [doc, setDoc] = createSignal(snapshot([contracts]));
		const { root } = mount([contracts], "", {}, {}, { snapshot: doc });
		await settle();
		await press("g", "g", "g", "d", "g", "p");
		expect(root.querySelector(".gv-inspector")).not.toBeNull();
		expect(cursor(root)?.closest(".gv-inspector")).not.toBeNull();
		const nodes = contracts.type === "interfaces" ? contracts.nodes : [];
		setDoc(
			snapshot([
				{
					...contracts,
					nodes: nodes.filter((node) => node.id !== "route"),
					edges: [],
				},
			]),
		);
		await settle();
		expect(root.querySelector(".gv-inspector")).toBeNull();
		// The cursor is on a row still shown.
		expect(cursor(root)?.closest("[hidden], .gv-inspector")).toBeNull();
		expect(cursor(root)?.textContent).toBe("step");
		// The node coming back does not bring the inspector with it.
		setDoc(snapshot([contracts]));
		await settle();
		expect(root.querySelector(".gv-inspector")).toBeNull();
	});

	// `Mode` is on the base side; `Options` is in a file stored under an
	// escaped name, which GitHub does not know.
	const sourced: Block = {
		...contracts,
		types: contracts.types.map((type) => ({
			...type,
			source:
				type.id === "mode"
					? { path: "src/a.ts", line: 1, side: "base" }
					: { path: "src/a\\xff.ts", line: 3, side: "head" },
		})),
	};
	const links = (root: Element) =>
		[...root.querySelectorAll(".gv-type-source")].map((el) => [
			el.textContent,
			el.getAttribute("href"),
		]);
	it.each([
		[{ mergeBaseOid: "m" }, "https://github.com/o/r/blob/m/src/a.ts#L1"],
		[{ mergeBaseOid: "", baseRefOid: "b" }, null],
	])("links a definition to a commit GitHub has, by the file's real name (%o)", async (oids, href) => {
		const pr = { ...snapshot([]).pr, ...oids };
		const { root } = mount([sourced], "", { pr });
		await settle();
		await press("g", "g", "g", "d");
		// A recursive reference shows its source too.
		expect(Object.fromEntries(links(root))).toEqual({
			"src/a\\xff.ts:3": null,
			"src/a.ts:1": href,
		});
	});
});

describe("description", () => {
	it("shows the PR body as rows", async () => {
		const { root } = mount(
			[{ id: "d", type: "description" }],
			"<p>body</p><ul><li>one</li><li>two</li></ul>",
		);
		await settle();
		expect(
			[...root.querySelectorAll(".gv-description [data-vim-stop]")].map((el) =>
				el.getAttribute("data-vim-key"),
			),
		).toEqual(["one/d:0", "one/d:1", "one/d:2"]);
		expect(cursor(root)?.textContent).toBe("body");
	});

	it("shows the PR's conversation comments after the body", async () => {
		const comment = (id: string, login: string, bodyHTML: string) => ({
			id,
			bodyHTML,
			createdAt: "2026-03-02T09:00:00Z",
			url: "",
			state: "SUBMITTED" as const,
			author: { login },
		});
		const { root } = mount(
			[{ id: "d", type: "description" }],
			"<p>body</p>",
			{},
			{},
			{
				live: () => ({
					viewer: "me",
					headOid: "head",
					baseRefName: "main",
					baseRefOid: "base",
					diffHash: "hash",
					viewerReview: "",
					pendingReviewId: "",
					threads: [],
					comments: [
						comment("IC1", "anna", "<p>first</p>"),
						comment("IC2", "kai", "<p>second</p>"),
					],
				}),
			},
		);
		await settle();
		expect(
			[...root.querySelectorAll(".gv-description-row [data-vim-stop]")].map(
				(el) => el.getAttribute("data-vim-key"),
			),
		).toEqual([
			"one/d:0",
			"one/d/comments/IC1",
			"one/d/comments/IC1/body:0",
			"one/d/comments/IC2",
			"one/d/comments/IC2/body:0",
		]);
		expect(texts(root, ".gv-conversation .gv-comment-body")).toEqual([
			"first",
			"second",
		]);
		expect(
			root.querySelector(".gv-conversation .gv-comment-meta")?.textContent,
		).toContain("anna");
	});

	it("says when there is none", async () => {
		const { root } = mount([{ id: "d", type: "description" }], " ");
		await settle();
		expect(cursor(root)?.textContent).toBe("No description.");
	});
});

describe("diff", () => {
	it("starts test files folded and keeps the user's fold", async () => {
		const { root, values } = mount([
			{ id: "diff", type: "diff", hunks: ["h1", "h3"], folded: [], files: [] },
		]);
		await settle();
		const line = (id: string) =>
			root.querySelector(`.gv-line[data-hunk="${id}"]`);
		expect(folded(line("h1"))).toBe(false);
		expect(folded(line("h3"))).toBe(true);
		const head = root.querySelectorAll(".gv-file-head")[1];
		expect(head?.textContent).toContain("src/a.test.ts");
		// The hunk inside is not folded on its own.
		expect(
			root
				.querySelector('[data-fold="one/diff/h3"]')
				?.hasAttribute("data-folded"),
		).toBe(false);
		await press("]", "]", "]", "]");
		expect(cursor(root)).toBe(head);
		await press("Enter");
		expect(folded(line("h3"))).toBe(false);
		expect(values.folds?.["one/diff/src/a.test.ts:h3"]).toBe(false);
	});

	it("folds files and counts hunks reviewed by the config file's rules, under the user's marks", async () => {
		const files = fileRules([
			[
				{ match: "^src/b\\.ts$", reviewed: true },
				{ match: "\\.test\\.ts$", fold: false },
			],
		]);
		const diff: Block[] = [
			{
				id: "diff",
				type: "diff",
				hunks: ["h1", "h2", "h3"],
				folded: [],
				files: [],
			},
		];
		const { root } = mount(diff, "", {}, {}, { files });
		await settle();
		const line = (id: string) =>
			root.querySelector(`.gv-line[data-hunk="${id}"]`);
		expect(folded(line("h1"))).toBe(false);
		expect(folded(line("h2"))).toBe(true);
		expect(folded(line("h3"))).toBe(false);
		expect(root.querySelector(".gv-diff-head")?.textContent).toBe(
			"1/3 hunks reviewed",
		);
		expect(root.querySelector(".gv-statusline-right")?.textContent).toBe(
			"1/3 reviewed",
		);

		// The user unmarked it: their mark wins over the rule.
		const marked = mount(diff, "", {}, { reviewed: { h2: false } }, { files });
		await settle();
		expect(marked.root.querySelector(".gv-diff-head")?.textContent).toBe(
			"0/3 hunks reviewed",
		);
	});

	it("names each hunk by its range under its file's head, not by the path again", async () => {
		const { root } = mount([
			{ id: "diff", type: "diff", hunks: ["h1"], folded: [], files: [] },
		]);
		await settle();
		expect(texts(root, ".gv-hunk-head .gv-path")).toEqual(["@@ -1,2 +1,2 @@"]);
	});
});

describe("a line without a newline at its end", () => {
	it("shows git's marker on that line, not as a row of its own", async () => {
		const marked: Hunk = {
			...hunk("h1", "src/a.ts", 1),
			lines: [
				{ t: " ", o: 1, n: 1, text: "h1 a" },
				{ t: "-", o: 2, text: "h1 old", noNewline: true },
				{ t: "+", n: 2, text: "h1 new" },
			],
		};
		const { root } = mount(
			[{ id: "diff", type: "diff", hunks: ["h1"], folded: [], files: [] }],
			"",
			{ hunks: [marked] },
		);
		await settle();
		const rows = [...root.querySelectorAll(".gv-line")];
		expect(rows.map((row) => row.getAttribute("data-line"))).toEqual([
			"1",
			"2",
			"2",
		]);
		expect(texts(root, ".gv-no-newline")).toEqual([
			"\\ No newline at end of file",
		]);
		expect(rows[1]?.querySelector(".gv-no-newline")).not.toBeNull();
		expect(rows[1]?.querySelector(".gv-code")?.textContent).toBe("h1 old");
		expect(root.querySelectorAll("[data-vim-stop=line]")).toHaveLength(3);
	});
});

describe("diff files without hunks", () => {
	const files: Snapshot["files"] = [
		{
			path: "logo.png",
			oldPath: "",
			status: "modified",
			binary: true,
			hunks: [],
		},
		{
			path: "src/new.ts",
			oldPath: "src/old.ts",
			status: "renamed",
			binary: false,
			hunks: [],
		},
		{
			path: "empty.txt",
			oldPath: "",
			status: "added",
			binary: false,
			hunks: [],
		},
	];

	it("lists each after the hunks, as a cursor stop", async () => {
		const { root } = mount(
			[
				{
					id: "diff",
					type: "diff",
					hunks: ["h1"],
					folded: [],
					files: ["logo.png", "src/new.ts", "empty.txt"],
				},
			],
			"",
			{ files },
		);
		await settle();
		expect(texts(root, ".gv-file-head")).toEqual([
			"src/a.ts+1 −1",
			"logo.pngbinaryno text changes",
			"src/old.ts → src/new.tsrenamedno text changes",
			"empty.txtaddedno text changes",
		]);
		await press("G");
		expect(cursor(root)?.textContent).toContain("empty.txt");
		await press("[", "[");
		expect(cursor(root)?.textContent).toContain("src/new.ts");
	});

	it("labels a file whose type changed", async () => {
		const { root } = mount(
			[
				{
					id: "diff",
					type: "diff",
					hunks: ["h1"],
					folded: [],
					files: ["link"],
				},
			],
			"",
			{
				files: [
					{
						path: "src/a.ts",
						oldPath: "src/a.ts",
						status: "typechanged",
						binary: false,
						hunks: ["h1"],
					},
					{
						path: "link",
						oldPath: "link",
						status: "typechanged",
						binary: true,
						hunks: [],
					},
				],
			},
		);
		await settle();
		expect(texts(root, ".gv-file-head")).toEqual([
			"src/a.tstype changed+1 −1",
			"linktype changedbinaryno text changes",
		]);
		expect(
			root.querySelector(".gv-file-head .gv-badge.typechanged")?.textContent,
		).toBe("type changed");
	});

	it("shows a mode change when both modes are known and differ", async () => {
		const { root } = mount(
			[
				{
					id: "diff",
					type: "diff",
					hunks: ["h1"],
					folded: [],
					files: ["run.sh", "same.sh", "new.sh"],
				},
			],
			"",
			{
				files: [
					{
						path: "src/a.ts",
						oldPath: "src/a.ts",
						status: "modified",
						binary: false,
						oldMode: "100644",
						newMode: "100755",
						hunks: ["h1"],
					},
					{
						path: "run.sh",
						oldPath: "run.sh",
						status: "modified",
						binary: false,
						oldMode: "100755",
						newMode: "100644",
						hunks: [],
					},
					{
						path: "same.sh",
						oldPath: "same.sh",
						status: "modified",
						binary: false,
						oldMode: "100644",
						newMode: "100644",
						hunks: [],
					},
					{
						path: "new.sh",
						oldPath: "",
						status: "added",
						binary: false,
						newMode: "100755",
						hunks: [],
					},
				],
			},
		);
		await settle();
		expect(texts(root, ".gv-file-head")).toEqual([
			"src/a.ts100644 → 100755+1 −1",
			"run.sh100755 → 100644no text changes",
			"same.shno text changes",
			"new.shaddedno text changes",
		]);
	});

	it("labels a copied file with the file it was copied from", async () => {
		const { root } = mount(
			[
				{
					id: "diff",
					type: "diff",
					hunks: [],
					folded: [],
					files: ["src/copy.ts"],
				},
			],
			"",
			{
				files: [
					{
						path: "src/copy.ts",
						oldPath: "src/a.ts",
						status: "copied",
						binary: false,
						hunks: [],
					},
				],
			},
		);
		await settle();
		expect(texts(root, ".gv-file-head")).toEqual([
			"src/a.ts → src/copy.tscopiedno text changes",
		]);
	});

	it("shows a block with no hunks", async () => {
		const { root } = mount(
			[
				{
					id: "diff",
					type: "diff",
					hunks: [],
					folded: [],
					files: ["logo.png"],
				},
			],
			"",
			{ files },
		);
		await settle();
		expect(texts(root, ".gv-diff-head")).toEqual(["No hunks to review"]);
		expect(texts(root, ".gv-file-head")).toEqual([
			"logo.pngbinaryno text changes",
		]);
	});
});

describe("surface", () => {
	it("shows the issues of the tab shown when the chosen one is gone", async () => {
		const { root } = mount(
			[{ id: "p", type: "prose", markdown: "one" }],
			"",
			{ issues: [{ tab: "one", block: "p", path: "", message: "broken" }] },
			{ tab: "gone" },
		);
		await settle();
		expect(texts(root, ".gv-prose")).toEqual(["one"]);
		expect(texts(root, ".gv-issue")).toEqual(["prose broken"]);
	});

	it("does not show the description above the tabs", async () => {
		const { root } = mount(
			[{ id: "p", type: "prose", markdown: "one" }],
			"<p>body</p>",
		);
		await settle();
		expect(root.textContent).not.toContain("body");
	});

	it("hides what a stale tab can no longer show", async () => {
		const { root, values } = mount([], "", {
			stale: true,
			tabs: [
				{
					id: "description",
					title: "Description",
					blocks: [{ id: "d", type: "description" }],
				},
				{
					id: "agent",
					title: "Agent",
					stale: true,
					blocks: [
						{ id: "ok", type: "prose", markdown: "still true" },
						{ id: "gone", type: "prose", markdown: "about old code" },
					],
				},
				{
					id: "old",
					title: "Old",
					stale: true,
					blocks: [{ id: "x", type: "prose", markdown: "all old" }],
				},
				{
					id: "fresh",
					title: "Fresh",
					blocks: [{ id: "y", type: "prose", markdown: "fresh" }],
				},
			],
			issues: [
				{ tab: "agent", block: "gone", path: "hunks[0]", message: "no hunk" },
				{ tab: "old", block: "x", path: "", message: "no hunk" },
			],
		});
		await settle();
		expect(root.querySelector("output.gv-stale")?.textContent).toContain(
			"Content whose code changed is hidden.",
		);
		expect(texts(root, ".gv-tabbar button")).toEqual([
			"Description",
			"Agent!",
			"Fresh",
		]);
		expect(
			root.querySelector(".gv-tabbar button.is-stale")?.getAttribute("title"),
		).toBe("Written for an earlier version of the PR");
		await press("Ctrl-2");
		expect(values.tab).toBe("agent");
		expect(texts(root, ".gv-prose")).toEqual(["still true"]);
		expect(root.querySelector(".gv-issue")).toBeNull();
		await press("Ctrl-3");
		expect(values.tab).toBe("fresh");
	});

	it("shows the stale bar only for a stale document", async () => {
		const { root } = mount([{ id: "p", type: "prose", markdown: "one" }]);
		await settle();
		expect(root.querySelector(".gv-stale")).toBeNull();
		expect(root.querySelector(".is-stale")).toBeNull();
	});

	it("lists the ex commands in help", async () => {
		mount([{ id: "p", type: "prose", markdown: "one" }]);
		await settle();
		await press("g", "?");
		expect(texts(document.body, ".gv-help-row kbd")).toContain(
			":submit [comment|approve|changes] [body]",
		);
	});
});
