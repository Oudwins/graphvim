import { For, Show } from "@solidjs/web";
import { createMemo } from "solid-js";
import { RefsView } from "../code/Hunk.tsx";
import { Markdown } from "../code/Markdown.tsx";
import { findingGroups, kindLabels } from "./logic.ts";
import { Badge, Summary } from "./parts.tsx";
import type { BlockProps } from "./types.ts";

// Concerns to check, grouped by kind and most severe first, each with the
// code it is about.
export function FindingsView(props: BlockProps<"findings">) {
	const groups = createMemo(() => findingGroups(props.block.items));
	return (
		<div class="gv-findings">
			<Summary text={props.block.summary} id={props.id} />
			<For each={groups()}>
				{(group) => (
					<section class="gv-section">
						<Show when={group.kind}>
							{(kind) => (
								<div
									class="gv-section-head"
									data-vim-stop="section-head"
									data-vim-group="section"
									data-vim-key={`${props.id}/kind:${kind()}`}
								>
									<h2>{kindLabels[kind()] ?? kind()}</h2>
								</div>
							)}
						</Show>
						<For each={group.items}>
							{({ item, index }) => {
								const key = `${props.id}/${index}`;
								return (
									<div class="gv-finding">
										<div
											class="gv-finding-head"
											data-vim-stop="block-head"
											data-vim-group="block"
											data-vim-key={key}
										>
											<Badge text={item.severity} /> {item.title}
										</div>
										<Markdown text={item.note} id={`${key}/note`} />
										<RefsView id={key} refs={item.refs} />
									</div>
								);
							}}
						</For>
					</section>
				)}
			</For>
		</div>
	);
}
