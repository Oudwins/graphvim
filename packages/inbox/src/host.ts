import type {
	Inbox,
	InboxPR,
	Person,
	PrKey,
	SnoozeInput,
} from "@graphvim/protocol";
import type { Keymap } from "@graphvim/vim";
import { matches } from "./filter.ts";
import { type SectionId, SNOOZED } from "./text.ts";

// What the page keeps while the user is away on a PR's page: the cursor's
// row, its place among the rows and the row above it, the folds, the filter
// and the scroll position.
export type View = {
	cursor?: { key: string; index: number; above?: string | null };
	folds: Partial<Record<SectionId, boolean>>;
	filter: string;
	scroll?: number;
};

// Everything the inbox needs from outside: the daemon's inbox and its
// writes, where a PR opens, and where the view is kept. The app builds it
// from the HTTP API and its router; stories from fixtures.
export type InboxHost = {
	// Follows the daemon's inbox: `inbox` gets it as soon as the daemon
	// sends it, then again at every change (a read of GitHub, a write, a PR
	// looked at), never older than the one before; `failure` gets why there
	// is nothing to show. Returns the function that stops following.
	follow(on: {
		inbox(inbox: Inbox): void;
		failure(message: string): void;
	}): () => void;
	// Reads GitHub again whatever the age of the last read. Resolves once
	// the read ended, its inbox given to `follow` first; rejects with the
	// daemon's message when there is nothing to show.
	refresh(): Promise<void>;
	// The writes resolve once the daemon made them, the inbox they leave
	// given to `follow` first; they reject with the daemon's message.
	snooze(pr: InboxPR, input: SnoozeInput): Promise<void>;
	wake(pr: InboxPR): Promise<void>;
	// Close and reopen the PR on GitHub, a write there; a closed PR leaves
	// the inbox. Reopen takes only a PR this daemon closed.
	close(pr: InboxPR): Promise<void>;
	reopen(pr: InboxPR): Promise<void>;
	open(pr: InboxPR): void;
	// Has the daemon prepare the PR's page, so opening it finds it ready;
	// it changes nothing the inbox shows. signal cancels it.
	warm(pr: InboxPR, signal: AbortSignal): void;
	// The last inbox the daemon gave, shown at once until `follow` gives one.
	last(): Inbox | undefined;
	// The PRs approved on their page whose approval the daemon's inbox may
	// not have yet, each shown out of its group meanwhile. Reactive.
	approving?(): readonly PrKey[];
	view: { get(): View | undefined; set(view: View): void };
	// The keys from the config file (the inbox group), and why they were not
	// used. Absent: every key is the default.
	keys?: Keymap;
};

export const DEFAULT_VIEW: View = { folds: { snoozed: true }, filter: "" };

// The sections as the buffer shows them: the daemon's groups in its order,
// then Snoozed, each with its name and rule and holding the PRs that pass
// the filter, in the daemon's order.
export const sections = (inbox: Inbox, filter: string, viewer: Person) =>
	[
		...inbox.groups.map((group) => ({
			id: group.id as SectionId,
			name: group.name,
			rule: group.description ?? "",
			prs: group.prs,
		})),
		{ id: "snoozed" as SectionId, ...SNOOZED, prs: inbox.snoozed },
	].map((section) => ({
		...section,
		prs: filter
			? section.prs.filter((pr) => matches(pr, filter, viewer))
			: section.prs,
	}));

export type Section = ReturnType<typeof sections>[number];

export const prKey = (pr: Pick<InboxPR, "key">) =>
	`pr:${pr.key.owner}/${pr.key.repo}#${pr.key.number}`;
