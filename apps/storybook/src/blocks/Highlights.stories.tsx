import type { Meta } from "storybook-solidjs-vite";
import { highlights } from "../fixtures/blocks.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Highlights" } satisfies Meta;
export default meta;

// Every concern; flags, an unchanged excerpt, a folded test file, and an
// empty concern ("Data and DB").
export const Default = blockStory([highlights]);

// Hunk refs whose lines are not in the hunk any more.
export const StaleRef = blockStory([
	{
		...highlights,
		summary: undefined,
		items: [
			{
				concern: "endpoints",
				title: "POST /api/files",
				note: "The ref points past the end of the hunk.",
				code: [{ hunk: "h4", lines: [200, 210] }, { hunk: "h99" }],
			},
		],
	},
]);
