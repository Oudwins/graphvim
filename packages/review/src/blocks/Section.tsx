import { Foldable } from "../code/Foldable.tsx";
import { Blocks } from "./list.tsx";
import type { BlockProps } from "./types.ts";

// A titled container of blocks, folded and unfolded from its head.
export function SectionView(props: BlockProps<"section">) {
	return (
		<section class="gv-section">
			<Foldable
				id={props.id}
				head={
					<div
						class="gv-section-head"
						data-vim-stop="section-head"
						data-vim-group="section block"
						data-vim-key={props.id}
					>
						<h2>{props.block.title}</h2>
					</div>
				}
			>
				<Blocks blocks={props.block.blocks} id={props.id} />
			</Foldable>
		</section>
	);
}
