import { Marked } from "marked";
import { escapeHtml } from "../escape";
import type { MarkdownInput, MarkdownOutput } from "../types";

const VIDEO = /^[^?#]+\.(mp4|webm|mov)([?#]|$)/i;

// Raw HTML shows as escaped text; a block of it becomes a paragraph, so it is
// an element like every other block. An image whose URL is a video's shows as
// a video; its URL keeps the entities the markdown has, as an image's does.
const marked = new Marked({
	renderer: {
		html: ({ text, block }) =>
			block ? `<p>${escapeHtml(text)}</p>\n` : escapeHtml(text),
		image: ({ href, text }) =>
			VIDEO.test(href) &&
			`<video controls preload="metadata" src="${href.replaceAll('"', "%22")}" aria-label="${escapeHtml(text)}"></video>`,
	},
});

export async function markdown({
	text,
}: MarkdownInput): Promise<MarkdownOutput> {
	return marked.parse(text, { async: false });
}
