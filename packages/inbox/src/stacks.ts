import type { InboxPR, InboxStack } from "@graphvim/protocol";

// The PRs of one GitHub stack that are in one section, under a heading of
// their own. Stack is the first one's place: its size and merged count are
// the stack's. The PRs go from the top of the stack down to its base.
export type StackGroup = {
	key: string;
	owner: string;
	repo: string;
	stack: InboxStack;
	prs: InboxPR[];
};

export type Line = { pr: InboxPR } | { group: StackGroup };

const position = (pr: InboxPR) => pr.stack?.position ?? 0;

// A section's lines: its PRs in the daemon's order, except that the PRs of
// one GitHub stack go together, under a heading where the first of them was.
export const lines = (section: string, prs: readonly InboxPR[]) => {
	const out: Line[] = [];
	const groups = new Map<string, StackGroup>();
	for (const pr of prs) {
		const stack = pr.stack;
		if (!stack) {
			out.push({ pr });
			continue;
		}
		const key = `stk:${section}:${pr.key.owner}/${pr.key.repo}#${stack.number}`;
		const group = groups.get(key);
		if (group) {
			group.prs.push(pr);
			continue;
		}
		const fresh = { key, owner: pr.owner, repo: pr.repo, stack, prs: [pr] };
		groups.set(key, fresh);
		out.push({ group: fresh });
	}
	for (const group of groups.values())
		group.prs.sort((a, b) => position(b) - position(a));
	return out;
};
