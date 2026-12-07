import { CommentEditor, ThreadView } from "@graphvim/review";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { threads } from "../fixtures/live.ts";
import { Frame } from "../story.tsx";

const meta = { title: "primitives/Threads" } satisfies Meta;
export default meta;

// Open, resolved (collapsed), multi-line and outdated threads.
export const Thread: StoryObj = {
	render: () => (
		<Frame>
			{threads.map((thread) => (
				<ThreadView thread={thread} anchor={`story/${thread.id}`} />
			))}
		</Frame>
	),
};

export const Editor: StoryObj = {
	render: () => (
		<Frame>
			<CommentEditor
				state={{
					at: "story",
					draft: "story",
					title: "Comment on src/server/upload.ts:31-36",
					placeholder:
						"Markdown; paste images. ⌘↵ adds to your pending review, Esc closes.",
					submit: () =>
						Promise.reject(new Error("Posting is off in this story")),
				}}
			/>
		</Frame>
	),
};
