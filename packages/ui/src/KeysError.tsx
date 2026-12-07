import { Show } from "@solidjs/web";
import { createSignal } from "solid-js";

// Why the config file's keys or file rules were not used, in a corner above
// the status line until its × closes it. Nothing when they were.
export function KeysError(props: { text: string }) {
	const [closed, setClosed] = createSignal(false);
	return (
		<Show when={props.text && !closed()}>
			<output class="gv-keys-error" data-vim-ignore>
				<span>{props.text}</span>
				<button
					type="button"
					aria-label="Close"
					onClick={() => setClosed(true)}
				>
					×
				</button>
			</output>
		</Show>
	);
}
