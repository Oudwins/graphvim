import type { Ref } from "@graphvim/protocol";
import { Show } from "@solidjs/web";
import { Foldable } from "../code/Foldable.tsx";
import { RefsView } from "../code/Hunk.tsx";
import { Markdown } from "../code/Markdown.tsx";

// A coloured label: a change state, a severity, or plain text.
export function Badge(props: { text: string; kind?: string }) {
	return (
		<span class={["gv-badge", props.kind ?? props.text]}>{props.text}</span>
	);
}

// A block's optional markdown summary, one stop per paragraph.
export function Summary(props: { text?: string; id: string }) {
	return (
		<Show when={props.text}>
			{(text) => (
				<Markdown class="gv-summary" text={text()} id={`${props.id}/summary`} />
			)}
		</Show>
	);
}

// "Code (n)" over a list of refs, folded until opened.
export function CodeToggle(props: { id: string; refs: readonly Ref[] }) {
	return (
		<Show when={props.refs.length > 0}>
			<Foldable
				id={`${props.id}/code`}
				folded
				class="gv-code-toggle"
				head={
					<div
						class="gv-code-toggle-head"
						data-vim-stop="code-head"
						data-vim-key={`${props.id}/code:head`}
					>
						Code ({props.refs.length})
					</div>
				}
			>
				<RefsView id={`${props.id}/code`} refs={props.refs} />
			</Foldable>
		</Show>
	);
}
