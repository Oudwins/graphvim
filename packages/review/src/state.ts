import type { Block, Hunk, Snapshot, Tab } from "@graphvim/protocol";

export function progress(
	hunks: readonly Hunk[],
	reviewed: ReadonlySet<string>,
) {
	return {
		done: hunks.filter((hunk) => reviewed.has(hunk.id)).length,
		total: hunks.length,
	};
}

// Test files by common conventions: foo.test.ts, foo_test.go, test_foo.py,
// and anything under __tests__/, test/, tests/ or spec/. Their files start
// folded in a diff.
export const isTest = (path: string) =>
	/(^|\/)(__tests__|tests?|spec)\/|[._-](test|spec)s?\.[^/]+$|(^|\/)test_[^/]+$/.test(
		path,
	);

// The blocks a tab shows. A stale tab was written for an earlier diff, so its
// blocks with an issue (at any depth) are hidden, and so is a section left
// with nothing in it. A tab that is not stale shows every block, issues and
// all.
export function visibleBlocks(tab: Tab, issues: Snapshot["issues"]) {
	if (!tab.stale) return tab.blocks;
	const broken = new Set(
		issues.filter((issue) => issue.tab === tab.id).map((issue) => issue.block),
	);
	const keep = (blocks: readonly Block[]): Block[] =>
		blocks.flatMap<Block>((block) => {
			if (broken.has(block.id)) return [];
			if (block.type !== "section") return [block];
			const children = keep(block.blocks);
			return children.length ? [{ ...block, blocks: children }] : [];
		});
	return keep(tab.blocks);
}

// Whether one of `tabs` has the node in the interfaces block the page keys
// `block` (the tab's id and the block ids down to it, joined by "/", as
// `Blocks` keys them).
export const hasNode = (
	tabs: readonly Tab[],
	target: { block: string; node: string },
) => {
	const has = (blocks: readonly Block[], prefix: string): boolean =>
		blocks.some((block) => {
			const id = `${prefix}/${block.id}`;
			if (block.type === "section") return has(block.blocks, id);
			return (
				id === target.block &&
				block.type === "interfaces" &&
				block.nodes.some((node) => node.id === target.node)
			);
		});
	return tabs.some((tab) => has(tab.blocks, tab.id));
};

// The tabs the page shows, each with its visible blocks. A stale tab with
// nothing left to show is hidden.
export const visibleTabs = (snapshot: Pick<Snapshot, "tabs" | "issues">) =>
	snapshot.tabs.flatMap((tab) => {
		if (!tab.stale) return [tab];
		const blocks = visibleBlocks(tab, snapshot.issues);
		return blocks.length ? [{ ...tab, blocks }] : [];
	});
