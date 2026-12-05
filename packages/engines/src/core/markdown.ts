import { Marked } from "marked";
import { escapeHtml } from "../escape";
import type { MarkdownInput, MarkdownOutput } from "../types";

// Raw HTML shows as escaped text; a block of it becomes a paragraph, so it is
// an element like every other block.
const marked = new Marked({
	renderer: {
		html: ({ text, block }) =>
			block ? `<p>${escapeHtml(text)}</p>\n` : escapeHtml(text),
	},
});

export async function markdown({
	text,
}: MarkdownInput): Promise<MarkdownOutput> {
	return marked.parse(text, { async: false });
}
