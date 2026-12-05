import type { Block } from "@graphvim/protocol";
import { For, Show } from "@solidjs/web";
import { useReview } from "../context.ts";

// A list of blocks, each under the problems the server found in it.
export function Blocks(props: { blocks: readonly Block[]; id: string }) {
	return (
		<For each={props.blocks}>
			{(block) => <BlockView block={block} id={`${props.id}/${block.id}`} />}
		</For>
	);
}

function BlockView(props: { block: Block; id: string }) {
	const review = useReview();
	return (
		<div class="gv-block" data-block={props.block.type}>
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
