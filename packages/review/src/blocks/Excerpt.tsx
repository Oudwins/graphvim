import { For, Show } from "@solidjs/web";
import { CodeView } from "../code/Hunk.tsx";
import { Markdown } from "../code/Markdown.tsx";
import type { BlockProps } from "./types.ts";

// A caption over code, shown open: the code is the point of the block.
export function ExcerptBlockView(props: BlockProps<"excerpt">) {
	return (
		<div class="gv-excerpt-block">
			<Show when={props.block.caption}>
				{(caption) => <Markdown text={caption()} id={`${props.id}/caption`} />}
			</Show>
			<For each={props.block.code}>
				{(code, i) => (
					<CodeView id={`${props.id}/${i()}`} code={code} folded={false} />
				)}
			</For>
		</div>
	);
}
