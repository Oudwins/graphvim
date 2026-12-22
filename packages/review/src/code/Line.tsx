import type { SuggestionsItem, Thread } from "@graphvim/protocol";
import { For, Show } from "@solidjs/web";
import { createMemo } from "solid-js";
import { useReview } from "../context.ts";
import { CommentEditor } from "../threads/Editor.tsx";
import { SuggestionView } from "../threads/Suggestion.tsx";
import { ThreadView } from "../threads/Thread.tsx";

const none: readonly Thread[] = [];
const noSuggestions: readonly SuggestionsItem[] = [];
const sameItems = <T,>(a: readonly T[], b: readonly T[]) =>
	a.length === b.length && a.every((item, i) => item === b[i]);

// One row of code: old and new line numbers, the +/- sign and the code,
// highlighted once `html` is there, then git's marker when the line is the
// last of its side and has no newline at its end. Diff rows carry what
// commenting needs (data-path, data-side, data-line, data-hunk) and get the
// threads anchored to their line, the suggested comments not sent yet (a
// sent one is a thread by then) and the editor opened on them underneath.
export function LineRow(props: {
	// The row's stop key, unique on the page.
	id: string;
	t: "+" | "-" | " ";
	o?: number;
	n?: number;
	text: string;
	html?: string;
	noNewline?: boolean;
	path: string;
	// The hunk the row is in; absent for unchanged code (excerpts), which can
	// be yanked but not commented on.
	hunk?: string;
}) {
	const review = useReview();
	const side = () => (props.t === "-" ? "LEFT" : "RIGHT");
	const num = () => (props.t === "-" ? props.o : props.n) ?? 0;
	// Memos that change only when this row's threads or editor do: a write
	// or a new outbox remakes the threads of every line, and a page has
	// thousands of rows.
	const threads = createMemo(
		() =>
			props.hunk === undefined
				? none
				: review.threadsAt(side(), num(), props.path),
		{ equals: sameItems },
	);
	const suggestions = createMemo(
		() =>
			props.hunk === undefined
				? noSuggestions
				: review
						.suggestionsAt(side(), num(), props.path)
						.filter((item) => review.decision(item.id) !== "sent"),
		{ equals: sameItems },
	);
	const editor = createMemo(() => {
		const state = review.editor();
		return state?.at === props.id ? state : undefined;
	});
	return (
		<>
			<div
				class={[
					"gv-line",
					{
						"is-add": props.t === "+",
						"is-del": props.t === "-",
						"has-thread": threads().length > 0,
					},
				]}
				data-vim-stop="line"
				data-vim-key={props.id}
				data-vim-group={threads().length ? "thread" : undefined}
				data-path={props.path}
				data-side={side()}
				data-line={num()}
				data-hunk={props.hunk}
				data-unchanged={props.hunk === undefined ? "" : undefined}
			>
				<span class="gv-ln">{props.o ?? ""}</span>
				<span class="gv-ln">{props.n ?? ""}</span>
				<span class="gv-sign">{props.t}</span>
				{props.html === undefined ? (
					<span class="gv-code">{props.text}</span>
				) : (
					<span class="gv-code" innerHTML={props.html} />
				)}
				<Show when={props.noNewline}>
					<span class="gv-no-newline">\ No newline at end of file</span>
				</Show>
			</div>
			<For each={threads()}>
				{(thread) => <ThreadView thread={thread} anchor={props.id} />}
			</For>
			<For each={suggestions()}>
				{(item) => <SuggestionView item={item} anchor={props.id} />}
			</For>
			<Show when={editor()} keyed>
				{(state) => <CommentEditor state={state} />}
			</Show>
		</>
	);
}
