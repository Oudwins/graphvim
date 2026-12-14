import type { Inbox, InboxPR, PrKey, SnoozeInput } from "@graphvim/protocol";
import { prKey } from "./host.ts";

// What a write does to the inbox, shown at once over the daemon's until it
// answers: the PR moves between sections as the daemon would move it. A
// move gives the same inbox when applied again, and a snooze, wake or close
// of a PR the inbox no longer has changes nothing.
export type Move = (inbox: Inbox) => Inbox;

const has = (inbox: Inbox, pr: InboxPR) =>
	[...inbox.groups.flatMap((g) => g.prs), ...inbox.snoozed].some(
		(p) => prKey(p) === prKey(pr),
	);

const without = (inbox: Inbox, pr: InboxPR) => {
	const other = (p: InboxPR) => prKey(p) !== prKey(pr);
	return {
		...inbox,
		groups: inbox.groups.map((g) => ({ ...g, prs: g.prs.filter(other) })),
		snoozed: inbox.snoozed.filter(other),
	};
};

// The daemon's orders: in a group woken PRs first, then the most recently
// updated; snoozed by when the snooze ends, those until activity last.
const ends = (p: InboxPR) =>
	p.snooze?.until ? Date.parse(p.snooze.until) : Number.POSITIVE_INFINITY;
const newest = (a: InboxPR, b: InboxPR) =>
	Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

// Puts pr in Snoozed when it has a snooze, else in its group.
const put = (inbox: Inbox, pr: InboxPR) =>
	pr.snooze
		? {
				...inbox,
				snoozed: [...inbox.snoozed, pr].sort(
					(a, b) => ends(a) - ends(b) || newest(a, b),
				),
			}
		: {
				...inbox,
				groups: inbox.groups.map((g) =>
					g.id === pr.group
						? {
								...g,
								prs: [...g.prs, pr].sort(
									(a, b) =>
										Number(Boolean(b.woke)) - Number(Boolean(a.woke)) ||
										newest(a, b),
								),
							}
						: g,
				),
			};

// Moves pr, as next, when the inbox has it.
const move = (pr: InboxPR, next: InboxPR) => (inbox: Inbox) =>
	has(inbox, pr) ? put(without(inbox, pr), next) : inbox;

// at is when the snooze was asked, as the daemon stores it.
export const snoozeMove = (pr: InboxPR, input: SnoozeInput, at: string) =>
	move(pr, { ...pr, snooze: { ...input, at }, woke: null });

export const wakeMove = (pr: InboxPR) => move(pr, { ...pr, snooze: null });

export const closeMove = (pr: InboxPR) => (inbox: Inbox) => without(inbox, pr);

// pr comes back as it was when closed.
export const reopenMove = (pr: InboxPR) => (inbox: Inbox) =>
	put(without(inbox, pr), pr);

// The PR keyed key in a group while the viewer is not among its reviewers
// as approved.
const unapproved = (inbox: Inbox, key: PrKey) =>
	inbox.groups
		.flatMap((g) => g.prs)
		.find(
			(pr) =>
				pr.key.owner === key.owner &&
				pr.key.repo === key.repo &&
				pr.key.number === key.number &&
				!pr.reviewers.some(
					(r) =>
						r.kind === "user" &&
						r.login === inbox.viewer.login &&
						r.state === "approved",
				),
		);

// Whether the inbox has the viewer's approval of the PR keyed key: it is in
// no group without it.
export const hasApproval = (inbox: Inbox, key: PrKey) =>
	!unapproved(inbox, key);

// An approval from the PR's page, until the daemon's inbox has it: the PR
// leaves its group. Where it goes next is the daemon's rules, which the page
// does not have.
export const approveMove = (key: PrKey) => (inbox: Inbox) => {
	const pr = unapproved(inbox, key);
	return pr ? without(inbox, pr) : inbox;
};
