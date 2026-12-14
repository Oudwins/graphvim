import type { Meta } from "storybook-solidjs-vite";
import { everyBlock } from "../fixtures/blocks.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/All" } satisfies Meta;
export default meta;

// Every block type on one page, to review them side by side.
export const Default = blockStory(everyBlock);
