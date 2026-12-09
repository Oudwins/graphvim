import type {
	Block,
	Hunk,
	Snapshot,
	Tab,
	TabHistory,
} from "@graphvim/protocol";

export function progress(
	hunks: readonly Hunk[],
	isReviewed: (hunk: Hunk) => boolean,
) {
	return {
		done: hunks.filter(isReviewed).length,
		total: hunks.length,
	};
}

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

// The ids of a tab's top-level blocks that its shown version changed from
// the version before it: added, or not the same JSON. Derived from the
// history, never stored.
export function changedBlocks(history: TabHistory | undefined) {
	const shown = history?.versions[history.shown]?.tab;
	if (!history || !shown || history.shown < 1) return new Set<string>();
	const before = new Map(
		(history.versions[history.shown - 1]?.tab?.blocks ?? []).map((block) => [
			block.id,
			JSON.stringify(block),
		]),
	);
	return new Set(
		shown.blocks
			.filter((block) => before.get(block.id) !== JSON.stringify(block))
			.map((block) => block.id),
	);
}
