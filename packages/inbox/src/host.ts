import type { Inbox, InboxPR, Person, SnoozeInput } from "@graphvim/protocol";
import type { Keymap } from "@graphvim/vim";
import { matches } from "./filter.ts";
import { type SectionId, SNOOZED } from "./text.ts";

// What the page keeps while the user is away on a PR's page: the cursor's
// row, the folds and the filter.
export type View = {
	cursor?: string;
	folds: Partial<Record<SectionId, boolean>>;
	filter: string;
};

// Everything the inbox needs from outside: the daemon's inbox and its
// writes, where a PR opens, and where the view is kept. The app builds it
// from the HTTP API and its router; stories from fixtures.
export type InboxHost = {
	// The inbox; fresh asks for a new read of GitHub. Rejects with the
	// daemon's message when there is nothing to show.
	read(fresh: boolean): Promise<Inbox>;
	// The writes answer with the inbox, the PR moved, without a new read of
	// GitHub.
	snooze(pr: InboxPR, input: SnoozeInput): Promise<Inbox>;
	wake(pr: InboxPR): Promise<Inbox>;
	// Close and reopen the PR on GitHub, a write there; they answer with the
	// inbox too, a closed PR gone from it. Reopen takes only a PR this
	// daemon closed.
	close(pr: InboxPR): Promise<Inbox>;
	reopen(pr: InboxPR): Promise<Inbox>;
	open(pr: InboxPR): void;
	// Has the daemon prepare the PR's page, so opening it finds it ready;
	// it changes nothing the inbox shows. signal cancels it.
	warm(pr: InboxPR, signal: AbortSignal): void;
	// The last inbox read, shown at once while the next read runs.
	last(): Inbox | undefined;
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

export const prKey = (pr: InboxPR) =>
	`pr:${pr.key.owner}/${pr.key.repo}#${pr.key.number}`;
