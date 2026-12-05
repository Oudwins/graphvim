import { For } from "@solidjs/web";
import { Markdown } from "../code/Markdown.tsx";
import type { BlockProps } from "./types.ts";

// A grid of markdown cells. The header and every row are cursor stops; wide
// tables scroll sideways.
export function TableView(props: BlockProps<"table">) {
	return (
		<div class="gv-table-wrap">
			<div
				class="gv-table"
				style={{ "--gv-columns": props.block.columns.length }}
			>
				<div
					class="gv-table-row gv-table-head"
					data-vim-stop="block-head"
					data-vim-group="block"
					data-vim-key={`${props.id}:head`}
				>
					<For each={props.block.columns}>
						{(column) => <div class="gv-table-cell">{column}</div>}
					</For>
				</div>
				<For each={props.block.rows}>
					{(row, r) => (
						<div
							class="gv-table-row"
							data-vim-stop="text"
							data-vim-key={`${props.id}:${r()}`}
						>
							<For each={row}>
								{(cell) => (
									<Markdown class="gv-table-cell" text={cell} rows={false} />
								)}
							</For>
						</div>
					)}
				</For>
			</div>
		</div>
	);
}
