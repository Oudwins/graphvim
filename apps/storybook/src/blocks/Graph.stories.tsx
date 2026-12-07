import type { Meta } from "storybook-solidjs-vite";
import { graph } from "../fixtures/blocks.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Graph" } satisfies Meta;
export default meta;

// Groups, edge labels, every `changed` state, signatures and pseudocode.
export const Default = blockStory([graph]);

// No groups, no signatures, no summary.
export const Plain = blockStory([
	{
		...graph,
		summary: undefined,
		nodes: graph.nodes.map(({ group, signature, ...node }) => node),
	},
]);
