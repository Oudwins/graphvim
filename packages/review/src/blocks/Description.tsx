import { For, Show } from "@solidjs/web";
import { Html } from "../code/Markdown.tsx";
import { useReview } from "../context.ts";
import { StackLadder } from "../stack.tsx";
import { CommentView } from "../threads/Thread.tsx";
import type { BlockProps } from "./types.ts";

// The PR's description as GitHub renders it, one cursor stop per paragraph,
// then the PR's conversation comments, with the PR's GitHub stack beside
// them when it is in one.
export function DescriptionView(props: BlockProps<"description">) {
	const review = useReview();
	const html = () => review.host.snapshot().pr.bodyHTML;
	const comments = () => review.live()?.comments ?? [];
	return (
		<div class="gv-description-row">
			<div>
				<Description id={props.id} html={html()} />
				<div class="gv-conversation">
					<For each={comments()}>
						{(comment) => (
							<CommentView
								comment={comment}
								id={`${props.id}/comments/${comment.id}`}
							/>
						)}
					</For>
				</div>
			</div>
			<StackLadder host={review.host} />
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
