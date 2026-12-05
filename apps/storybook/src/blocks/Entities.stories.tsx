import type { Meta } from "storybook-solidjs-vite";
import { entities } from "../fixtures/blocks.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Entities" } satisfies Meta;
export default meta;

// Added, removed, modified and unchanged fields; an entity with no fields.
export const Default = blockStory([entities]);
