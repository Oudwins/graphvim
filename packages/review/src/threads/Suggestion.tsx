import type { SuggestionsItem } from "@graphvim/protocol";
import { For, Show } from "@solidjs/web";
import { createMemo } from "solid-js";
import { Markdown } from "../code/Markdown.tsx";
import { useReview } from "../context.ts";
import { CommentEditor } from "./Editor.tsx";
import { placeOf, suggestionKey } from "./suggestions.ts";

const stateLabels = {
	open: "draft · not sent",
	approved: "approved",
	denied: "denied",
	sent: "sent",
} as const;

// A suggested comment, drawn as a draft review comment under the row it is
// on (or in its block, for one on the PR), with the user's replies to it and
// the editor opened on it. Its head is a cursor stop that ]d and [d stop at
// until it is decided; a denied one shows only its head until expanded.
export function SuggestionView(props: {
	item: SuggestionsItem;
	// The stop key of the row or block it sits under.
	anchor: string;
}) {
	const review = useReview();
	// The one :send sends: the first of its id in the document, as edited.
	const item = () => review.suggestion(props.item.id) ?? props.item;
	const body = createMemo(() => item().body);
	const replies = createMemo(() => review.repliesTo(props.item.id));
	const decision = () => review.decision(props.item.id);
	const id = () => suggestionKey(props.anchor, props.item.id);
	const editor = createMemo(() => {
		const state = review.editor();
		return state?.at === id() ? state : undefined;
	});
	return (
		<div
			class={["gv-suggestion", `is-${decision()}`]}
			data-suggestion={props.item.id}
			data-anchor={id()}
		>
			<div
				class="gv-suggestion-head"
				data-vim-stop="suggestion"
				data-vim-key={id()}
				data-vim-group={
					decision() === "open" ? "suggestion undecided" : "suggestion"
				}
			>
				<span class={["gv-suggestion-kind", item().kind]}>{item().kind}</span>
				<span class={["gv-badge", item().severity]}>{item().severity}</span>
				<span class="gv-suggestion-title">{item().title}</span>
				<Show when={!item().path}>
					<span class="gv-suggestion-place">{placeOf(item())}</span>
				</Show>
				<span class="gv-suggestion-state">
					{review.isEdited(props.item.id) ? "edited · " : ""}
					{replies().length
						? `${replies().length} ${replies().length === 1 ? "reply" : "replies"} · `
						: ""}
					{stateLabels[decision()]}
				</span>
			</div>
			<Show when={!review.isSuggestionCollapsed(props.item.id)}>
				<Markdown
					class="gv-suggestion-body"
					text={body()}
					id={`${id()}/body`}
				/>
				<Show when={item().note}>
					{(note) => (
						<div class="gv-suggestion-note">
							<span class="gv-suggestion-why">why · for you only</span>
							<Markdown text={note()} id={`${id()}/note`} />
						</div>
					)}
				</Show>
				{/* By id, so a reply keeps its rows when another one changes. */}
				<For each={replies().map((reply) => reply.id)}>
					{(reply) => (
						<ReplyView
							suggestion={props.item.id}
							reply={reply}
							id={`${id()}/${reply}`}
						/>
					)}
				</For>
			</Show>
			<Show when={editor()} keyed>
				{(state) => <CommentEditor state={state} />}
			</Show>
		</div>
	);
}

// The user's reply to a suggestion, drawn as a pending comment of a thread:
// it goes to GitHub with the suggestion, or not at all.
function ReplyView(props: { suggestion: string; reply: string; id: string }) {
	const review = useReview();
	const reply = () =>
		review.repliesTo(props.suggestion).find((r) => r.id === props.reply);
	const body = createMemo(() => reply()?.body ?? "");
	return (
		<div class="gv-comment is-pending" data-reply={props.reply}>
			<div
				class="gv-comment-meta"
				data-vim-stop="comment-meta"
				data-vim-key={props.id}
			>
				{review.live()?.viewer ?? "you"} ·{" "}
				{new Date(reply()?.at ?? "").toLocaleString()}
			</div>
			<Markdown class="gv-comment-body" text={body()} id={`${props.id}/body`} />
		</div>
	);
}
