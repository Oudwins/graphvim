import { NodeGraph } from "./diagram.tsx";
import type { BlockProps } from "./types.ts";

export function GraphView(props: BlockProps<"graph">) {
	return <NodeGraph block={props.block} id={props.id} />;
}
