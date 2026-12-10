import type { Inbox, InboxGroup, InboxPR } from "@graphvim/protocol";

// Invented PRs for the tests. "rin" is the viewer.
export const viewer = { login: "rin", name: "Rin Halvorsen" };

export const pr = (
	repo: string,
	number: number,
	rest: Partial<InboxPR> = {},
): InboxPR => ({
	key: { owner: "acme", repo, number },
	owner: "acme",
	repo,
	number,
	title: `Change ${number}`,
	url: `https://github.com/acme/${repo}/pull/${number}`,
	baseRefName: "main",
	isDraft: false,
	additions: 1,
	deletions: 1,
	author: { login: "kai", name: "Kai Lindqvist" },
	reviewers: [],
	ci: "passed",
	merge: "ready",
	blocked: null,
	doc: "none",
	activity: null,
	updatedAt: "2026-12-03T12:00:00Z",
	new: false,
	group: "attention",
	snooze: null,
	woke: null,
	viewerCanClose: true,
	stack: null,
	...rest,
});

// The daemon's default sections.
export const GROUPS: Omit<InboxGroup, "prs">[] = [
	{
		id: "attention",
		name: "Needs your attention",
		description:
			"Your PRs that nobody has been asked to review yet, or where a reviewer has commented, approved or requested changes and has not been asked again.",
	},
	{
		id: "requested",
		name: "Review requested",
		description:
			"PRs by others where you are asked to review and have not reviewed since.",
	},
	{
		id: "author",
		name: "Waiting on author",
		description:
			"PRs by others where your latest review is a comment or requested changes, and you have not been asked again.",
	},
	{
		id: "approved",
		name: "Approved",
		description:
			"PRs by others that you have approved and that are still open.",
	},
];

export const inbox = (
	groups: Partial<Record<InboxGroup["id"], InboxPR[]>>,
	rest: Partial<Inbox> = {},
): Inbox => ({
	version: 1,
	viewer,
	groups: GROUPS.map((group) => ({
		...group,
		prs: (groups[group.id] ?? []).map((p) => ({ ...p, group: group.id })),
	})),
	snoozed: [],
	fetchedAt: "2026-12-03T14:00:00Z",
	truncated: false,
	revalidating: false,
	...rest,
});
