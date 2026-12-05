import type { Meta } from "storybook-solidjs-vite";
import { excerpt } from "../fixtures/blocks.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Excerpt" } satisfies Meta;
export default meta;

// Code from before the PR, unchanged code at head, and a hunk slice.
export const Default = blockStory([excerpt]);

// No caption; a source the snapshot does not have.
export const Missing = blockStory([
	{
		id: "missing",
		type: "excerpt",
		code: [{ path: "src/server/nowhere.ts", lines: [1, 9], side: "head" }],
	},
]);
