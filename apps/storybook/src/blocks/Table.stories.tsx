import type { Meta } from "storybook-solidjs-vite";
import { table, wideTable } from "../fixtures/blocks.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Table" } satisfies Meta;
export default meta;

export const Default = blockStory([table]);

// More columns than fit: the table scrolls sideways.
export const Wide = blockStory([wideTable]);
