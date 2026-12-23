import type {
	AddThreadInput,
	Block,
	Hunk,
	SuggestionsItem,
	Tab,
} from "@graphvim/protocol";
import { anchorKey } from "./logic.ts";

// What the user made of a suggested comment: none yet (open), approved,
// denied, or sent with their review.
export const DECISIONS = ["open", "approved", "denied", "sent"] as const;
export type Decision = (typeof DECISIONS)[number];

export const decisionOf = (
	decisions: Readonly<Record<string, string>>,
	id: string,
): Decision => DECISIONS.find((d) => d === decisions[id]) ?? "open";

// Ctrl-y or dd on suggestions: each takes `to`, or, when every one has it
// already, goes back to open.
export const toggled = (current: readonly Decision[], to: Decision) =>
	current.every((d) => d === to) ? "open" : to;

// Every suggestion the tabs show, by id; the first of an id wins, so a
// suggestion written in two tabs is one.
export function collectSuggestions(tabs: readonly Tab[]) {
	const all = new Map<string, SuggestionsItem>();
	const walk = (blocks: readonly Block[]) => {
		for (const block of blocks) {
			if (block.type === "section") walk(block.blocks);
			if (block.type !== "suggestions") continue;
			for (const item of block.items)
				if (!all.has(item.id)) all.set(item.id, item);
		}
	};
	for (const tab of tabs) walk(tab.blocks);
	return all;
}

// The suggestions on lines, by the row they sit under: the last of their
// lines, as GitHub shows a comment (see anchorRows).
export function placeSuggestions(
	items: Iterable<SuggestionsItem>,
	rows: ReadonlyMap<string, string>,
) {
	const byRow = new Map<string, SuggestionsItem[]>();
	for (const item of items) {
		const end = item.lines?.[1];
		if (!item.path || !item.side || end === undefined) continue;
		const row = rows.get(anchorKey(item.side, end, item.path));
		if (row) byRow.set(row, [...(byRow.get(row) ?? []), item]);
	}
	return byRow;
}

// Where a suggestion goes: `path:start-end`, or the PR.
export const placeOf = (item: SuggestionsItem) => {
	const [start, end] = item.lines ?? [];
	if (!item.path) return "PR comment";
	return `${item.path}:${start === end ? start : `${start}-${end}`}`;
};

// The stop key of a suggestion's head, under the row or block it sits on.
export const suggestionKey = (anchor: string, id: string) =>
	`${anchor}/suggestion:${id}`;

// The review comment a suggestion on lines makes, with the user's replies to
// it under it.
export const threadInput = (
	item: SuggestionsItem & Required<Pick<SuggestionsItem, "path" | "side">>,
	replies: string[],
	commitOid: string,
): Omit<AddThreadInput, "id"> => {
	const [start = 0, end = 0] = item.lines ?? [];
	return {
		commitOid,
		path: item.path,
		line: end,
		side: item.side,
		...(start !== end ? { startLine: start, startSide: item.side } : {}),
		body: item.body,
		...(replies.length ? { replies } : {}),
	};
};

// The hunks a block of suggestions shows, in the order its items name them:
// the span of its items' new-file lines, or the whole hunk when one of its
// items is on old-file lines.
export function suggestionHunks(
	items: readonly SuggestionsItem[],
	hunks: readonly Hunk[],
) {
	const spans = new Map<string, { hunk: string; lines?: number[] }>();
	for (const item of items) {
		const [start, end] = item.lines ?? [];
		if (!item.path || start === undefined || end === undefined) continue;
		const hunk = hunks.find(
			(h) =>
				h.path === item.path &&
				[start, end].every((n) =>
					h.lines.some((l) => (item.side === "LEFT" ? l.o : l.n) === n),
				),
		);
		if (!hunk) continue;
		const span = spans.get(hunk.id);
		const lines =
			item.side === "LEFT"
				? undefined
				: span
					? span.lines && [
							Math.min(span.lines[0] ?? start, start),
							Math.max(span.lines[1] ?? end, end),
						]
					: [start, end];
		spans.set(hunk.id, { hunk: hunk.id, lines });
	}
	return [...spans.values()];
}
