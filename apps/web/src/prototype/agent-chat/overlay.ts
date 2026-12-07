// PROTOTYPE (agent chat in the review). The page's host with the agent's
// work laid over its document: tabs the agent wrote (drafts, B's Chat tab)
// after the document's own, and new bodies for the document's tabs it
// edited. The review renders them like any tab, with its own block views;
// nothing is written anywhere (a real version would write the document; see
// NOTES.md).
import type { Block, Tab } from "@graphvim/protocol";
import type { Host } from "@graphvim/review";
import { createMemo, createSignal } from "solid-js";

export function createOverlay(host: Host) {
	// Tabs added, by source ("chat", "drafts"), shown in that order.
	const [sources, setSources] = createSignal<
		Readonly<Record<string, readonly Tab[]>>
	>({});
	const added = () =>
		Object.keys(sources())
			.sort()
			.flatMap((k) => sources()[k] ?? []);
	const [edited, setEdited] = createSignal<
		Readonly<Record<string, readonly Block[]>>
	>({});
	// An edited tab keeps its object while its base and its blocks do, so
	// a change elsewhere (B's Chat tab streaming) does not make the review
	// render it again and drop the agent's marks.
	const kept = new Map<
		string,
		{ base: Tab; blocks: readonly Block[]; tab: Tab }
	>();
	const editedTab = (tab: Tab, blocks: readonly Block[]) => {
		const hit = kept.get(tab.id);
		if (hit && hit.base === tab && hit.blocks === blocks) return hit.tab;
		const next = { ...tab, blocks: [...blocks] };
		kept.set(tab.id, { base: tab, blocks, tab: next });
		return next;
	};
	const snapshot = createMemo(() => {
		const base = host.snapshot();
		const edits = edited();
		const more = added();
		if (!more.length && !Object.keys(edits).length) return base;
		return {
			...base,
			tabs: [
				...base.tabs.map((tab) => {
					const blocks = edits[tab.id];
					return blocks ? editedTab(tab, blocks) : tab;
				}),
				...more,
			],
		};
	});
	return {
		host: { ...host, snapshot },
		// The document as the daemon sent it, without the agent's work.
		base: host,
		added,
		setTabs: (source: string, tabs: readonly Tab[]) =>
			setSources((all) => ({ ...all, [source]: tabs })),
		edited,
		setEdited,
		clear: () => {
			setSources({});
			setEdited({});
		},
	};
}

export type Overlay = ReturnType<typeof createOverlay>;

// The blocks of `next` that are new or differ from `prev`, by id (a section
// counts as changed when any block in it does).
export function changedBlocks(
	prev: readonly Block[] | undefined,
	next: readonly Block[],
) {
	const before = new Map((prev ?? []).map((b) => [b.id, JSON.stringify(b)]));
	return next
		.filter((b) => before.get(b.id) !== JSON.stringify(b))
		.map((b) => b.id);
}

// Marks the rendered blocks of a tab (by id) for CSS: the review keys every
// row of a block `${tab}/${block}…`, so the block's element is found from
// any of them. Runs after the review has rendered the change.
export function markBlocks(
	tab: string,
	ids: readonly string[],
	attr: string,
	// Brings the first marked block into view (a new version).
	scroll = false,
) {
	const apply = () => {
		for (const el of document.querySelectorAll(`[${attr}]`))
			el.removeAttribute(attr);
		const rows = [...document.querySelectorAll("[data-vim-key]")];
		for (const id of ids) {
			const key = `${tab}/${id}`;
			const row = rows.find((el) => {
				const k = el.getAttribute("data-vim-key") ?? "";
				return k === key || k.startsWith(`${key}:`) || k.startsWith(`${key}/`);
			});
			// The outermost block element under the tab: a section, or the block.
			let block = row?.closest(".gv-block");
			while (block?.parentElement?.closest(".gv-block"))
				block = block.parentElement.closest(".gv-block");
			block?.setAttribute(attr, "");
		}
		if (scroll && !scrolled) {
			const first = document.querySelector(`[${attr}]`);
			if (first) {
				scrolled = true;
				first.scrollIntoView({ block: "start" });
			}
		}
	};
	let scrolled = false;
	// Markdown and graph layouts render a moment after the data.
	requestAnimationFrame(() => requestAnimationFrame(apply));
	setTimeout(apply, 400);
}
