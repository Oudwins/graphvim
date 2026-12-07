import type { Meta } from "storybook-solidjs-vite";
import { pseudocode } from "../fixtures/blocks.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Pseudocode" } satisfies Meta;
export default meta;

// Two sections; the first spans two files, folded under its steps.
export const Default = blockStory([pseudocode]);
