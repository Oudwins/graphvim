// PROTOTYPE (agent chat in the review). Tabs the agent writes: drafts with
// a version history, laid over the document through the overlay, so the
// review renders them with its own block views. And the scripted content:
// real blocks of the document format (prose, graph, table, excerpt, diff,
// findings, section), built from the loaded PR's files and hunks. Nothing
// is saved; NOTES.md says what a real version would write.
import type {
	Block,
	FindingsBlock,
	GraphBlock,
	Hunk,
	Snapshot,
	Tab,
} from "@graphvim/protocol";
import { createSignal } from "solid-js";
import { changedBlocks, type Overlay } from "./overlay.ts";

export type Version = {
	blocks: Block[];
	// What the agent said it changed, and the blocks that differ from the
	// version before.
	note: string;
	changed: string[];
	removed: string[];
};

export type Draft = {
	// The tab's id: a new tab's own, or the edited document tab's.
	id: string;
	kind: "new" | "edit";
	title: string;
	versions: Version[];
	at: number;
	kept: boolean;
};

let seq = 0;

export function createDrafts(
	overlay: Overlay,
	options: { label?: (draft: Draft) => string } = {},
) {
	const [drafts, setDrafts] = createSignal<readonly Draft[]>([]);
	// Draft id → showing the version before (the before/after toggle).
	const [before, setBefore] = createSignal<Readonly<Record<string, boolean>>>(
		{},
	);
	const label =
		options.label ??
		((d: Draft) => (d.kept ? d.title : `✎ ${d.title} · draft v${d.at + 1}`));

	const shownBlocks = (d: Draft, marks = before()) => {
		const back = marks[d.id] && d.at > 0;
		return d.versions[back ? d.at - 1 : d.at]?.blocks ?? [];
	};
	// The overlay follows the drafts: new tabs after the document's, and
	// edited tabs' new bodies.
	// Solid 2 applies writes on the next flush, so the new state is passed in.
	const sync = (all: readonly Draft[], marks = before()) => {
		overlay.setTabs(
			"drafts",
			all
				.filter((d) => d.kind === "new")
				.map(
					(d): Tab => ({
						id: d.id,
						title: label(d),
						blocks: shownBlocks(d, marks),
					}),
				),
		);
		overlay.setEdited(
			Object.fromEntries(
				all
					.filter((d) => d.kind === "edit")
					.map((d) => [d.id, shownBlocks(d, marks)]),
			),
		);
	};
	// Moving between versions leaves the before/after view.
	const leaveBefore = (id: string) => {
		const next = { ...before(), [id]: false };
		setBefore(next);
		return next;
	};
	const update = (id: string, change: (d: Draft) => Draft) => {
		const next = drafts().map((d) => (d.id === id ? change(d) : d));
		setDrafts(next);
		sync(next, leaveBefore(id));
		return next.find((d) => d.id === id);
	};
	const version = (
		prev: readonly Block[] | undefined,
		blocks: Block[],
		note: string,
	): Version => ({
		blocks,
		note,
		changed: changedBlocks(prev, blocks),
		removed: (prev ?? [])
			.filter((b) => !blocks.some((n) => n.id === b.id))
			.map((b) => b.id),
	});

	return {
		drafts,
		get: (id: string) => drafts().find((d) => d.id === id),
		before: (id: string) => Boolean(before()[id]),
		// A new tab with the agent's blocks.
		create: (title: string, blocks: Block[], note: string) => {
			const id = `agent-${++seq}`;
			const draft: Draft = {
				id,
				kind: "new",
				title,
				versions: [version(undefined, blocks, note)],
				at: 0,
				kept: false,
			};
			const next = [...drafts(), draft];
			setDrafts(next);
			sync(next);
			return draft;
		},
		// A change to one of the document's tabs; its first version is the
		// tab as the document has it.
		edit: (tab: Tab, blocks: Block[], note: string) => {
			const existing = drafts().find((d) => d.id === tab.id);
			if (existing) return update(tab.id, (d) => revise(d, blocks, note));
			const draft: Draft = {
				id: tab.id,
				kind: "edit",
				title: tab.title,
				versions: [
					version(undefined, [...tab.blocks], "As in the document"),
					version(tab.blocks, blocks, note),
				],
				at: 1,
				kept: false,
			};
			const next = [...drafts(), draft];
			setDrafts(next);
			sync(next);
			return draft;
		},
		revise: (id: string, blocks: Block[], note: string) =>
			update(id, (d) => revise(d, blocks, note)),
		// Undo / redo: which version the tab shows.
		go: (id: string, by: number) =>
			update(id, (d) => ({
				...d,
				at: Math.max(0, Math.min(d.versions.length - 1, d.at + by)),
			})),
		to: (id: string, at: number) => update(id, (d) => ({ ...d, at })),
		keep: (id: string) => update(id, (d) => ({ ...d, kept: true })),
		discard: (id: string) => {
			const next = drafts().filter((d) => d.id !== id);
			setDrafts(next);
			sync(next);
		},
		toggleBefore: (id: string) => {
			const d = drafts().find((x) => x.id === id);
			if (!d || d.at === 0) return false;
			const next = { ...before(), [id]: !before()[id] };
			setBefore(next);
			sync(drafts(), next);
			return true;
		},
		clear: () => {
			setDrafts([]);
			overlay.clear();
		},
	};

	function revise(d: Draft, blocks: Block[], note: string): Draft {
		// A new version drops the ones after the version shown, as an editor's
		// undo history does.
		const kept = d.versions.slice(0, d.at + 1);
		return {
			...d,
			versions: [...kept, version(kept.at(-1)?.blocks, blocks, note)],
			at: kept.length,
			// A kept tab the agent changes again is a draft again.
			kept: false,
		};
	}
}

export type Drafts = ReturnType<typeof createDrafts>;

// Shows a tab by id: the review's own tab bar button for it, once rendered.
export function showTab(id: string, tabs: () => readonly Tab[]) {
	const go = () => {
		const i = tabs().findIndex((t) => t.id === id);
		const button = document.querySelectorAll(".gv-tabbar button")[i];
		if (button instanceof HTMLElement) button.click();
	};
	requestAnimationFrame(() => requestAnimationFrame(go));
}

// ---------------------------------------------------------------- content

const changedHunks = (doc: Snapshot) =>
	doc.hunks.filter((h) => h.lines.some((l) => l.t === "+"));

// New-file line numbers of a hunk's first `n` lines with one.
const lines = (h: Hunk, n: number): number[] => {
	const nums = h.lines.flatMap((l) => (l.n ? [l.n] : []));
	const from = nums[0];
	const to = nums[Math.min(n, nums.length) - 1];
	return from && to ? [from, to] : [];
};

const short = (path: string) => path.split("/").pop() ?? path;

// The files the PR's data goes through, in the order the diff has them:
// non-test sources with added lines, at most four.
const flowFiles = (doc: Snapshot) => {
	const seen = new Set<string>();
	const out: { path: string; hunk: Hunk }[] = [];
	for (const h of changedHunks(doc)) {
		if (seen.has(h.path) || /test|spec/.test(h.path)) continue;
		seen.add(h.path);
		out.push({ path: h.path, hunk: h });
		if (out.length === 4) break;
	}
	return out;
};

const flowGraph = (doc: Snapshot, retry: boolean): GraphBlock => {
	const files = flowFiles(doc);
	const nodes: GraphBlock["nodes"] = [
		{
			id: "request",
			label: "Incoming request",
			kind: "entry",
			changed: "unchanged",
			description: "Where the data enters: a client call.",
			pseudocode: [],
			refs: [],
		},
		...files.map((f) => ({
			id: short(f.path).replace(/\W/g, "-"),
			label: short(f.path),
			kind: "module",
			group: f.path.split("/").slice(0, -1).join("/") || ".",
			changed: "modified" as const,
			description: `Changed in this PR: \`${f.path}\`.`,
			pseudocode: [],
			refs: [{ hunk: f.hunk.id }],
		})),
		...(retry
			? [
					{
						id: "retry",
						label: "Retry after the wait",
						kind: "path",
						changed: "added" as const,
						description:
							"When the call is refused, the client waits and sends it again.",
						pseudocode: ["wait for the time the answer gives", "send again"],
						refs: [],
					},
				]
			: []),
	];
	const chain = nodes.filter((n) => n.id !== "retry");
	const edges: GraphBlock["edges"] = chain
		.slice(1)
		.map((n, i) => ({ from: chain[i]?.id ?? "request", to: n.id }));
	if (retry && chain.length > 1)
		edges.push(
			{ from: chain[1]?.id ?? "request", to: "retry", label: "refused" },
			{ from: "retry", to: "request", label: "again" },
		);
	return {
		id: "flow",
		type: "graph",
		summary: retry
			? "The path through the changed files, **with the retry path** when a call is refused."
			: "The path a request takes through the changed files.",
		nodes,
		edges,
	};
};

// "Make me a tab that explains the data flow", and its revisions.
export function dataFlowTab(
	doc: Snapshot,
	stage: "first" | "retry" | "short",
): Block[] {
	const files = flowFiles(doc);
	const first = files[0];
	const intro: Block =
		stage === "short"
			? {
					id: "intro",
					type: "prose",
					markdown: [
						"- A request enters, then passes the changed files in order.",
						...files.map((f) => `- \`${short(f.path)}\`: changed here.`),
						"- A refused call is retried after the wait.",
					].join("\n"),
				}
			: {
					id: "intro",
					type: "prose",
					markdown: `How data moves through **${doc.pr.title}**, from the request to the last changed file. Each box links to its hunk.`,
				};
	const table: Block = {
		id: "steps",
		type: "table",
		columns: ["Step", "Where", "What changes"],
		rows: files.map((f, i) => [
			String(i + 1),
			`\`${f.path}\``,
			`${f.hunk.lines.filter((l) => l.t === "+").length} lines added`,
		]),
	};
	const excerpt: Block | undefined = first && {
		id: "entry-code",
		type: "excerpt",
		caption: `Where it starts: \`${first.path}\`.`,
		code: [{ hunk: first.hunk.id, lines: lines(first.hunk, 6) }],
	};
	return [
		intro,
		flowGraph(doc, stage !== "first"),
		...(stage === "short" ? [] : [table]),
		...(excerpt ? [excerpt] : []),
	];
}

// "Add a section to the Review tab": a findings section citing the diff.
export function reviewSection(doc: Snapshot): Block {
	const hunks = changedHunks(doc).slice(0, 2);
	const findings: FindingsBlock = {
		id: "agent-findings",
		type: "findings",
		summary: "Two places worth a second look, from the agent.",
		items: hunks.map((h, i) => ({
			title:
				i === 0
					? `Input is used before it is checked (${short(h.path)})`
					: `Retry has no upper bound (${short(h.path)})`,
			severity: i === 0 ? ("medium" as const) : ("low" as const),
			note:
				i === 0
					? "An empty value reaches the new code path. A guard at the top would make the intent explicit."
					: "A refused call is retried without a cap; worth a question to the author.",
			refs: [{ hunk: h.id, lines: lines(h, 3) }],
		})),
	};
	return {
		id: "agent-notes",
		type: "section",
		title: "Agent: things to check",
		blocks: [findings],
	};
}

// A rich chat answer (use case 3): a diagram, a table, highlighted code and
// a small diff, in the document's own block format.
export function richAnswer(doc: Snapshot): Block[] {
	const files = flowFiles(doc);
	const first = files[0];
	return [
		{ ...flowGraph(doc, false), id: "a-flow" },
		{
			id: "a-table",
			type: "table",
			columns: ["File", "Role"],
			rows: files.map((f, i) => [
				`\`${short(f.path)}\``,
				i === 0
					? "entry point"
					: i === files.length - 1
						? "last stop"
						: "passes it on",
			]),
		},
		...(first
			? [
					{
						id: "a-code",
						type: "excerpt" as const,
						caption: "The entry code, highlighted.",
						code: [{ hunk: first.hunk.id, lines: lines(first.hunk, 5) }],
					},
					{
						id: "a-diff",
						type: "diff" as const,
						hunks: [first.hunk.id],
						folded: [],
						files: [],
					},
				]
			: []),
	];
}

// Lines in the diff an answer cites: path, new-file line, its hunk.
export type Cite = { path: string; line: number; hunk: string; note: string };

export function citesFor(doc: Snapshot, path?: string): Cite[] {
	const hunks = changedHunks(doc);
	const h = hunks.find((x) => x.path === path) ?? hunks[0];
	if (!h) return [];
	// Lines of code, not comments: what a citation can stand on.
	const code = (l: { t: string; n?: number; text: string }) =>
		l.t === "+" && l.n && l.text.trim() && !/^\s*(\/\/|#|\*|\/\*)/.test(l.text);
	const added = h.lines.filter(code);
	const other = hunks.find((x) => x !== h);
	const otherLine = other?.lines.find(code);
	return [
		...(added[0]?.n
			? [
					{
						path: h.path,
						line: added[0].n,
						hunk: h.id,
						note: "right: the value is read here",
					},
				]
			: []),
		...(added[2]?.n
			? [
					{
						path: h.path,
						line: added[2].n,
						hunk: h.id,
						note: "but it is checked here",
					},
				]
			: []),
		...(other && otherLine?.n
			? [
					{
						path: other.path,
						line: otherLine.n,
						hunk: other.id,
						note: "and handled again here",
					},
				]
			: []),
	];
}

// The rows a cite points at in the review, for the jump.
// The new side's row in the cited hunk (a deleted line can have the same
// number).
export const citeSelector = (c: Cite) =>
	`[data-hunk="${CSS.escape(c.hunk)}"][data-path="${CSS.escape(c.path)}"][data-line="${c.line}"][data-vim-stop]:not([data-side="LEFT"])`;
