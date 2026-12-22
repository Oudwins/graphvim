import { Marked, type Tokens } from "marked";
import { escapeHtml } from "../escape";
import type { MarkdownInput, MarkdownOutput } from "../types";
import { highlightLines, langFor } from "./highlight";

const VIDEO = /^[^?#]+\.(mp4|webm|mov)([?#]|$)/i;

// A fenced code block whose language the highlighter knows carries its
// highlighted lines; one that fails to highlight shows as plain code.
type Code = Tokens.Code & { lines?: string[] };

// Raw HTML shows as escaped text; a block of it becomes a paragraph, so it is
// an element like every other block. An image whose URL is a video's shows as
// a video; its URL keeps the entities the markdown has, as an image's does.
const marked = new Marked({
	async: true,
	walkTokens: async (t) => {
		const lang = t.type === "code" && t.lang && langFor(t.lang.split(/\s/)[0]);
		if (!lang) return;
		(t as Code).lines = await highlightLines(t.text, lang).catch(
			() => undefined,
		);
	},
	renderer: {
		html: ({ text, block }) =>
			block ? `<p>${escapeHtml(text)}</p>\n` : escapeHtml(text),
		image: ({ href, text }) =>
			VIDEO.test(href) &&
			`<video controls preload="metadata" src="${href.replaceAll('"', "%22")}" aria-label="${escapeHtml(text)}"></video>`,
		code: ({ lines }: Code) =>
			!!lines && `<pre><code>${lines.join("\n")}</code></pre>\n`,
	},
});

export async function markdown({
	text,
}: MarkdownInput): Promise<MarkdownOutput> {
	return marked.parse(text);
}
