import { Inbox } from "@graphvim/inbox";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { createInboxFixture, type InboxFixture } from "./fixtures/inbox.ts";
import { inboxKeys } from "./fixtures/keys.ts";

const story = (options: InboxFixture = {}): StoryObj => ({
	render: () => <Inbox host={createInboxFixture(options)} />,
});

const meta = { title: "Inbox" } satisfies Meta;
export default meta;

// Every state a row can show: each merge, CI, doc and reviewer state, a
// team review request, more reviewers than their column holds, drafts, new
// activity, PRs woken by time and by activity, and snoozes until a time and
// until activity.
export const Default = story();

// A group with nothing in it.
export const EmptySection = story({ empty: "approved" });

// The last read of GitHub failed: the list on screen is the last good one.
export const Failure = story({
	failure: "gh: could not reach api.github.com",
});

// Nothing to show: the daemon answered 502.
export const Unreachable = story({
	unreachable: "gh: could not reach api.github.com",
});

// GitHub had more open PRs than were read.
export const Truncated = story({ truncated: true });

// The first read has not answered yet.
export const Loading = story({ loading: true });

// Every read of the inbox takes 3 s, as a fresh read of GitHub does: a
// snooze still moves its PR at once.
export const SlowRead = story({ readMs: 3000 });

// Every write takes 2 s: a snooze moves its PR at once, before the daemon
// answers.
export const SlowWrite = story({ writeMs: 2000 });

// The daemon refuses every write after 1 s: the PR moves at once, then
// comes back, and the page says why.
export const Refused = story({
	writeMs: 1000,
	refuse: "acme/api#412 is not in the inbox",
});

// The daemon's last read of GitHub is old: the list shows at once while
// GitHub is read again, and the new list comes in 2 s later.
export const Revalidating = story({ revalidateMs: 2000 });

// A config file that moves down with J, toggles the help with H alone and
// unbinds undo.
export const Keys = story({
	keys: inboxKeys({
		inbox: {
			"move.next": ["J"],
			"inbox.help": ["H"],
			"inbox.undo": [],
		},
	}),
});

// A config file with a misspelt command: every key stays the default, and
// the page says why.
export const KeysWrong = story({
	keys: inboxKeys({ inbox: { "move.next": ["J"], "inbox.hlep": ["H"] } }),
});
