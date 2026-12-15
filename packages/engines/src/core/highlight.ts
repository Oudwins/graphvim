import {
	bundledLanguagesInfo,
	createHighlighter,
	stringifyTokenStyle,
} from "shiki";
import { escapeHtml } from "../escape";
import type { HighlightInput, HighlightOutput } from "../types";

const themes = {
	light: "github-light-default",
	dark: "github-dark-default",
} as const;

let highlighterPromise: ReturnType<typeof createHighlighter> | null = null;

// Starts the highlighter, its themes and regex engine, ahead of the first
// highlight; each language still loads with its first file.
export function warmHighlighter() {
	getHighlighter().catch(() => {});
}

function getHighlighter() {
	highlighterPromise ??= createHighlighter({
		themes: Object.values(themes),
		langs: [],
	});
	return highlighterPromise;
}

export function langFor(path: string) {
	const name = path.split(/[/\\]/).pop()!.toLowerCase();
	const ext = name.split(".").pop()!;
	return bundledLanguagesInfo.find(
		(l) => l.id === ext || l.aliases?.includes(ext),
	)?.id;
}

export async function highlightLines(text: string, lang: string | undefined) {
	const lines = text.split("\n");
	if (!lang || lines.length > 10_000) return lines.map(escapeHtml);
	const h = await getHighlighter();
	await h.loadLanguage(lang as unknown as Parameters<typeof h.loadLanguage>[0]);
	type CodeOptions = Parameters<typeof h.codeToTokens>[1];
	return h
		.codeToTokens(text, { lang, themes, defaultColor: false } as CodeOptions)
		.tokens.map((line) =>
			line
				.map(
					(t) =>
						`<span style="${stringifyTokenStyle(t.htmlStyle ?? {})}">${escapeHtml(t.content)}</span>`,
				)
				.join(""),
		);
}

export async function highlight({
	path,
	text,
}: HighlightInput): Promise<HighlightOutput> {
	return highlightLines(text, langFor(path));
}
