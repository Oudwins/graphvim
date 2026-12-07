import { For, Show } from "@solidjs/web";
import { createMemo } from "solid-js";
import { Foldable } from "../code/Foldable.tsx";
import { HunkView } from "../code/Hunk.tsx";
import { useReview } from "../context.ts";
import { OrphanThreads } from "../threads/Thread.tsx";
import type { BlockProps } from "./types.ts";

const statusLabels = {
	added: "added",
	deleted: "deleted",
	renamed: "renamed",
	copied: "copied",
	typechanged: "type changed",
	modified: "",
};

// Hunks in the order the block lists them, under a head per run of hunks from
// one file, then a row per file that changed without hunks (binary, renamed
// only, mode changes, empty files). Files the config's rules fold (test files
// by default) start folded, as do reviewed
// hunks and the block's `folded` hunks. Threads whose line is not in the diff
// are listed at the end.
export function DiffView(props: BlockProps<"diff">) {
	const review = useReview();
	// Consecutive hunks of one file share its head.
	const files = createMemo(() =>
		props.block.hunks.reduce<{ path: string; hunks: string[] }[]>(
			(runs, id) => {
				const path = review.hunk(id)?.path ?? "";
				const last = runs.at(-1);
				if (last?.path === path) last.hunks.push(id);
				else runs.push({ path, hunks: [id] });
				return runs;
			},
			[],
		),
	);
	const done = () =>
		props.block.hunks.filter((id) => {
			const hunk = review.hunk(id);
			return hunk && review.isReviewed(hunk);
		}).length;
	const startsFolded = (id: string) => {
		const hunk = review.hunk(id);
		return (
			props.block.folded.includes(id) ||
			(hunk !== undefined && review.isReviewed(hunk))
		);
	};
	return (
		<section class="gv-diff">
			<div
				class="gv-diff-head"
				data-vim-stop="block-head"
				data-vim-key={`${props.id}:head`}
			>
				{props.block.hunks.length
					? `${done()}/${props.block.hunks.length} hunks reviewed`
					: "No hunks to review"}
			</div>
			{/* Keyed as its fold is, so a new run of a file keeps its elements. */}
			<For each={files()} keyed={(run) => `${run.path}:${run.hunks[0]}`}>
				{(run) => {
					const count = (t: "+" | "-") =>
						run()
							.hunks.flatMap((id) => review.hunk(id)?.lines ?? [])
							.filter((line) => line.t === t).length;
					return (
						<Foldable
							id={`${props.id}/${run().path}:${run().hunks[0]}`}
							folded={review.fileRule(run().path).fold}
							class="gv-file"
							head={
								<div
									class="gv-file-head"
									data-vim-stop="file-head"
									data-vim-group="section"
									data-vim-key={`${props.id}/${run().path}:${run().hunks[0]}`}
								>
									<FileName path={run().path} />
									<span class="gv-context">
										+{count("+")} −{count("-")}
									</span>
								</div>
							}
						>
							<For each={run().hunks}>
								{(id) => (
									<HunkView
										id={`${props.id}/${id}`}
										hunk={id}
										folded={startsFolded(id)}
										underFile
									/>
								)}
							</For>
						</Foldable>
					);
				}}
			</For>
			<For each={props.block.files}>
				{(path) => (
					<div class="gv-file">
						<div
							class="gv-file-head"
							data-vim-stop="file-head"
							data-vim-group="section"
							data-vim-key={`${props.id}/${path}`}
						>
							<FileName path={path} />
							<Show when={review.file(path)?.binary}>
								<span class="gv-badge binary">binary</span>
							</Show>
							<span class="gv-context">no text changes</span>
						</div>
					</div>
				)}
			</For>
			<OrphanThreads id={props.id} />
		</section>
	);
}

// A file's path, with the path it was renamed or copied from, its status,
// and its mode change when the diff states both modes and they differ.
function FileName(props: { path: string }) {
	const review = useReview();
	const file = () => review.file(props.path);
	const from = () => {
		const f = file();
		return f?.status === "renamed" || f?.status === "copied"
			? f.oldPath
			: undefined;
	};
	const mode = () => {
		const f = file();
		return f?.oldMode && f.newMode && f.oldMode !== f.newMode
			? `${f.oldMode} → ${f.newMode}`
			: undefined;
	};
	return (
		<>
			<span class="gv-path">
				<Show when={from()}>
					{(old) => <span class="gv-old-path">{old()} → </span>}
				</Show>
				{props.path}
			</span>
			<Show when={statusLabels[file()?.status ?? "modified"]}>
				{(label) => <span class={["gv-badge", file()?.status]}>{label()}</span>}
			</Show>
			<Show when={mode()}>
				{(mode) => <span class="gv-mode">{mode()}</span>}
			</Show>
		</>
	);
}
