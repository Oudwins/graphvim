import type { Meta } from "storybook-solidjs-vite";
import { findings, risks } from "../fixtures/blocks.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Findings" } satisfies Meta;
export default meta;

// Code smells: all three severities, grouped by kind, one with no refs.
export const Default = blockStory([findings]);

// Risks: no summary, other kinds.
export const Risks = blockStory([risks]);

// No kinds: one list by severity.
export const Unlabelled = blockStory([
	{
		...findings,
		items: findings.items.map(({ kind, ...item }) => item),
	},
]);
