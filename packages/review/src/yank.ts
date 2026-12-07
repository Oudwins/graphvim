type YankRow = {
	line?: { path: string; num: number };
	text: string;
};

// Diff or excerpt lines from one file yank as path:start-end, anything else as
// its text, one row per line.
export function yankText(rows: readonly YankRow[]) {
	const first = rows[0]?.line;
	const last = rows.at(-1)?.line;
	const code =
		first &&
		last &&
		rows.every((row) => row.line?.path === first.path) &&
		`${first.path}:${first.num}${last.num !== first.num ? `-${last.num}` : ""}`;
	return code
		? { text: code, code: true }
		: { text: rows.map((row) => row.text.trim()).join("\n"), code: false };
}
