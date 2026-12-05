import type { Binding, Engine } from "@graphvim/vim";
import { For, Show } from "@solidjs/web";
import { createMemo, createSignal } from "solid-js";
import { describe, reachable } from "./keymap.ts";

export type PaletteAction = {
	readonly id: string;
	readonly label: string;
	readonly keys: readonly string[];
	readonly group?: string;
	run(): void;
};

// Whether text has every word of the query in it, in any case: how the
// palette finds its actions.
export const matchesQuery = (query: string, text: string) => {
	const lower = text.toLowerCase();
	return query
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean)
		.every((word) => lower.includes(word));
};

// Lists every binding whose command exists and that no later binding
// overrides, plus any extras the consumer supplies (tabs, commands with no
// key), less the commands in `omit`. Filtered by words in the input.
export function Palette(props: {
	engine: Engine;
	extras?: () => readonly PaletteAction[];
	omit?: readonly string[];
	open: () => boolean;
	onClose: () => void;
}) {
	const [query, setQuery] = createSignal("");
	const [selected, setSelected] = createSignal(0);

	const actions = createMemo((): readonly PaletteAction[] => {
		const seen = new Set(props.omit);
		const list: PaletteAction[] = [];
		for (const extra of props.extras?.() ?? []) {
			if (props.omit?.includes(extra.id)) continue;
			list.push(extra);
			seen.add(extra.id);
		}
		for (const binding of reachable(props.engine.keymap())) {
			if (seen.has(binding.command)) continue;
			seen.add(binding.command);
			list.push(bindingAction(props.engine, binding));
		}
		return list;
	});

	const matches = createMemo(() =>
		actions().filter((action) =>
			matchesQuery(query(), `${action.label} ${action.keys.join(" ")}`),
		),
	);

	const run = (action: PaletteAction) => {
		props.onClose();
		action.run();
	};

	const onKey = (ev: KeyboardEvent) => {
		const list = matches();
		if (ev.key === "ArrowDown" || (ev.ctrlKey && ev.key === "n")) {
			ev.preventDefault();
			setSelected((i) => (list.length ? (i + 1) % list.length : 0));
		} else if (ev.key === "ArrowUp" || (ev.ctrlKey && ev.key === "p")) {
			ev.preventDefault();
			setSelected((i) =>
				list.length ? (i - 1 + list.length) % list.length : 0,
			);
		} else if (ev.key === "Enter") {
			ev.preventDefault();
			const pick = list[selected()];
			if (pick) run(pick);
		} else if (ev.key === "Escape") {
			ev.preventDefault();
			props.onClose();
		}
	};

	return (
		<Show when={props.open()}>
			<div class="gv-palette" data-vim-ignore>
				<input
					class="gv-palette-input"
					// Focused on every open: autofocus works once per page.
					ref={(el) => queueMicrotask(() => el.focus())}
					placeholder="Command..."
					onInput={(ev) => {
						setQuery(ev.currentTarget.value);
						setSelected(0);
					}}
					onKeyDown={onKey}
					onBlur={() => props.onClose()}
				/>
				<ul class="gv-palette-list">
					<For each={matches()}>
						{(action, i) => (
							<li
								class={`gv-palette-item${i() === selected() ? " is-active" : ""}`}
								onMouseDown={(ev) => {
									ev.preventDefault();
									run(action);
								}}
							>
								<span class="gv-palette-label">{action.label}</span>
								<span class="gv-palette-keys">
									<For each={action.keys}>{(k) => <kbd>{k}</kbd>}</For>
								</span>
							</li>
						)}
					</For>
				</ul>
			</div>
		</Show>
	);
}

function bindingAction(engine: Engine, binding: Binding): PaletteAction {
	const label = `${binding.group ?? "Command"}: ${describe(binding)}`;
	return {
		id: binding.command,
		label,
		keys: [binding.sequence],
		group: binding.group,
		run: () => engine.execute(binding.command, { args: binding.args }),
	};
}
