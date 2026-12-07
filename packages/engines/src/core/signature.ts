import type { SignatureInput, SignatureOutput } from "../types";
import { highlightLines, langFor } from "./highlight";

export function lineDiff(a: string[], b: string[]) {
	const same = (i: number, j: number) => a[i].trimEnd() === b[j].trimEnd();
	const len = Array.from({ length: a.length + 1 }, () =>
		new Array<number>(b.length + 1).fill(0),
	);
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			len[i][j] = same(i, j)
				? len[i + 1][j + 1] + 1
				: Math.max(len[i + 1][j], len[i][j + 1]);
		}
	}
	const out: { t: "+" | "-" | " "; o?: number; n?: number }[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && same(i, j))
			out.push({ t: " ", o: i++, n: j++ });
		else if (i < a.length && (j === b.length || len[i + 1][j] >= len[i][j + 1]))
			out.push({ t: "-", o: i++ });
		else out.push({ t: "+", n: j++ });
	}
	return out;
}

export async function signature({
	signature: sig,
	previous,
	path,
}: SignatureInput): Promise<SignatureOutput> {
	const lang = langFor(path);
	const after = sig.split("\n");
	const afterHtml = await highlightLines(sig, lang);
	if (!previous) return after.map((text, n) => ({ text, html: afterHtml[n] }));
	const before = previous.split("\n");
	const beforeHtml = await highlightLines(previous, lang);
	return lineDiff(before, after).map(({ t, o, n }) =>
		t === "-"
			? { t, text: before[o!], html: beforeHtml[o!] }
			: { t, text: after[n!], html: afterHtml[n!] },
	);
}
