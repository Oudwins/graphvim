// PROTOTYPE (agent chat in the review). What the three variants share
// behind their own layouts: the overlay and the agent's draft tabs, the
// main chat and the quick-question session wired to them, citations that
// jump into the diff, pinning an answer as a tab, the keys common to all
// three, and two renderers: answers as document blocks (the review's own
// block views, one source of truth for rendering) and the context chips.
import type { Block, Snapshot } from "@graphvim/protocol";
import { Blocks, ReviewProvider, visibleTabs } from "@graphvim/review";
import type { Engine } from "@graphvim/vim";
import { For, Show } from "@solidjs/web";
import { createEffect, createSignal, onCleanup } from "solid-js";
import {
	type Cite,
	citeSelector,
	createDrafts,
	type Draft,
	showTab,
} from "./authoring.ts";
import {
	type AssistantItem,
	createSession,
	HARNESSES,
	jobFor,
	type Session,
} from "./fake-session.ts";
import { markBlocks, type Overlay } from "./overlay.ts";
import {
	bindKeys,
	contextOf,
	type Block as Pointed,
	prName,
	revealRow,
	useCursorBlock,
} from "./pr-context.tsx";

// An answer as the document's blocks: its text as a prose block, then the
// rich blocks it carries.
export const answerBlocks = (item: AssistantItem): Block[] => [
	...(item.text.get().trim()
		? [
				{
					id: `${item.id}-text`,
					type: "prose" as const,
					markdown: item.text.get(),
				},
			]
		: []),
	...item.blocks.get().map((b) => ({ ...b, id: `${item.id}-${b.id}` })),
];

// Blocks rendered outside the review surface, by the same views.
export function RichBlocks(props: {
	overlay: Overlay;
	blocks: readonly Block[];
	id: string;
	class?: string;
}) {
	return (
		<div class={["gv-review gv-proto-rich", props.class]}>
			<ReviewProvider host={props.overlay.host}>
				<Blocks blocks={props.blocks} id={props.id} />
			</ReviewProvider>
		</div>
	);
}

export function useAgentKit(props: {
	engine: Engine;
	overlay: Overlay;
	// How a draft tab is titled in the tab bar.
	label?: (draft: Draft) => string;
}) {
	const engine = props.engine;
	const overlay = props.overlay;
	const doc = () => overlay.base.snapshot();
	const tabs = () => visibleTabs(overlay.host.snapshot());
	const drafts = createDrafts(overlay, { label: props.label });
	const { block, tab } = useCursorBlock(engine);
	// The tab shown, by id (the tab bar's active button).
	const [shown, setShown] = createSignal<string>();
	const readShown = () => {
		const buttons = [...document.querySelectorAll(".gv-tabbar button")];
		setShown(
			tabs()[buttons.findIndex((b) => b.classList.contains("is-active"))]?.id,
		);
	};
	onCleanup(engine.on("cursor", () => queueMicrotask(readShown)));
	// The tab shown at the start, before any cursor move.
	requestAnimationFrame(() => requestAnimationFrame(readShown));
	// The last new tab the agent wrote: what "make it shorter" revises.
	const [lastNew, setLastNew] = createSignal<string>();
	const open = (id: string) => {
		showTab(id, tabs);
		setTimeout(readShown, 120);
	};
	const target = () =>
		doc().tabs.find((t) => /review/i.test(t.title)) ?? doc().tabs.at(-1);
	const author = {
		create: (title: string, blocks: Block[], note: string) => {
			const d = drafts.create(title, blocks, note);
			setLastNew(d.id);
			open(d.id);
		},
		// A revision goes to the new tab shown, else the last one written;
		// never to a document tab the agent only added a section to.
		revise: (blocks: Block[], note: string) => {
			const here = drafts.get(shown() ?? "");
			const id = here?.kind === "new" ? here.id : lastNew();
			if (!id || !drafts.get(id)) return false;
			drafts.revise(id, blocks, note);
			open(id);
			return true;
		},
		section: (block: Block, note: string) => {
			const tab = target();
			if (!tab) return undefined;
			const current = drafts.get(tab.id);
			const blocks = current?.versions[current.at]?.blocks ?? tab.blocks;
			drafts.edit(
				tab,
				[...blocks.filter((b) => b.id !== block.id), block],
				note,
			);
			open(tab.id);
			return tab.title;
		},
	};
	const main = createSession({ doc, author, title: "Chat" });
	const [quick, setQuick] = createSignal<Session>();
	onCleanup(() => {
		main.dispose();
		quick()?.dispose();
		drafts.clear();
	});

	let lastSeen = "";
	// The changed blocks of the draft shown are marked in the page.
	createEffect(
		() => {
			const d = drafts.get(shown() ?? "");
			const v = d?.versions[d.at];
			// Re-marked after any re-render of the document.
			overlay.host.snapshot();
			// Version 1 of a new tab is all new: nothing to point at. A kept
			// version is settled.
			return d && v && !drafts.before(d.id) && d.at > 0 && !d.kept
				? { id: d.id, changed: v.changed }
				: undefined;
		},
		(mark) => {
			if (!mark) return markBlocks("", [], "data-proto-changed");
			// A version not seen before scrolls to its first change.
			const d = drafts.get(mark.id);
			const seen = `${mark.id}:${d?.at}:${d?.versions.length}`;
			markBlocks(
				mark.id,
				mark.changed,
				"data-proto-changed",
				seen !== lastSeen,
			);
			lastSeen = seen;
		},
	);

	const context = (withBlock = true) =>
		contextOf(doc(), tab(), withBlock ? block() : undefined);
	// A quick question: its own short session, shown where it was asked.
	// A quick question gets its own short session, shown where it was
	// asked. A request to write a tab or for a rich answer goes to the main
	// chat instead, so the conversation behind every tab is kept in one
	// place; the variant shows it there. Returns where it went.
	// The surface to show it on: "quick" where it was asked, "tab" for a
	// tab being written (in the main chat), "rich" for a rich answer (the
	// main chat at full width).
	const ask = (text: string, withBlock = true) => {
		const job = jobFor(text);
		if (job?.startsWith("author") || job === "rich") {
			quick()?.dispose();
			setQuick(undefined);
			main.send(text, context(withBlock));
			return job === "rich" ? ("rich" as const) : ("tab" as const);
		}
		quick()?.dispose();
		const s = createSession({
			doc,
			author,
			title: text,
			harness: main.harness(),
			model: main.model(),
		});
		setQuick(() => s);
		s.send(text, context(withBlock), true);
		return "quick" as const;
	};
	// The quick exchange goes on in the full chat.
	// A promoted turn may still be running: it stays stoppable.
	let promoted: Session | undefined;
	const promote = () => {
		const s = quick();
		if (!s) return false;
		main.adopt(s.items());
		promoted = s;
		setQuick(undefined);
		return true;
	};
	const dismiss = () => {
		quick()?.dispose();
		setQuick(undefined);
	};
	// Stops whichever turn runs: the quick one or the chat's.
	const stop = () => {
		const s = [quick(), promoted, main].find((x) =>
			["running", "approval", "input"].includes(x?.status() ?? ""),
		);
		if (s) s.interrupt();
		else engine.flash("Nothing is running");
	};

	// Citations: the latest answer's, jumped to one after the other.
	// Citations: the newest cited answer's (items are numbered in order),
	// jumped to one after the other, from the first for each new answer.
	let citeAt = -1;
	let citeOf = "";
	const order = (id: string) => Number(id.replace(/\D/g, ""));
	const lastWithCites = () =>
		[...(quick()?.items() ?? []), ...main.items()]
			.filter((i): i is AssistantItem => i.kind === "assistant")
			.filter((i) => i.cites.get().length)
			.sort((a, b) => order(a.id) - order(b.id))
			.at(-1);
	const jump = (c: Cite) => {
		// The diff's own rows first, not copies in the agent's tabs.
		const rows = [...engine.root.querySelectorAll(citeSelector(c))];
		const own = rows.filter(
			(r) =>
				!(
					r.closest("[data-vim-key]")?.getAttribute("data-vim-key") ?? ""
				).startsWith("agent-"),
		);
		const row = own.find((r) => !r.closest("[hidden]")) ?? own[0] ?? rows[0];
		if (row) revealRow(engine, row);
		else engine.flash(`${c.path}:${c.line} is not in this review`);
	};
	const nextCite = () => {
		const item = lastWithCites();
		const cites = item?.cites.get() ?? [];
		if (!item || !cites.length) return engine.flash("No cited lines");
		if (item.id !== citeOf) {
			citeOf = item.id;
			citeAt = -1;
		}
		citeAt = (citeAt + 1) % cites.length;
		const c = cites[citeAt];
		if (c) {
			jump(c);
			engine.flash(
				`${citeAt + 1}/${cites.length}: ${c.path}:${c.line} ${c.note}`,
			);
		}
	};

	// An answer, or one block of it, becomes a draft tab.
	const pin = (item: AssistantItem, only?: Block) => {
		const blocks = only ? [only] : answerBlocks(item);
		const words = item.text
			.get()
			.replace(/[*`#]/g, "")
			.split(/\s+/)
			.slice(0, 4);
		author.create(
			`Pinned: ${words.join(" ") || "answer"}`,
			blocks,
			"Pinned from the chat",
		);
	};
	const lastAnswer = () =>
		main
			.items()
			.filter((i): i is AssistantItem => i.kind === "assistant")
			.at(-1);

	const keep = (id: string) => {
		if (drafts.before(id))
			return engine.flash(
				"Showing the version before: gb back to it, then keep",
			);
		const d = drafts.keep(id);
		if (d)
			engine.flash(`Kept “${d.title}” v${d.at + 1} (prototype: not saved)`);
	};
	const discard = (id: string) => {
		const d = drafts.get(id);
		if (!d) return;
		drafts.discard(id);
		if (d.kind === "new") showTab(tabs()[0]?.id ?? "", tabs);
		engine.flash(
			`Discarded “${d.title}”${d.kind === "edit" ? ": the tab is as the document has it" : ""}`,
		);
	};
	const toggleBefore = (id: string) => {
		if (!drafts.toggleBefore(id))
			engine.flash("This is the first version: nothing before it");
	};
	const onDraft = () => Boolean(drafts.get(shown() ?? ""));
	const draftHere = () => drafts.get(shown() ?? "");
	bindKeys(engine, [
		{
			sequence: "go",
			description: "Agent: jump to the next line the answer cites",
			run: nextCite,
		},
		{
			sequence: "u",
			description: "Agent: draft tab: previous version",
			run: () => {
				const d = draftHere();
				if (d) drafts.go(d.id, -1);
			},
			when: onDraft,
		},
		{
			sequence: "Ctrl-r",
			description: "Agent: draft tab: next version",
			run: () => {
				const d = draftHere();
				if (d) drafts.go(d.id, 1);
			},
			when: onDraft,
		},
		{
			sequence: "gk",
			description: "Agent: keep the draft tab",
			run: () => {
				const d = draftHere();
				if (d) keep(d.id);
			},
			when: onDraft,
		},
		{
			sequence: "gX",
			description: "Agent: discard the draft tab (or the agent's edit)",
			run: () => {
				const d = draftHere();
				if (d) discard(d.id);
			},
			when: onDraft,
		},
		{
			sequence: "gb",
			description: "Agent: draft tab: before / after this version",
			run: () => {
				const d = draftHere();
				if (d) toggleBefore(d.id);
			},
			when: onDraft,
		},
		{
			sequence: "gP",
			description: "Agent: pin the last answer as a tab",
			run: () => {
				const item = lastAnswer();
				if (item) pin(item);
				else engine.flash("No answer to pin");
			},
		},
		{
			sequence: "gH",
			description: "Agent: next harness (Claude Code, Codex, other)",
			run: () => {
				const i = HARNESSES.findIndex((h) => h.id === main.harness());
				const next = HARNESSES[(i + 1) % HARNESSES.length];
				if (next) {
					main.setHarness(next.id);
					engine.flash(`Agent: ${next.name} · ${main.model()}`);
				}
			},
		},
		{
			sequence: "gy",
			description: "Agent: approve the request",
			run: () => main.decide("approve") || engine.flash("Nothing waiting"),
		},
		{
			sequence: "gn",
			description: "Agent: deny the request",
			run: () => main.decide("deny") || engine.flash("Nothing waiting"),
		},
		...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
			sequence: `g${n}`,
			description: `Agent: answer the agent's question with option ${n}`,
			run: () => {
				const s = [quick(), main].find((x) => x?.asking());
				if (!s?.choose(n - 1)) engine.flash("The agent is not asking that");
			},
		})),
		{
			sequence: "gs",
			description: "Agent: stop the turn",
			run: stop,
		},
		{
			sequence: "gr",
			description: "Agent: retry the failed question",
			run: () => {
				const s = [quick(), main].find((x) => x?.status() === "error");
				if (s) s.retry();
				else engine.flash("Nothing failed to retry");
			},
		},
	]);

	return {
		engine,
		overlay,
		doc,
		tabs,
		drafts,
		block,
		tab,
		shown,
		draftHere,
		main,
		quick,
		ask,
		promote,
		dismiss,
		jump,
		pin,
		context,
		open,
		keep,
		discard,
		toggleBefore,
		nextCite,
	};
}

export type Kit = ReturnType<typeof useAgentKit>;

// What the agent is given: PR, tab, file, hunk, selection.
export function ContextChips(props: {
	doc: Snapshot;
	tab: string;
	block?: Pointed;
	class?: string;
}) {
	const chip =
		"inline-flex max-w-full items-center gap-1 truncate rounded border border-[var(--gv-border)] bg-[var(--gv-bg)] px-1.5 py-[1px] text-[11px] text-[var(--gv-muted)]";
	const hunk = () =>
		props.block?.hunk
			? props.doc.hunks.find((h) => h.id === props.block?.hunk)?.header
			: undefined;
	return (
		<div class={["flex flex-wrap gap-1", props.class]}>
			<span class={chip} title="The PR">
				⎇ {prName(props.doc)}
			</span>
			<Show when={props.tab}>
				<span class={chip} title="The tab shown">
					▭ {props.tab}
				</span>
			</Show>
			<Show when={props.block?.path}>
				<span class={chip} title="The file">
					▤ {props.block?.path}
				</span>
			</Show>
			<Show when={hunk()}>
				<span class={chip} title="The hunk">
					± {hunk()}
				</span>
			</Show>
			<Show when={props.block?.kind === "lines"}>
				<span
					class={[chip, "border-[var(--gv-accent)] text-[var(--gv-fg)]"]}
					title="The selection (V)"
				>
					⌖ {props.block?.label}
				</span>
			</Show>
			<Show
				when={props.block && props.block.kind !== "lines" && !props.block.path}
			>
				<span class={chip} title="The block under the cursor">
					⌖ {props.block?.label}
				</span>
			</Show>
		</div>
	);
}

// The lines an answer cites, each a jump into the diff (go cycles them).
export function Cites(props: {
	cites: readonly Cite[];
	onJump: (c: Cite) => void;
}) {
	return (
		<Show when={props.cites.length}>
			<div class="mt-1.5 flex flex-col gap-0.5 text-[11.5px]">
				<For each={props.cites}>
					{(c, i) => (
						<button
							type="button"
							class="flex items-baseline gap-2 text-left hover:underline"
							onClick={() => props.onJump(c)}
						>
							<span class="font-[family-name:var(--gv-mono)] text-[var(--gv-accent)]">
								{c.path.split("/").pop()}:{c.line}
							</span>
							<span class="text-[var(--gv-muted)]">{c.note}</span>
							<Show when={i() === 0}>
								<kbd class="ml-auto">go</kbd>
							</Show>
						</button>
					)}
				</For>
			</div>
		</Show>
	);
}

// The draft's history: versions, before/after, keep, discard.
export function DraftBar(props: { kit: Kit; draft: Draft; class?: string }) {
	const d = () => props.draft;
	const drafts = props.kit.drafts;
	const btn =
		"rounded border border-[var(--gv-border)] bg-[var(--gv-bg)] px-1.5 py-[1px] disabled:opacity-40";
	return (
		<div
			class={["flex flex-wrap items-center gap-1.5 text-[11.5px]", props.class]}
		>
			<span class="font-semibold">
				{d().kind === "new" ? "✎" : "±"} {d().title}
			</span>
			<span
				class={d().kept ? "text-[var(--gv-live)]" : "text-[var(--gv-pending)]"}
			>
				{d().kept ? "kept (not saved)" : "draft"}
			</span>
			<span class="flex gap-0.5">
				<For each={d().versions}>
					{(v, i) => (
						<button
							type="button"
							title={v.note}
							class={[
								"rounded px-1.5 font-[family-name:var(--gv-mono)]",
								i() === d().at
									? "bg-[var(--gv-accent)] text-[var(--gv-bg)]"
									: "text-[var(--gv-muted)] hover:bg-[var(--gv-cursor)]",
							]}
							onClick={() => drafts.to(d().id, i())}
						>
							v{i() + 1}
						</button>
					)}
				</For>
			</span>
			<span class="truncate text-[var(--gv-muted)]">
				{d().versions[d().at]?.note}
				<Show when={d().at > 0 || d().kind === "new"}>
					{" · "}
					<span class="text-[var(--gv-proto-agent)]">
						{(() => {
							const v = d().versions[d().at];
							const ch = v?.changed.length ?? 0;
							const rm = v?.removed.length ?? 0;
							if (d().at === 0)
								return `new tab · ${v?.blocks.length ?? 0} blocks`;
							return `${ch} block${ch === 1 ? "" : "s"} changed${rm ? `, ${rm} removed` : ""}`;
						})()}
					</span>
				</Show>
			</span>
			<span class="ml-auto flex gap-1">
				<button
					type="button"
					class={btn}
					disabled={d().at === 0}
					onClick={() => drafts.go(d().id, -1)}
				>
					undo <kbd>u</kbd>
				</button>
				<button
					type="button"
					class={btn}
					disabled={d().at === 0}
					onClick={() => props.kit.toggleBefore(d().id)}
				>
					{drafts.before(d().id) ? "after" : "before"} <kbd>gb</kbd>
				</button>
				<Show when={!d().kept}>
					<button
						type="button"
						class={[btn, "text-[var(--gv-live)]"]}
						disabled={drafts.before(d().id)}
						title={
							drafts.before(d().id)
								? "Showing the version before: keep is for the version itself"
								: undefined
						}
						onClick={() => props.kit.keep(d().id)}
					>
						keep <kbd>gk</kbd>
					</button>
				</Show>
				<button
					type="button"
					class={[btn, "text-[var(--gv-danger)]"]}
					onClick={() => props.kit.discard(d().id)}
				>
					discard <kbd>gX</kbd>
				</button>
			</span>
		</div>
	);
}

// A chat's items, answers rendered as document blocks: used by the panels
// and views that show the full chat (B shows it as a tab of the document
// instead). Tool calls collapse to one line; any answer, or any one of its
// blocks, can be pinned as a tab.
export function Transcript(props: {
	kit: Kit;
	session: Session;
	compact?: boolean;
	idPrefix: string;
	// What a cited line does: jumps into the review (C leaves its full chat
	// first).
	onJump?: (c: Cite) => void;
}) {
	const kit = props.kit;
	const s = props.session;
	const btn =
		"rounded border border-[var(--gv-border)] bg-[var(--gv-bg)] px-1.5 py-[1px] text-[11px] text-[var(--gv-muted)] hover:text-[var(--gv-fg)]";
	return (
		<div class={["flex flex-col", props.compact ? "gap-2" : "gap-4"]}>
			<For each={s.items()}>
				{(item, i) => {
					switch (item.kind) {
						case "user":
							return (
								<div
									data-proto-turn
									class="self-end max-w-[85%] rounded-lg bg-[var(--gv-cursor)] px-3 py-1.5 text-[13px]"
								>
									<div class="whitespace-pre-wrap">{item.text}</div>
									<Show when={item.context?.block}>
										<div class="mt-0.5 text-[11px] text-[var(--gv-muted)]">
											⌖ {item.context?.block}
										</div>
									</Show>
								</div>
							);
						case "assistant":
							return (
								<div class="group">
									<RichBlocks
										overlay={kit.overlay}
										blocks={answerBlocks(item)}
										id={`${props.idPrefix}/${item.id}`}
										class={[
											item.streaming.get() ? "gv-proto-caret" : "",
											props.compact ? "gv-proto-rich-compact" : "",
										].join(" ")}
									/>
									<Cites
										cites={item.cites.get()}
										onJump={props.onJump ?? kit.jump}
									/>
									<Show when={!item.streaming.get() && item.text.get()}>
										<div class="mt-1 flex flex-wrap gap-1 opacity-60 group-hover:opacity-100">
											<button
												type="button"
												class={btn}
												onClick={() => kit.pin(item)}
											>
												pin as tab <kbd>gP</kbd>
											</button>
											<For
												each={item.blocks
													.get()
													.filter((b) => b.type !== "prose")}
											>
												{(b) => (
													<button
														type="button"
														class={btn}
														onClick={() =>
															kit.pin(item, { ...b, id: `pin-${b.id}` })
														}
													>
														pin {b.type}
													</button>
												)}
											</For>
										</div>
									</Show>
								</div>
							);
						case "tool": {
							// One line per run of tool calls.
							const all = s.items();
							if (all[i() - 1]?.kind === "tool") return null;
							const run = () => {
								const out = [];
								for (const x of s.items().slice(i())) {
									if (x.kind !== "tool") break;
									out.push(x);
								}
								return out;
							};
							return (
								<div class="font-[family-name:var(--gv-mono)] text-[11px] text-[var(--gv-muted)]">
									<span
										class={
											run().some((t) => t.status.get() === "running")
												? "gv-proto-pulse"
												: ""
										}
									>
										{run().some((t) => t.status.get() === "running")
											? "◌ working: "
											: "✓ "}
									</span>
									{run()
										.map(
											(t) =>
												`${t.title} ${t.target.split("/").pop()}${t.status.get() === "done" && t.output.get() ? ` (${t.output.get().trim().split("\n").at(-1)})` : ""}`,
										)
										.join(" · ")}
								</div>
							);
						}
						case "approval":
							return (
								<div class="flex flex-wrap items-center gap-2 rounded border border-[var(--gv-pending)] bg-[var(--gv-pending)]/10 px-2 py-1 text-[12px]">
									<span class="text-[var(--gv-pending)]">
										{item.plan ? "Plan ready" : "Run"}
									</span>
									<code class="font-[family-name:var(--gv-mono)] text-[11.5px]">
										{item.command}
									</code>
									<Show
										when={item.state.get() === "pending"}
										fallback={
											<span class="ml-auto text-[var(--gv-muted)]">
												{item.state.get()}
											</span>
										}
									>
										<span class="ml-auto" />
										<button
											type="button"
											class={btn}
											onClick={() => s.decide("approve")}
										>
											approve <kbd>gy</kbd>
										</button>
										<button
											type="button"
											class={btn}
											onClick={() => s.decide("deny")}
										>
											deny <kbd>gn</kbd>
										</button>
									</Show>
								</div>
							);
						case "input":
							return (
								<div class="flex flex-wrap gap-2 text-[12px]">
									<span class="text-[var(--gv-accent)]">? {item.question}</span>
									<For each={item.options}>
										{(o, n) => (
											<button
												type="button"
												class={btn}
												disabled={item.choice.get() !== "pending"}
												onClick={() => s.choose(n())}
											>
												{o}
											</button>
										)}
									</For>
								</div>
							);
						case "plan":
							return (
								<div class="font-[family-name:var(--gv-mono)] text-[11px] text-[var(--gv-muted)]">
									plan:{" "}
									{item.steps
										.map(
											(st) =>
												`${st.status.get() === "done" ? "✓" : "·"} ${st.text}`,
										)
										.join("  ")}
								</div>
							);
						case "note":
							return (
								<div
									class={
										item.tone === "error"
											? "rounded border border-[var(--gv-danger)] px-2 py-1 text-[12px] text-[var(--gv-danger)]"
											: "text-center text-[11px] text-[var(--gv-muted)]"
									}
								>
									{item.tone === "interrupted" ? "— stopped —" : item.text}
									<Show when={item.tone === "error"}>
										<button
											type="button"
											class="ml-2 underline"
											onClick={() => s.retry()}
										>
											retry <kbd>gr</kbd>
										</button>
									</Show>
								</div>
							);
					}
				}}
			</For>
		</div>
	);
}

// The harness and model, visible and switchable (gH cycles the harness).
export function HarnessPicker(props: { session: Session; class?: string }) {
	const s = props.session;
	const h = () => HARNESSES.find((x) => x.id === s.harness()) ?? HARNESSES[0];
	return (
		<span class={["flex items-center gap-1 text-[11.5px]", props.class]}>
			<select
				class="rounded border border-[var(--gv-border)] bg-[var(--gv-bg)] px-1 text-[var(--gv-fg)]"
				value={s.harness()}
				title="Harness (gH)"
				onChange={(e) => {
					const value = e.currentTarget.value;
					const next = HARNESSES.find((x) => x.id === value);
					if (next) s.setHarness(next.id);
				}}
			>
				<For each={HARNESSES}>
					{(x) => <option value={x.id}>{x.name}</option>}
				</For>
			</select>
			<select
				class="rounded border border-[var(--gv-border)] bg-[var(--gv-bg)] px-1 text-[var(--gv-fg)]"
				value={s.model()}
				onChange={(e) => s.setModel(e.currentTarget.value)}
			>
				<For each={h().models}>{(m) => <option value={m}>{m}</option>}</For>
			</select>
			<Show when={["running", "approval", "input"].includes(s.status())}>
				<button
					type="button"
					class="rounded border border-[var(--gv-danger)] px-1.5 text-[var(--gv-danger)]"
					onClick={() => s.interrupt()}
				>
					■ stop <kbd>gs</kbd>
				</button>
			</Show>
		</span>
	);
}
