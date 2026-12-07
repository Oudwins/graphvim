import { For } from "@solidjs/web";
import { createMemo } from "solid-js";
import { Foldable } from "../code/Foldable.tsx";
import { HunkView } from "../code/Hunk.tsx";
import { Markdown } from "../code/Markdown.tsx";
import { useReview } from "../context.ts";
import { byPath } from "./logic.ts";
import type { BlockProps } from "./types.ts";

// Each section's pseudocode, with the hunks it describes folded underneath,
// one fold per file.
export function PseudocodeView(props: BlockProps<"pseudocode">) {
	return (
		<div class="gv-pseudocode">
			<For each={props.block.sections}>
				{(section, i) => {
					const key = `${props.id}/${i()}`;
					return (
						<section class="gv-section">
							<div
								class="gv-section-head"
								data-vim-stop="section-head"
								data-vim-group="section block"
								data-vim-key={key}
							>
								<h2>
									{i() + 1}. {section.title}
								</h2>
							</div>
							<Markdown class="gv-why" text={section.why} id={`${key}/why`} />
							<div class="gv-steps">
								<For each={section.pseudocode}>
									{(step, j) => (
										<div
											class="gv-step"
											data-vim-stop="text"
											data-vim-key={`${key}/step:${j()}`}
										>
											{step}
										</div>
									)}
								</For>
							</div>
							<Files id={key} hunks={section.hunks} />
						</section>
					);
				}}
			</For>
		</div>
	);
}

function Files(props: { id: string; hunks: readonly string[] }) {
	const review = useReview();
	const files = createMemo(() =>
		byPath(props.hunks, (id) => review.hunk(id)?.path),
	);
	return (
		<For each={files()}>
			{(file) => {
				const count = (t: "+" | "-") =>
					file.ids
						.flatMap((id) => review.hunk(id)?.lines ?? [])
						.filter((line) => line.t === t).length;
				const key = `${props.id}/${file.path}`;
				return (
					<Foldable
						id={key}
						folded
						class="gv-file"
						head={
							<div
								class="gv-file-head"
								data-vim-stop="file-head"
								data-vim-group="block"
								data-vim-key={`${key}:head`}
							>
								<span class="gv-path">{file.path}</span>
								<span class="gv-context">
									+{count("+")} −{count("-")}
								</span>
							</div>
						}
					>
						<For each={file.ids}>
							{(id) => <HunkView id={`${key}/${id}`} hunk={id} />}
						</For>
					</Foldable>
				);
			}}
		</For>
	);
}
