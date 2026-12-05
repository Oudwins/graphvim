import type { Engine, Stop } from "@graphvim/vim";
import type { JSX } from "@solidjs/web";
import { Show } from "@solidjs/web";
import { fromEngine } from "./reactive.ts";

type StatuslineSlot = () => JSX.Element;

export function Statusline(props: {
	engine: Engine;
	left?: StatuslineSlot;
	right?: StatuslineSlot;
	// What the cursor is on; defaults to the stop's key or kind.
	where?: (stop: Stop) => string;
}) {
	const mode = fromEngine(props.engine, ["mode", "selection"], () =>
		props.engine.mode().toUpperCase(),
	);
	const keys = fromEngine(
		props.engine,
		["keys"],
		() => props.engine.count() + props.engine.pending(),
	);
	const where = fromEngine(props.engine, ["cursor"], () => {
		const stop = props.engine.cursor();
		if (!stop) return "";
		return props.where ? props.where(stop) : (stop.key ?? stop.kind ?? "");
	});
	const message = fromEngine(props.engine, ["message"], () =>
		props.engine.message(),
	);
	return (
		<div class="gv-statusline" data-vim-ignore>
			<span class="gv-statusline-mode" data-mode={mode()}>
				{mode()}
			</span>
			<Show when={props.left}>
				{(slot) => <span class="gv-statusline-slot">{slot()()}</span>}
			</Show>
			<span class="gv-statusline-where">{where()}</span>
			<span class="gv-statusline-keys">{keys()}</span>
			<span class="gv-statusline-message">{message()}</span>
			<Show when={props.right}>
				{(slot) => (
					<span class="gv-statusline-slot gv-statusline-right">{slot()()}</span>
				)}
			</Show>
		</div>
	);
}
