import type { Meta } from "storybook-solidjs-vite";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Section" } satisfies Meta;
export default meta;

export const Default = blockStory([
	{
		id: "limiter",
		type: "section",
		title: "The limiter",
		blocks: [
			{
				id: "why",
				type: "prose",
				markdown: "A token bucket per user, refilled continuously.",
			},
			{ id: "code", type: "diff", hunks: ["h2"], folded: [], files: [] },
			{
				id: "nested",
				type: "section",
				title: "Not built yet",
				blocks: [{ id: "t", type: "table", columns: ["a"], rows: [["1"]] }],
			},
		],
	},
]);
