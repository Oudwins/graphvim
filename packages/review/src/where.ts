import type { ScreenLines, TurnContext } from "@graphvim/protocol";
import type { Engine } from "@graphvim/vim";
import { lineAt } from "./keys.ts";

// Where the page's cursor is, for a message to the agent: the tab shown,
// the block under the cursor, its hunk, and its diff line or the lines of
// the visual selection (V) on one file. Read off the rows' attributes, the
// ones the views write for the keys.
export function cursorContext(engine: Engine): TurnContext {
	const out: TurnContext = {};
	const tab = engine.scope();
	if (tab) out.tab = tab;
	const el = engine.cursor()?.el;
	if (!el) return out;
	const block = el.closest("[data-block-id]")?.getAttribute("data-block-id");
	if (block) out.block = block;
	const hunk = el.closest("[data-hunk]")?.getAttribute("data-hunk");
	if (hunk) out.hunk = hunk;
	const rows = engine.visualAnchor()
		? engine.selection().map((stop) => stop.el)
		: [el];
	const lines = rows.flatMap((row) => {
		const line = lineAt(row);
		return line ? [line] : [];
	});
	const first = lines[0];
	if (!first) return out;
	const same = lines.filter(
		(line) => line.path === first.path && line.side === first.side,
	);
	const nums = same.map((line) => line.num);
	out.path = first.path;
	out.side = first.side;
	out.lines = [Math.min(...nums), Math.max(...nums)];
	return out;
}

// What the page shows of the tab in view, for the agent's screen tool: the
// blocks, the diff lines of each file's side, and each graph's nodes, that
// are inside the window left of `right` (where the chat's panel starts).
// Measured inside the shown tab only: the hidden ones stay laid out.
export function screenContext(engine: Engine, right: number) {
	const window = { top: 0, left: 0, bottom: innerHeight, right };
	const tab = engine.root.querySelector(".gv-tab:not([hidden])");
	const seen = (el: Element, area = window) => {
		const r = el.getBoundingClientRect();
		return (
			r.width > 0 &&
			r.height > 0 &&
			r.bottom > area.top &&
			r.top < area.bottom &&
			r.right > area.left &&
			r.left < area.right
		);
	};
	const shown = (selector: string) =>
		[...(tab?.querySelectorAll(selector) ?? [])].filter((el) => seen(el));
	const blocks = [
		...new Set(
			shown("[data-block-id]").map(
				(el) => el.getAttribute("data-block-id") ?? "",
			),
		),
	];
	const files = new Map<string, ScreenLines>();
	for (const row of shown("[data-line][data-path]")) {
		const line = lineAt(row);
		if (!line) continue;
		const key = `${line.side}:${line.path}`;
		const at = files.get(key) ?? {
			path: line.path,
			side: line.side,
			lines: [line.num, line.num],
			hunks: [],
		};
		at.lines = [
			Math.min(at.lines[0] ?? line.num, line.num),
			Math.max(at.lines[1] ?? line.num, line.num),
		];
		const hunk = row.closest("[data-hunk]")?.getAttribute("data-hunk");
		if (hunk && !at.hunks.includes(hunk)) at.hunks.push(hunk);
		files.set(key, at);
	}
	const graphs = shown("[data-graph-id]").map((graph) => {
		const r = graph.getBoundingClientRect();
		const area = {
			top: Math.max(r.top, 0),
			left: Math.max(r.left, 0),
			bottom: Math.min(r.bottom, innerHeight),
			right: Math.min(r.right, right),
		};
		const node = (selector: string) =>
			graph.querySelector(selector)?.getAttribute("data-node-id") ?? undefined;
		return {
			block:
				graph.closest("[data-block-id]")?.getAttribute("data-block-id") ?? "",
			nodes: [...graph.querySelectorAll("[data-node-id]")]
				.filter((el) => seen(el, area))
				.map((el) => el.getAttribute("data-node-id") ?? ""),
			selected: node("[data-node-id][data-selected]"),
			cursor: node("[data-node-id][data-cursor]"),
		};
	});
	return {
		tab: engine.scope() || undefined,
		blocks,
		lines: [...files.values()],
		graphs,
	};
}
