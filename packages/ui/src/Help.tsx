import type { Binding, Engine } from "@graphvim/vim";
import { For, type JSX, Show } from "@solidjs/web";
import { createMemo } from "solid-js";
import { describe, reachable } from "./keymap.ts";
import type { PaletteAction } from "./Palette.tsx";

// A group heading over its bindings, read straight off the engine's keymap,
// plus actions with no binding (ex commands) listed under their keys, then
// any groups of the page's own (`children`: gv-help-group and gv-help-row
// elements).
export function Help(props: {
	engine: Engine;
	extras?: () => readonly PaletteAction[];
	children?: JSX.Element;
	open: () => boolean;
	onClose: () => void;
}) {
	const groups = createMemo(() =>
		groupBindings([
			...reachable(props.engine.keymap()),
			...(props.extras?.() ?? []).map((action) => ({
				sequence: action.keys.join(" "),
				command: action.id,
				group: action.group,
				description: action.label.replace(`${action.group}: `, ""),
			})),
		]),
	);
	return (
		<Show when={props.open()}>
			<div class="gv-help" data-vim-ignore role="dialog" aria-label="Keys">
				<header class="gv-help-head">
					<h2>Keys</h2>
					<button type="button" onClick={props.onClose}>
						Close
					</button>
				</header>
				<dl class="gv-help-list">
					<For each={groups()}>
						{(group) => (
							<>
								<dt class="gv-help-group">{group.name}</dt>
								<For each={group.items}>
									{(binding) => (
										<div class="gv-help-row">
											<dt>
												<kbd>{binding.sequence}</kbd>
											</dt>
											<dd>{describe(binding)}</dd>
										</div>
									)}
								</For>
							</>
						)}
					</For>
					{props.children}
				</dl>
			</div>
		</Show>
	);
}

type HelpGroup = { name: string; items: Binding[] };

function groupBindings(bindings: readonly Binding[]): HelpGroup[] {
	const map = new Map<string, Binding[]>();
	for (const b of bindings) {
		const key = b.group ?? "Other";
		const arr = map.get(key) ?? [];
		arr.push(b);
		map.set(key, arr);
	}
	return [...map].map(([name, items]) => ({ name, items }));
}
