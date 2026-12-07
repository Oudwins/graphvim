import { Review } from "@graphvim/review";
import type { Meta } from "storybook-solidjs-vite";
import { createFixtureHost } from "../fixtures/host.ts";
import {
	modeChangeSnapshot,
	typeChangeSnapshot,
} from "../fixtures/snapshot.ts";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Diff" } satisfies Meta;
export default meta;

export const Default = blockStory([
	{
		id: "diff",
		type: "diff",
		hunks: ["h3", "h4", "h5", "h6", "h2", "h1"],
		folded: ["h1"],
		files: [],
	},
]);

// A few hunks, as an agent might place them in a tab of their own.
export const Subset = blockStory([
	{ id: "diff", type: "diff", hunks: ["h2", "h4"], folded: [], files: [] },
]);

// A test file starts folded to its head.
export const TestFile = blockStory([
	{ id: "diff", type: "diff", hunks: ["h2", "h7"], folded: [], files: [] },
]);

// Files with no text changes (a binary file, a pure rename, an empty new
// file) are listed after the hunks.
export const FilesWithoutHunks = blockStory([
	{
		id: "diff",
		type: "diff",
		hunks: ["h2"],
		folded: [],
		files: ["assets/logo.png", "src/server/paths.ts", "uploads/.keep"],
	},
]);

// A path that changed type (a symlink replaced by a file) is one file with
// the hunks of both sides; the head shows the mode change, and the link's
// target, which has no newline at its end, says so.
export const TypeChanged = {
	render: () => (
		<Review host={createFixtureHost({ snapshot: typeChangeSnapshot })} />
	),
};

// A file whose mode changed and nothing else.
export const ModeChanged = {
	render: () => (
		<Review host={createFixtureHost({ snapshot: modeChangeSnapshot })} />
	),
};
