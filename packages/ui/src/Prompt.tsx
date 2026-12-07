import type { Engine, PromptHandler, PromptHooks } from "@graphvim/vim";
import { Show } from "@solidjs/web";
import { createSignal, onCleanup, onSettled } from "solid-js";

type Pending = {
	prefix: string;
	value: string;
	onSubmit: (value: string) => void;
	onCancel: () => void;
	hooks?: PromptHooks;
};

// `:` command line and `/` ? search prompts, in one input. The engine drives
// its open/close; the input keeps focus trapped and does not leak keys back to
// the engine (the engine's dispatchKey ignores input-focused events already).
export function Prompt(props: { engine: Engine }) {
	const [pending, setPending] = createSignal<Pending | null>(null);
	let input: HTMLInputElement | undefined;

	const handler: PromptHandler = {
		open(prefix, initial, onSubmit, onCancel, hooks) {
			setPending({ prefix, value: initial, onSubmit, onCancel, hooks });
			hooks?.input?.(initial);
			queueMicrotask(() => input?.focus());
		},
		close() {
			setPending(null);
		},
	};

	onSettled(() => {
		props.engine.setPromptHandler(handler);
	});
	onCleanup(() => {
		props.engine.setPromptHandler(null);
	});

	const onKey = (ev: KeyboardEvent) => {
		const p = pending();
		if (!p) return;
		if (
			ev.key === "Escape" ||
			(ev.key === "Backspace" && (input?.value.length ?? 0) <= p.prefix.length)
		) {
			ev.preventDefault();
			setPending(null);
			p.onCancel();
			return;
		}
		// Tab completes (the caller's way, else the command name) and never
		// moves focus off the line.
		if (ev.key === "Tab") {
			ev.preventDefault();
			if (!input) return;
			const line = input.value.slice(p.prefix.length);
			const complete = p.hooks?.complete;
			if (complete)
				input.value = p.prefix + complete(line, ev.shiftKey ? -1 : 1);
			else if (p.prefix === ":")
				input.value = p.prefix + props.engine.completeLine(line);
			p.hooks?.input?.(input.value.slice(p.prefix.length));
			return;
		}
		const move = p.hooks?.move;
		const dir =
			ev.key === "ArrowDown" || (ev.ctrlKey && ev.key === "n")
				? 1
				: ev.key === "ArrowUp" || (ev.ctrlKey && ev.key === "p")
					? -1
					: 0;
		if (move && dir) {
			ev.preventDefault();
			move(dir);
			return;
		}
		if (ev.key === "Enter") {
			ev.preventDefault();
			if (!input) return;
			const value = input.value.slice(p.prefix.length);
			setPending(null);
			p.onSubmit(value);
		}
	};

	return (
		<Show when={pending()} keyed>
			{(p) => (
				<input
					class="gv-prompt"
					data-vim-ignore
					ref={(el) => {
						input = el;
						el.value = p.prefix + p.value;
					}}
					onKeyDown={onKey}
					onInput={(ev) =>
						p.hooks?.input?.(ev.currentTarget.value.slice(p.prefix.length))
					}
					// Keys go nowhere while the line is open, so leaving it closes it.
					onBlur={() => {
						if (pending() !== p) return;
						setPending(null);
						p.onCancel();
					}}
				/>
			)}
		</Show>
	);
}
