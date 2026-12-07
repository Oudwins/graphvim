import type { Block } from "@graphvim/protocol";
import { Review, ReviewProvider } from "@graphvim/review";
import type { JSX } from "@solidjs/web";
import { createFixtureHost, type FixtureOptions } from "./fixtures/host.ts";
import { withBlocks } from "./fixtures/snapshot.ts";

// The whole surface over a one-tab document holding `blocks`: what a block
// story renders. A story for a new block type is
//   export const Default = blockStory([{ id: "x", type: "table", ... }]);
export const blockStory = (blocks: Block[], options: FixtureOptions = {}) => ({
	render: () => (
		<Review
			host={createFixtureHost({ ...options, snapshot: withBlocks(blocks) })}
		/>
	),
});

// The shared state alone, around a primitive, laid out like the surface's
// main column. No engine, so no cursor.
export function Frame(props: {
	options?: FixtureOptions;
	children: JSX.Element;
}) {
	return (
		<ReviewProvider host={createFixtureHost(props.options)}>
			<div class="gv-review" style={{ "--gv-top": "0px" }}>
				<main class="gv-main">{props.children}</main>
			</div>
		</ReviewProvider>
	);
}
