import { Review } from "@graphvim/review";
import type { Meta } from "storybook-solidjs-vite";
import { createFixtureHost } from "../fixtures/host.ts";
import { withBlocks } from "../fixtures/snapshot.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Description" } satisfies Meta;
export default meta;

const blocks = [{ id: "description", type: "description" as const }];

export const Default = blockStory(blocks);

// A PR with no description.
export const Empty = {
	render: () => {
		const snapshot = withBlocks(blocks);
		return (
			<Review
				host={createFixtureHost({
					snapshot: { ...snapshot, pr: { ...snapshot.pr, bodyHTML: "" } },
				})}
			/>
		);
	},
};
