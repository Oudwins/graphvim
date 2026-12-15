import type { Comment, Thread } from "@graphvim/protocol";
import { For, Show } from "@solidjs/web";
import { Html } from "../code/Markdown.tsx";
import { useReview } from "../context.ts";
import { isQueued } from "../outbox.ts";
import { CommentEditor } from "./Editor.tsx";

// One comment: its meta line and each block of its body are cursor stops
// under id.
export function CommentView(props: { comment: Comment; id: string }) {
	return (
		<div
			class={[
				"gv-comment",
				{
					"is-pending": props.comment.state === "PENDING",
					"is-sending": isQueued(props.comment.id),
				},
			]}
		>
			<div
				class="gv-comment-meta"
				data-vim-stop="comment-meta"
				data-vim-key={props.id}
			>
				{props.comment.author?.login ?? "ghost"} ·{" "}
				{new Date(props.comment.createdAt).toLocaleString()}
				<Show when={props.comment.state === "PENDING"}>
					<span class="gv-badge">
						{isQueued(props.comment.id) ? "sending" : "pending"}
					</span>
				</Show>
			</div>
			<Html
				class="gv-comment-body"
				html={props.comment.bodyHTML}
				id={`${props.id}/body`}
			/>
		</div>
	);
}

// A review thread under the row it anchors to. The head, each comment's meta
// line and each block of its body are cursor stops, so the cursor moves
// through threads like any other text. Resolved threads start collapsed.
export function ThreadView(props: {
	thread: Thread;
	// The stop key of the row it sits under; replies open there.
	anchor: string;
}) {
	const review = useReview();
	const id = () => `${props.anchor}/${props.thread.id}`;
	const comments = () => props.thread.comments.nodes;
	const collapsed = () => review.isCollapsed(props.thread);
	return (
		<div
			class={[
				"gv-thread",
				{
					"is-collapsed": collapsed(),
					"is-resolved": props.thread.isResolved,
				},
			]}
			data-thread={props.thread.id}
			data-anchor={props.anchor}
		>
			<div
				class="gv-thread-head"
				data-vim-stop="thread-head"
				data-vim-key={id()}
			>
				{comments()[0]?.author?.login ?? "ghost"} · {comments().length} comment
				{comments().length === 1 ? "" : "s"}
				{props.thread.isResolved ? " · resolved" : ""}
				{props.thread.isOutdated ? " · outdated" : ""}
			</div>
			<Show when={!collapsed()}>
				<For each={comments()}>
					{(comment) => (
						<CommentView comment={comment} id={`${id()}/${comment.id}`} />
					)}
				</For>
			</Show>
		</div>
	);
}

// Threads whose line is not in the diff (outdated, or the line is gone),
// listed under one heading with a row each to anchor them.
export function OrphanThreads(props: { id: string }) {
	const review = useReview();
	return (
		<Show when={review.orphans().length > 0}>
			<section class="gv-section gv-orphans">
				<div
					class="gv-section-head"
					data-vim-stop="section-head"
					data-vim-group="section block"
					data-vim-key={`${props.id}/orphans`}
				>
					<h2>Other threads</h2>
				</div>
				<For each={review.orphans()}>
					{(thread) => {
						const key = () => `${props.id}/orphans/${thread.id}`;
						const editor = () => {
							const state = review.editor();
							return state?.at === key() ? state : undefined;
						};
						return (
							<>
								<div
									class="gv-orphan"
									data-vim-stop="orphan"
									data-vim-group="thread"
									data-vim-key={key()}
									data-thread={thread.id}
									data-anchor={key()}
								>
									{thread.path}:{thread.line ?? thread.originalLine}
								</div>
								<ThreadView thread={thread} anchor={key()} />
								<Show when={editor()} keyed>
									{(state) => <CommentEditor state={state} />}
								</Show>
							</>
						);
					}}
				</For>
			</section>
		</Show>
	);
}
