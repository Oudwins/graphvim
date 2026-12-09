import type { Meta } from "storybook-solidjs-vite";
import { html } from "../fixtures/blocks.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Html" } satisfies Meta;
export default meta;

export const Default = blockStory([html]);

// The block asks for its height instead of following its content.
export const FixedHeight = blockStory([{ ...html, height: 300 }]);
