import { Markdown } from "../code/Markdown.tsx";
import type { BlockProps } from "./types.ts";

export function ProseView(props: BlockProps<"prose">) {
	return (
		<Markdown class="gv-prose" text={props.block.markdown} id={props.id} />
	);
}
