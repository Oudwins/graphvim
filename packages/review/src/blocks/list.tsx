import type { Block } from "@graphvim/protocol";
import { For, Show } from "@solidjs/web";
import { useReview } from "../context.ts";

// A list of blocks, each under the problems the server found in it.
// `changed` names the blocks the tab's last change made, which are marked.
export function Blocks(props: {
	blocks: readonly Block[];
	id: string;
	changed?: ReadonlySet<string>;
}) {
	return (
		<For each={props.blocks}>
			{(block) => (
				<BlockView
					block={block}
					id={`${props.id}/${block.id}`}
					changed={props.changed?.has(block.id) ?? false}
				/>
			)}
		</For>
	);
}

function BlockView(props: { block: Block; id: string; changed: boolean }) {
	const review = useReview();
	return (
		<div
			class="gv-block"
			data-block={props.block.type}
			data-block-id={props.block.id}
			data-changed={props.changed ? "" : undefined}
		>
			<For each={review.issues(props.block.id)}>
				{(issue, i) => (
					<div
						class="gv-issue"
						data-vim-stop="issue"
						data-vim-key={`${props.id}/issue:${i()}`}
					>
						<strong>{issue.path || props.block.type}</strong> {issue.message}
					</div>
				)}
			</For>
			<Show when={props.block} keyed>
				{(block) => {
					const View = review.view(block.type);
					return <View block={block} id={props.id} />;
				}}
			</Show>
		</div>
	);
}
