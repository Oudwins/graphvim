import type { Hunk, Line, Ref } from "@graphvim/protocol";

// The lines of a hunk a ref selects, as indices into `hunk.lines`, picked as
// the server validates them: by new-file number, or, when no new-file line is
// in the range, by old-file number (code the hunk removes). The deletions
// right before a picked first addition come along, as the code it replaces.
// `range` is the first and last picked line's number on the side picked by,
// the range the ref names. Without lines it is the whole hunk; undefined when
// the range is not in the hunk.
export function sliceOf(hunk: Hunk, lines?: Ref["lines"]) {
	const [start, end] = lines ?? [];
	if (start === undefined || end === undefined)
		return { from: 0, to: hunk.lines.length - 1 };
	const pick = (side: "n" | "o") =>
		hunk.lines.flatMap((line, i) => {
			const num = line[side];
			return num !== undefined && num >= start && num <= end ? [i] : [];
		});
	const byNew = pick("n");
	const side = byNew.length ? "n" : "o";
	const picked = byNew.length ? byNew : pick("o");
	const first = picked[0];
	const last = picked.at(-1);
	if (first === undefined || last === undefined) return undefined;
	let from = first;
	if (hunk.lines[first]?.t === "+")
		while (from > 0 && hunk.lines[from - 1]?.t === "-") from--;
	return {
		from,
		to: last,
		range: [hunk.lines[first]?.[side], hunk.lines[last]?.[side]],
	};
}

// GitHub's side and line number for a diff line.
export const sideOf = (line: Line) => (line.t === "-" ? "LEFT" : "RIGHT");
export const numberOf = (line: Line) => (line.t === "-" ? line.o : line.n) ?? 0;

// The key `Snapshot.sources` holds an excerpt's text under.
export const sourceKey = (
	side: string,
	path: string,
	lines: readonly number[],
) => `${side}:${path}:${lines[0]}-${lines[1]}`;
