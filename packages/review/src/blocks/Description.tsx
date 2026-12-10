import { Show } from "@solidjs/web";
import { Html } from "../code/Markdown.tsx";
import { useReview } from "../context.ts";
import { StackLadder } from "../stack.tsx";
import type { BlockProps } from "./types.ts";

// The PR's description as GitHub renders it, one cursor stop per paragraph,
// with the PR's GitHub stack beside it when it is in one.
export function DescriptionView(props: BlockProps<"description">) {
	const review = useReview();
	const html = () => review.host.snapshot().pr.bodyHTML;
	return (
		<div class="gv-description-row">
			<Description id={props.id} html={html()} />
			<StackLadder
				host={review.host}
				number={review.host.snapshot().pr.number}
			/>
		</div>
	);
}

function Description(props: { id: string; html: string }) {
	const html = () => props.html;
	return (
		<Show
			when={html().trim()}
			fallback={
				<div
					class="gv-description-empty"
					data-vim-stop="text"
					data-vim-key={`${props.id}:0`}
				>
					No description.
				</div>
			}
		>
			<Html class="gv-description" html={html()} id={props.id} />
		</Show>
	);
}
