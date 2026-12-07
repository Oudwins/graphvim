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
	...rest,
});

export const inbox = (
	groups: Partial<Record<InboxGroup["id"], InboxPR[]>>,
	rest: Partial<Inbox> = {},
): Inbox => ({
	viewer,
	groups: (["attention", "requested", "author", "approved"] as const).map(
		(id) => ({ id, prs: (groups[id] ?? []).map((p) => ({ ...p, group: id })) }),
	),
	snoozed: [],
	fetchedAt: "2026-12-03T14:00:00Z",
	truncated: false,
	revalidating: false,
	...rest,
});
