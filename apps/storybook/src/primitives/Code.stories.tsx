import {
	CodeView,
	ExcerptView,
	HunkView,
	Markdown,
	RefsView,
} from "@graphvim/review";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { Frame } from "../story.tsx";

const meta = { title: "primitives/Code" } satisfies Meta;
export default meta;

// The lines a ref selects: 11-12 by new numbers, with the deletions they
// replace.
export const HunkSlice: StoryObj = {
	render: () => (
		<Frame>
			<HunkView id="slice" hunk="h4" lines={[20, 25]} />
		</Frame>
	),
};

// A pure deletion, picked by old line numbers.
export const DeletionSlice: StoryObj = {
	render: () => (
		<Frame>
			<HunkView id="slice" hunk="h1" lines={[4, 6]} />
		</Frame>
	),
};

export const Refs: StoryObj = {
	render: () => (
		<Frame>
			<RefsView
				id="refs"
				refs={[{ hunk: "h3" }, { hunk: "h2", lines: [8, 9] }, { hunk: "nope" }]}
			/>
		</Frame>
	),
};

export const Excerpt: StoryObj = {
	render: () => (
		<Frame>
			<ExcerptView
				id="head"
				path="src/server/config.ts"
				lines={[1, 6]}
				folded={false}
			/>
			<CodeView
				id="base"
				code={{ path: "src/server/quota.ts", lines: [1, 3], side: "base" }}
				folded={false}
			/>
		</Frame>
	),
};

export const MarkdownText: StoryObj = {
	render: () => (
		<Frame>
			<Markdown
				id="md"
				text={"Some **bold** text and `code`.\n\n- one\n- two"}
			/>
		</Frame>
	),
};
