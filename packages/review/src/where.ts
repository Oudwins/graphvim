import type { TurnContext } from "@graphvim/protocol";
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
