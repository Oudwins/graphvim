import type { SuggestionsItem } from "@graphvim/protocol";
import { Show } from "@solidjs/web";
import { Markdown } from "../code/Markdown.tsx";
import { useReview } from "../context.ts";
import { placeOf } from "./suggestions.ts";

const stateLabels = {
	open: "draft · not sent",
	approved: "approved",
	denied: "denied",
	sent: "sent",
} as const;

// A suggested comment, drawn as a draft review comment under the row it is
// on (or in its block, for one on the PR). Its head is a cursor stop that ]d
// and [d stop at until it is decided; a denied one shows only its head.
export function SuggestionView(props: {
	item: SuggestionsItem;
	// The stop key of the row or block it sits under.
	anchor: string;
}) {
	const review = useReview();
	const decision = () => review.decision(props.item.id);
	const id = () => `${props.anchor}/suggestion:${props.item.id}`;
	return (
		<div
			class={["gv-suggestion", `is-${decision()}`]}
			data-suggestion={props.item.id}
		>
			<div
				class="gv-suggestion-head"
				data-vim-stop="suggestion"
				data-vim-key={id()}
				data-vim-group={
					decision() === "open" ? "suggestion undecided" : "suggestion"
				}
			>
				<span class={["gv-suggestion-kind", props.item.kind]}>
					{props.item.kind}
				</span>
				<span class={["gv-badge", props.item.severity]}>
					{props.item.severity}
				</span>
				<span class="gv-suggestion-title">{props.item.title}</span>
				<Show when={!props.item.path}>
					<span class="gv-suggestion-place">{placeOf(props.item)}</span>
				</Show>
				<span class="gv-suggestion-state">{stateLabels[decision()]}</span>
			</div>
			<Show when={decision() !== "denied"}>
				<Markdown
					class="gv-suggestion-body"
					text={props.item.body}
					id={`${id()}/body`}
				/>
				<Show when={props.item.note}>
					{(note) => (
						<div class="gv-suggestion-note">
							<span class="gv-suggestion-why">why · for you only</span>
							<Markdown text={note()} id={`${id()}/note`} />
						</div>
					)}
				</Show>
			</Show>
		</div>
	);
}
