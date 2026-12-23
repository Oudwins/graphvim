import type { Meta } from "storybook-solidjs-vite";
import { suggestions } from "../fixtures/blocks.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Suggestions" } satisfies Meta;
export default meta;

// A tab of its own: each suggestion under its code, the one on the PR first.
// Ctrl-y approves, dd denies, r replies, e edits, ]d and [d go to the next and
// previous undecided one.
export const Default = blockStory([suggestions]);

// In a tab with the diff: the block keeps only its counts and the comment on
// the PR, and the diff shows each suggestion under its lines.
export const Inline = blockStory([
	{ ...suggestions, inline: true },
	{
		id: "diff",
		type: "diff",
		hunks: ["h3", "h4", "h5", "h6", "h2"],
		folded: [],
		files: [],
	},
]);
