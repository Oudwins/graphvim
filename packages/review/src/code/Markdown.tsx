import { createEffect } from "solid-js";
import { useReview } from "../context.ts";
import { engineResult } from "./async.ts";

// Links may come from PR text, so only http(s) targets stay clickable, and
// they open in a new tab.
function safeLinks(el: Element) {
	for (const a of el.querySelectorAll("a")) {
		if (!/^https?:/i.test(a.getAttribute("href") ?? ""))
			a.removeAttribute("href");
		a.target = "_blank";
		a.rel = "noreferrer";
	}
}

// Every block of the HTML (each list item for lists) becomes a cursor stop,
// so j and k move through text like through code.
function markRows(el: Element, id: string | undefined) {
	const rows = [...el.children].flatMap((child) =>
		child.matches("ul, ol") ? [...child.children] : [child],
	);
	rows.forEach((row, i) => {
		row.setAttribute("data-vim-stop", "text");
		if (id) row.setAttribute("data-vim-key", `${id}:${i}`);
	});
}

function fill(el: HTMLElement, html: string, rows: boolean, id?: string) {
	el.innerHTML = html;
	el.removeAttribute("data-vim-stop");
	el.removeAttribute("data-vim-key");
	safeLinks(el);
	if (rows) markRows(el, id);
}

// HTML rendered elsewhere (GitHub's comment bodies), made safe like markdown.
export function Html(props: { html: string; id?: string; class?: string }) {
	let el: HTMLDivElement | undefined;
	createEffect(
		() => ({ html: props.html, id: props.id }),
		({ html, id }) => {
			if (el) fill(el, html, true, id);
		},
	);
	return (
		<div
			class={["gv-md", props.class]}
			ref={(node) => {
				el = node;
			}}
		/>
	);
}

// Markdown through the markdown engine. Until it answers, the raw text shows
// as one plain row.
export function Markdown(props: {
	text: string;
	// Stop key prefix for the rows, so the cursor comes back to them.
	id?: string;
	// Whether each block is a cursor stop (default true).
	rows?: boolean;
	class?: string;
}) {
	const review = useReview();
	const html = engineResult(
		() => ({ text: props.text }),
		(input) => review.host.engines.markdown(input),
	);
	let el: HTMLDivElement | undefined;
	createEffect(
		() => ({
			html: html(),
			text: props.text,
			rows: props.rows !== false,
			id: props.id,
		}),
		({ html, text, rows, id }) => {
			if (!el) return;
			if (html !== undefined) return fill(el, html, rows, id);
			el.textContent = text;
			if (rows) el.setAttribute("data-vim-stop", "text");
			if (rows && id) el.setAttribute("data-vim-key", `${id}:0`);
		},
	);
	return (
		<div
			class={["gv-md", props.class, { "is-plain": html() === undefined }]}
			ref={(node) => {
				el = node;
			}}
		/>
	);
}
