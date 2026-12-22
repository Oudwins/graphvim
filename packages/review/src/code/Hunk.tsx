import type { Code, Hunk, Ref } from "@graphvim/protocol";
import { For, Show } from "@solidjs/web";
import { createMemo } from "solid-js";
import { useReview } from "../context.ts";
import { engineResult } from "./async.ts";
import { Foldable, Problem } from "./Foldable.tsx";
import { LineRow } from "./Line.tsx";
import { sliceOf } from "./slice.ts";
import { Rows } from "./Window.tsx";

// Highlights each side of a hunk as one text, so constructs spanning lines
// colour right, and gives the HTML of each line by its index in the hunk.
function createHunkHighlight(hunk: () => Hunk) {
	const review = useReview();
	const sides = createMemo(() => {
		const lines = hunk().lines;
		return {
			path: hunk().path,
			old: lines.filter((line) => line.t !== "+").map((line) => line.text),
			new: lines.filter((line) => line.t !== "-").map((line) => line.text),
		};
	});
	const highlight = (path: string, text: string) =>
		review.host.engines.highlight({ path, text });
	const oldHtml = engineResult(
		() => ({ path: sides().path, text: sides().old.join("\n") }),
		(input) => highlight(input.path, input.text),
	);
	const newHtml = engineResult(
		() => ({ path: sides().path, text: sides().new.join("\n") }),
		(input) => highlight(input.path, input.text),
	);
	// Each line's index in its side's text; context lines count on both
	// sides and are drawn from the new one.
	const positions = createMemo(() => {
		let o = 0;
		let n = 0;
		return hunk().lines.map((line) => {
			if (line.t === "-") return o++;
			if (line.t === " ") o++;
			return n++;
		});
	});
	return (i: number) => {
		const at = positions()[i];
		if (at === undefined) return undefined;
		return (hunk().lines[i]?.t === "-" ? oldHtml() : newHtml())?.[at];
	};
}

// A whole hunk, or the slice of it a ref selects: a foldable head (path,
// range, function context, reviewed mark) over its lines.
export function HunkView(props: {
	// Unique on the page; keys the fold and the rows' stops.
	id: string;
	hunk: string;
	lines?: Ref["lines"];
	folded?: boolean;
	// Under its file's head, which already names the path, so the head
	// names the hunk by its `@@` range instead.
	underFile?: boolean;
}) {
	const review = useReview();
	return (
		<Show
			when={review.hunk(props.hunk)}
			fallback={<Problem id={props.id}>Unknown hunk {props.hunk}</Problem>}
		>
			{(hunk) => (
				<HunkSlice
					id={props.id}
					hunk={hunk()}
					lines={props.lines}
					folded={props.folded}
					underFile={props.underFile}
				/>
			)}
		</Show>
	);
}

function HunkSlice(props: {
	id: string;
	hunk: Hunk;
	lines?: Ref["lines"];
	folded?: boolean;
	underFile?: boolean;
}) {
	const review = useReview();
	const slice = createMemo(() => sliceOf(props.hunk, props.lines));
	const html = createHunkHighlight(() => props.hunk);
	const reviewed = () => review.isReviewed(props.hunk);
	return (
		<Show
			when={slice()}
			fallback={
				<Problem id={props.id}>
					Lines {props.lines?.join("-")} are not in {props.hunk.path} (
					{props.hunk.header})
				</Problem>
			}
		>
			{(slice) => {
				const lines = () =>
					props.hunk.lines.slice(slice().from, slice().to + 1);
				const range = () => {
					const named = slice().range;
					if (!named || lines().length === props.hunk.lines.length) return "";
					return `:${named.join("-")}`;
				};
				return (
					<div
						class={["gv-hunk", { "is-reviewed": reviewed() }]}
						data-hunk={props.hunk.id}
					>
						<Foldable
							id={props.id}
							folded={props.folded}
							head={
								<div
									class="gv-hunk-head"
									data-vim-stop="hunk-head"
									data-vim-key={`${props.id}:head`}
									data-vim-group={
										reviewed() ? "block hunk" : "block hunk unreviewed"
									}
								>
									<span class="gv-path">
										{props.underFile ? (
											props.hunk.header
										) : (
											<>
												{props.hunk.path}
												{range()}
											</>
										)}
									</span>
									<span class="gv-context">{props.hunk.context}</span>
									<span class="gv-mark">{reviewed() ? "✓ reviewed" : ""}</span>
								</div>
							}
						>
							<Rows items={lines()}>
								{(line, i) => (
									<LineRow
										id={`${props.id}:${slice().from + i()}`}
										t={line.t}
										o={line.o}
										n={line.n}
										text={line.text}
										html={html(slice().from + i())}
										noNewline={line.noNewline}
										path={props.hunk.path}
										hunk={props.hunk.id}
									/>
								)}
							</Rows>
						</Foldable>
					</div>
				);
			}}
		</Show>
	);
}

// Several hunks or slices, one after the other.
export function RefsView(props: { id: string; refs: readonly Ref[] }) {
	return (
		<For each={props.refs}>
			{(ref, i) => (
				<HunkView id={`${props.id}/${i()}`} hunk={ref.hunk} lines={ref.lines} />
			)}
		</For>
	);
}

// Code the PR doesn't change, from `Snapshot.sources`; folded unless told
// otherwise. Its lines can be yanked but not commented on.
export function ExcerptView(props: {
	id: string;
	path: string;
	lines: readonly number[];
	side?: "head" | "base";
	folded?: boolean;
}) {
	const review = useReview();
	const side = () => props.side ?? "head";
	const text = () => review.source(side(), props.path, props.lines);
	const html = engineResult(
		() => ({ path: props.path, text: (text() ?? []).join("\n") }),
		(input) => review.host.engines.highlight(input),
	);
	const start = () => props.lines[0] ?? 1;
	return (
		<Show
			when={text()}
			fallback={
				<Problem id={props.id}>
					{props.path}:{props.lines.join("-")} is not available
				</Problem>
			}
		>
			{(text) => (
				<Foldable
					id={props.id}
					folded={props.folded ?? true}
					class="gv-excerpt"
					head={
						<div
							class="gv-excerpt-head"
							data-vim-stop="excerpt-head"
							data-vim-key={`${props.id}:head`}
							data-vim-group="block"
						>
							<span class="gv-path">
								{props.path}:{start()}-{start() + text().length - 1}
							</span>
							<span class="gv-context">
								{side() === "base" ? "unchanged, before this PR" : "unchanged"}
							</span>
						</div>
					}
				>
					<For each={text()}>
						{(line, i) => (
							<LineRow
								id={`${props.id}:${i()}`}
								t=" "
								o={side() === "base" ? start() + i() : undefined}
								n={side() === "base" ? undefined : start() + i()}
								text={line}
								html={html()?.[i()]}
								path={props.path}
							/>
						)}
					</For>
				</Foldable>
			)}
		</Show>
	);
}

// A `Code` item: a hunk ref when it names a hunk, an excerpt otherwise.
export function CodeView(props: { id: string; code: Code; folded?: boolean }) {
	return (
		<Show
			when={props.code.hunk}
			fallback={
				<ExcerptView
					id={props.id}
					path={props.code.path ?? ""}
					lines={props.code.lines ?? []}
					side={props.code.side}
					folded={props.folded}
				/>
			}
		>
			{(hunk) => (
				<HunkView
					id={props.id}
					hunk={hunk()}
					lines={props.code.lines}
					folded={props.folded}
				/>
			)}
		</Show>
	);
}
