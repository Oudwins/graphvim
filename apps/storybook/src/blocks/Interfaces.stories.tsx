import type { Meta } from "storybook-solidjs-vite";
import { interfaces } from "../fixtures/blocks.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Interfaces" } satisfies Meta;
export default meta;

// Changed signatures shown as diffs, an inline alias (`UserId = string`),
// type links, and referenced types with nested, recursive and changed
// shapes. gd on a contract opens the inspector.
export const Default = blockStory([interfaces]);

const press = (key: string) =>
	window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

// The inspector open on the route: a click on its card, then gd.
export const Inspector = {
	...blockStory([interfaces]),
	play: async () => {
		// Clicks until the surface has taken the cursor to the node.
		const selector = '[data-node-id="post-files"]';
		for (let i = 0; i < 50; i++) {
			await new Promise((resolve) => setTimeout(resolve, 100));
			const node = document.querySelector(selector);
			if (node?.hasAttribute("data-cursor")) break;
			node?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		}
		press("g");
		press("d");
	},
};
