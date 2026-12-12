import { Review } from "@graphvim/review";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { recipesSnapshot } from "./fixtures/blocks.ts";
import { createFixtureHost, type FixtureOptions } from "./fixtures/host.ts";
import { reviewKeys } from "./fixtures/keys.ts";
import {
	closed,
	conflicts,
	draft,
	live,
	merged,
	noCheckout,
} from "./fixtures/live.ts";
import {
	heavySnapshot,
	historySnapshot,
	staleSnapshot,
	tabbedSnapshot,
} from "./fixtures/snapshot.ts";

const story = (options: FixtureOptions = {}): StoryObj => ({
	render: () => <Review host={createFixtureHost(options)} />,
});

const meta = { title: "Review" } satisfies Meta;
export default meta;

// The document the server makes with no agent: the description, then one
// diff block of every hunk.
export const Default = story();

// An agent's document: several tabs of blocks, one with a stale block.
export const Tabs = story({ snapshot: tabbedSnapshot });

// The diff changed after the agent wrote its tabs: what no longer holds is
// hidden and a bar says so.
export const Stale = story({ snapshot: staleSnapshot });

// A tab an agent changed twice: the history bar, the changed block marked,
// u, Ctrl-r and gb.
export const History = story({ snapshot: historySnapshot });

// GitHub refuses every write: each shows at once, then rolls back with
// GitHub's message, which offers to retry or dismiss it.
export const Refused = story({
	fail: "Pull request review thread line must be part of the diff",
});

// The PR was merged: the strip turns purple and says when, and into what.
export const Merged = story({ status: merged });

// The PR was closed without merging.
export const Closed = story({ status: closed });

// A draft: the state is outlined with dots, and CI sits under the title.
export const Draft = story({ status: draft });

// Open with merge conflicts: the pill's marks say so, and its tooltip why.
export const Conflicts = story({ status: conflicts });

// No server: an exported file.
export const ReadOnly = story({ live: null, readOnly: true });

// New commits that changed the diff since the document was written.
export const Changed = story({
	live: { ...live, headOid: "0000000new", diffHash: "sha256:other" },
});

// Ten tabs built from blocks: every block type in one document, with an
// issue on the opening tab.
export const Recipes = story({ snapshot: recipesSnapshot });

// The daemon is cloning the PR's repository for its checkout.
export const Checkout = story({
	checkout: { state: "cloning", head: live.headOid },
});

// The daemon could not make the PR's checkout: the header says so, and why
// on hover.
export const CheckoutFailed = story({
	checkout: { state: "failed", head: live.headOid, error: noCheckout },
});

// A large PR: 2,400 changed lines in the Review tab, to time switching tabs.
export const Heavy = story({ snapshot: heavySnapshot });

// A config file that marks a hunk reviewed with X, opens the help with H,
// goes to the second tab with Alt-2 and leaves the first with no key.
export const Keys = story({
	snapshot: tabbedSnapshot,
	keys: reviewKeys({
		vim: { "move.first": ["Home"] },
		review: {
			"review.toggleReviewed": ["X"],
			"ui.help": ["H"],
			"tab.1": [],
			"tab.2": ["Alt-2"],
		},
	}),
});

// A config file that binds g alone, which would hide gg, gt and the rest:
// every key stays the default, and the page says why.
export const KeysWrong = story({
	keys: reviewKeys({ review: { "ui.help": ["g"] } }),
});
