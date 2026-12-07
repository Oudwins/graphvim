import { For, Show } from "@solidjs/web";
import { createMemo } from "solid-js";
import { CodeView } from "../code/Hunk.tsx";
import { Markdown } from "../code/Markdown.tsx";
import { useReview } from "../context.ts";
import { byConcern } from "./logic.ts";
import { Summary } from "./parts.tsx";
import type { BlockProps } from "./types.ts";

// The code to read when not reading the whole PR, under one section per
// concern (all of them, so an empty one says so). Changed code shows as diff
// lines that take comments; files the config's rules fold (test files by
// default) start folded, as do excerpts.
export function HighlightsView(props: BlockProps<"highlights">) {
	const review = useReview();
	const concerns = createMemo(() => byConcern(props.block.items));
	return (
		<div class="gv-highlights">
			<Summary text={props.block.summary} id={props.id} />
			<For each={concerns()}>
				{(group) => (
					<section class="gv-section">
						<div
							class="gv-section-head"
							data-vim-stop="section-head"
							data-vim-group="section"
							data-vim-key={`${props.id}/${group.concern}`}
						>
							<h2>{group.label}</h2>
						</div>
						<Show when={group.items.length === 0}>
							<div
								class="gv-none"
								data-vim-stop="text"
								data-vim-key={`${props.id}/${group.concern}:none`}
							>
								Nothing found
							</div>
						</Show>
						<For each={group.items}>
							{({ item, index }) => {
								const key = `${props.id}/${index}`;
								return (
									<div class="gv-finding">
										<div
											class="gv-finding-head"
											data-vim-stop="block-head"
											data-vim-group="block"
											data-vim-key={key}
										>
											{item.title}
										</div>
										<Markdown text={item.note} id={`${key}/note`} />
										<Show when={item.flag}>
											{(flag) => (
												<div class="gv-flag">
													<Markdown text={flag()} id={`${key}/flag`} />
												</div>
											)}
										</Show>
										<For each={item.code}>
											{(code, i) => (
												<CodeView
													id={`${key}/${i()}`}
													code={code}
													folded={
														code.hunk === undefined
															? undefined
															: review.fileRule(
																	review.hunk(code.hunk)?.path ?? "",
																).fold
													}
												/>
											)}
										</For>
									</div>
								);
							}}
						</For>
					</section>
				)}
			</For>
		</div>
	);
}
