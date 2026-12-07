import { createEffect } from "solid-js";
import { inlineValue, type TypeDefinition, typeMentions } from "./logic.ts";

// A signature line as the signature engine gives it; `t` marks the lines of
// a before → after diff.
export type SigLine = { t?: "+" | "-" | " "; text: string; html?: string };

const signClass = { "+": "add", "-": "del", " ": "ctx" };

// Makes the referenced types in highlighted code explain themselves: a short
// alias gets its value beside its name, any other type becomes a button that
// opens it in the inspector (`data-type-id`).
function decorate(
	el: Element,
	definitions: readonly TypeDefinition[],
	before: boolean,
) {
	if (!definitions.length) return;
	const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	const texts: Text[] = [];
	while (walker.nextNode())
		if (walker.currentNode instanceof Text) texts.push(walker.currentNode);
	let seen = "";
	for (const text of texts) {
		const content = text.data;
		const parts: (Node | string)[] = [];
		let from = 0;
		for (const { at, definition } of typeMentions(content, definitions, seen)) {
			const end = at + definition.name.length;
			const value = inlineValue(definition, before);
			parts.push(content.slice(from, at));
			if (value) {
				const span = document.createElement("span");
				span.className = "gv-type-inline";
				span.textContent = ` = ${value}`;
				parts.push(definition.name, span);
			} else {
				const button = document.createElement("button");
				button.type = "button";
				button.className = "gv-type-link";
				button.title = `Inspect ${definition.name}`;
				button.dataset.typeId = definition.id;
				button.textContent = definition.name;
				parts.push(button);
			}
			from = end;
		}
		seen += content;
		if (parts.length) text.replaceWith(...parts, content.slice(from));
	}
}

// One line of a signature, highlighted once the engine answers. With `id`
// it is a cursor stop.
export function SignatureLine(props: {
	line: SigLine;
	definitions: readonly TypeDefinition[];
	id?: string;
}) {
	let el: HTMLSpanElement | undefined;
	createEffect(
		() => ({
			line: props.line,
			definitions: props.definitions,
		}),
		({ line, definitions }) => {
			if (!el) return;
			if (line.html === undefined) el.textContent = line.text;
			else el.innerHTML = line.html;
			decorate(el, definitions, line.t === "-");
		},
	);
	return (
		<div
			class={["gv-sig", props.line.t && signClass[props.line.t]]}
			data-vim-stop={props.id ? "text" : undefined}
			data-vim-key={props.id}
		>
			{props.line.t && <span class="gv-sig-sign">{props.line.t}</span>}
			<span
				class="gv-code"
				ref={(node) => {
					el = node;
				}}
			/>
		</div>
	);
}
