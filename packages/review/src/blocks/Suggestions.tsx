import { For } from "@solidjs/web";
import { createMemo } from "solid-js";
import { HunkView } from "../code/Hunk.tsx";
import { useReview } from "../context.ts";
import { SuggestionView } from "../threads/Suggestion.tsx";
import { DECISIONS, suggestionHunks } from "../threads/suggestions.ts";
import { Summary } from "./parts.tsx";
import type { BlockProps } from "./types.ts";

// Suggested review comments: the count of each decision, the ones on the PR,
// then the code each other one is on, which shows it under its lines (as
// every diff on the page does). Inline: the tab's diff shows that code, so
// the block leaves it out.
export function SuggestionsView(props: BlockProps<"suggestions">) {
	const review = useReview();
	const counts = createMemo(() =>
		DECISIONS.map((decision) => ({
			decision,
			n: props.block.items.filter(
				(item) => review.decision(item.id) === decision,
			).length,
		})).filter(({ n }) => n > 0),
	);
	const onPr = () => props.block.items.filter((item) => !item.path);
	const code = createMemo(() =>
		props.block.inline
			? []
			: suggestionHunks(props.block.items, review.host.snapshot().hunks),
	);
	return (
		<div class="gv-suggestions">
			<div
				class="gv-suggestions-head"
				data-vim-stop="block-head"
				data-vim-group="block"
				data-vim-key={`${props.id}:head`}
			>
				<span>Suggested comments</span>
				<For each={counts()}>
					{(count) => (
						<span class={["gv-suggestions-count", count.decision]}>
							{count.n} {count.decision}
						</span>
					)}
				</For>
			</div>
			<Summary text={props.block.summary} id={props.id} />
			<For each={onPr()}>
				{(item) => <SuggestionView item={item} anchor={props.id} />}
			</For>
			<For each={code()}>
				{(span) => (
					<HunkView
						id={`${props.id}/${span.hunk}`}
						hunk={span.hunk}
						lines={span.lines}
					/>
				)}
			</For>
		</div>
	);
}
