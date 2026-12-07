// PROTOTYPE variant C, "Canvas", after Claude's artifacts and ChatGPT's
// canvas. Quick questions use a spotlight overlay (⌘/ or Ctrl-/, or ga)
// that answers inside itself and expands into the chat. While a tab is
// being written or changed, a narrow chat column sits beside it (the
// canvas): the tab updates live, changes marked, with version arrows and
// keep / undo in the column. The full chat is a full-screen view.
import type { Engine } from "@graphvim/vim";
import { For, Show } from "@solidjs/web";
import { createEffect, createSignal, onCleanup } from "solid-js";
import { jobFor, useElapsed } from "./fake-session.ts";
import {
	answerBlocks,
	Cites,
	ContextChips,
	DraftBar,
	HarnessPicker,
	RichBlocks,
	Transcript,
	useAgentKit,
} from "./kit.tsx";
import type { Overlay } from "./overlay.ts";
import {
	bindKeys,
	guardKeys,
	readerClass,
	readerKeys,
	useFollowEnd,
} from "./pr-context.tsx";
import { SUGGEST } from "./VariantA.tsx";

type Mode = "off" | "canvas" | "full";
const COLUMN = 380;

export function VariantC(props: { engine: Engine; overlay: Overlay }) {
	const engine = props.engine;
	const kit = useAgentKit({ engine, overlay: props.overlay });
	const since = useElapsed();
	const followColumn = useFollowEnd();
	const followFull = useFollowEnd();
	const [mode, setMode] = createSignal<Mode>("off");
	const [spot, setSpot] = createSignal(false);
	const [line, setLine] = createSignal("");
	const [msg, setMsg] = createSignal("");
	let spotInput: HTMLInputElement | undefined;
	let composer: HTMLTextAreaElement | undefined;

	const root = document.documentElement;
	createEffect(mode, (m) => {
		root.classList.toggle("gv-proto-c-canvas", m === "canvas");
		root.style.setProperty("--gv-proto-c-w", `${COLUMN}px`);
		document.body.style.overflow = m === "full" ? "hidden" : "";
	});
	onCleanup(() => {
		root.classList.remove("gv-proto-c-canvas");
		root.style.removeProperty("--gv-proto-c-w");
		document.body.style.overflow = "";
	});
	// A tab being written opens the canvas beside it (the full chat stays
	// open if that is where you are).
	createEffect(
		() =>
			kit.drafts
				.drafts()
				.map((d) => `${d.id}:${d.versions.length}`)
				.join(),
		(sig) => {
			if (sig) setMode((m) => (m === "off" ? "canvas" : m));
		},
	);

	const openSpot = () => {
		setSpot(true);
		setLine("");
		kit.dismiss();
		requestAnimationFrame(() => spotInput?.focus());
	};
	const closeSpot = () => {
		setSpot(false);
		kit.dismiss();
	};
	const expand = () => {
		if (!kit.promote()) return engine.flash("No quick answer to expand");
		setSpot(false);
		setMode("full");
	};
	const send = () => {
		const text = msg().trim();
		if (!text) return;
		kit.main.send(text, kit.context(mode() !== "full"));
		setMsg("");
		// A tab being written shows in the canvas; a rich answer in the full chat.
		const job = jobFor(text);
		if (job?.startsWith("author")) setMode("canvas");
		else if (job === "rich") setMode("full");
	};

	let column: HTMLDivElement | undefined;
	let full: HTMLDivElement | undefined;
	// A spotlight question for a tab or a rich answer goes to the chat:
	// the spotlight closes, the canvas or the full chat shows it.
	// A tab request opens the canvas at once (its conversation shows there
	// while the tab is written); a rich answer opens the full chat.
	const spotAsk = (text: string) => {
		const where = kit.ask(text);
		if (where === "quick") return;
		setSpot(false);
		setMode(where === "rich" ? "full" : "canvas");
	};
	// Whatever acts on the review leaves what covers it first.
	const uncover = () => {
		setSpot(false);
		if (mode() === "full")
			setMode(kit.drafts.drafts().length ? "canvas" : "off");
	};
	const jumpTo = (c: Parameters<typeof kit.jump>[0]) => {
		uncover();
		requestAnimationFrame(() => kit.jump(c));
	};
	// The full chat covers the review: its keys are held back there.
	guardKeys(
		engine,
		() => mode() === "full" || spot(),
		[
			"Tab",
			"Escape",
			"gA",
			"i",
			"gw",
			"gm",
			"go",
			"gP",
			"gH",
			"gy",
			"gn",
			"gs",
			"gr",
			...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `g${n}`),
			"ga",
			"Meta-/",
			"Ctrl-/",
			"Ctrl-c",
			":",
			"g?",
			"Meta-k",
			"Ctrl-k",
			"Alt-ArrowLeft",
			"Alt-ArrowRight",
			"u",
			"Ctrl-r",
			"gk",
			"gb",
			"gX",
		],
		(ev) =>
			// The switcher's Alt-arrows, and Tab moving focus outside the spotlight.
			(ev.altKey && (ev.key === "ArrowLeft" || ev.key === "ArrowRight")) ||
			(ev.key === "Tab" && !spot()),
	);
	bindKeys(engine, [
		{
			sequence: "Meta-/",
			description: "Agent: spotlight: a quick question",
			run: openSpot,
		},
		{
			sequence: "Ctrl-/",
			description: "Agent: spotlight: a quick question",
			run: openSpot,
		},
		{
			sequence: "ga",
			description: "Agent: spotlight: a quick question about the cursor",
			run: openSpot,
		},
		{
			sequence: "gA",
			description:
				"Agent: canvas (chat beside the tab) → full-screen chat → off",
			run: () =>
				setMode((m) =>
					m === "off" ? "canvas" : m === "canvas" ? "full" : "off",
				),
		},
		{
			sequence: "gm",
			description: "Agent: expand the quick answer into the chat",
			run: expand,
		},
		{
			sequence: "i",
			description: "Agent: type in the chat (canvas or full view)",
			run: () => composer?.focus(),
			when: () => mode() !== "off",
		},
		{
			sequence: "Escape",
			description:
				"Agent: close the spotlight; leave the full chat (for the canvas if a tab is open); close the canvas",
			run: () => {
				if (spot()) return closeSpot();
				if (mode() === "full")
					return setMode(kit.drafts.drafts().length ? "canvas" : "off");
				setMode("off");
			},
			when: () =>
				(spot() || mode() !== "off") &&
				!document.querySelector(".gv-help, .gv-palette"),
		},
		{
			sequence: "go",
			description:
				"Agent: jump to the cited line (leaves the spotlight or full chat so it shows)",
			run: () => {
				uncover();
				requestAnimationFrame(() => kit.nextCite());
			},
			when: () => spot() || mode() === "full",
		},
		{
			sequence: "Tab",
			description: "Agent: spotlight: expand the answer into the chat",
			run: expand,
			when: () => spot() && Boolean(kit.quick()),
		},
		{
			sequence: "gw",
			description: "Agent: read the chat by keyboard (j/k, Esc back)",
			run: () => {
				if (mode() === "off") setMode("canvas");
				requestAnimationFrame(() =>
					(mode() === "full" ? full : column)?.focus(),
				);
			},
		},
	]);

	const answer = () =>
		kit
			.quick()
			?.items()
			.filter((i) => i.kind === "assistant")
			.at(-1);
	const working = () =>
		["running", "approval", "input"].includes(kit.main.status());

	const composerEl = (placeholder: string) => (
		<div class="shrink-0 border-t border-[var(--gv-border)] p-2">
			<textarea
				ref={(el) => (composer = el)}
				rows={2}
				value={msg()}
				onInput={(e) => setMsg(e.currentTarget.value)}
				class="block w-full resize-none rounded-md border border-[var(--gv-border)] bg-[var(--gv-bg)] px-2 py-1.5 text-[13px] text-[var(--gv-fg)] outline-none focus:border-[var(--gv-accent)]"
				placeholder={placeholder}
				onKeyDown={(ev) => {
					if (ev.key === "Escape") {
						ev.preventDefault();
						ev.currentTarget.blur();
					} else if (ev.key === "Enter" && !ev.shiftKey) {
						ev.preventDefault();
						send();
					}
				}}
			/>
		</div>
	);

	return (
		<>
			{/* The canvas: a narrow chat column beside the tab being built. */}
			<Show when={mode() === "canvas"}>
				<aside
					class="gv-proto fixed top-0 bottom-0 left-0 z-[3] flex flex-col border-r border-[var(--gv-border)] bg-[var(--gv-bg-raised)] text-[13px] text-[var(--gv-fg)] font-[family-name:var(--gv-sans)]"
					style={{ width: `${COLUMN}px` }}
				>
					<header class="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--gv-border)] px-3 py-2">
						<span class="font-semibold">Canvas</span>
						<Show when={working()}>
							<span class="gv-proto-pulse text-[11px] text-[var(--gv-accent)]">
								● {since(kit.main.startedAt())}
							</span>
						</Show>
						<HarnessPicker session={kit.main} class="ml-auto" />
					</header>
					<Show
						when={kit.draftHere()}
						fallback={
							<div class="shrink-0 border-b border-[var(--gv-border)] px-3 py-1.5 text-[11.5px] text-[var(--gv-muted)]">
								<Show
									when={kit.drafts.drafts().length}
									fallback={
										<>
											No tab in the canvas yet. Ask for one (“make me a tab
											that…”), or pin an answer.
										</>
									}
								>
									Open a tab the agent wrote:{" "}
									<For each={kit.drafts.drafts()}>
										{(d) => (
											<button
												type="button"
												class="mr-1 underline"
												onClick={() => kit.open(d.id)}
											>
												{d.title}
											</button>
										)}
									</For>
								</Show>
							</div>
						}
					>
						{(d) => (
							<div class="shrink-0 border-b border-[var(--gv-border)] bg-[var(--gv-bg)] px-3 py-2">
								<DraftBar kit={kit} draft={d()} />
							</div>
						)}
					</Show>
					<div
						ref={(el) => {
							column = el;
							followColumn(el);
						}}
						tabindex={0}
						role="log"
						aria-label="Canvas chat"
						onKeyDown={readerKeys}
						class={`flex-1 overflow-y-auto px-3 py-3 ${readerClass}`}
					>
						<Transcript kit={kit} session={kit.main} compact idPrefix="c-col" />
					</div>
					<div class="shrink-0 px-2 pt-1">
						<ContextChips doc={kit.doc()} tab={kit.tab()} block={kit.block()} />
					</div>
					{composerEl("Ask for changes to the tab… (↵)")}
				</aside>
			</Show>

			{/* The full chat: a full-screen view, answers at reading width. */}
			<Show when={mode() === "full"}>
				<div class="gv-proto fixed inset-x-0 top-0 bottom-[26px] z-[3] flex flex-col bg-[var(--gv-bg)] text-[13.5px] text-[var(--gv-fg)] font-[family-name:var(--gv-sans)]">
					<header class="flex shrink-0 items-center gap-3 border-b border-[var(--gv-border)] px-6 py-2">
						<span class="font-semibold">Chat</span>
						<span class="text-[12px] text-[var(--gv-muted)]">
							{kit.doc().pr.title}
						</span>
						<HarnessPicker session={kit.main} class="ml-auto" />
						<span class="text-[11px] text-[var(--gv-muted)]">
							<kbd>Esc</kbd> {kit.drafts.drafts().length ? "canvas" : "review"}{" "}
							· <kbd>gA</kbd> off
						</span>
					</header>
					{/* A tab written from the full chat: its history here too. */}
					<Show when={kit.draftHere()}>
						{(d) => (
							<div class="shrink-0 border-b border-[var(--gv-border)] bg-[var(--gv-bg-raised)] px-6 py-1.5">
								<DraftBar kit={kit} draft={d()} />
							</div>
						)}
					</Show>
					<div
						ref={(el) => {
							full = el;
							followFull(el);
						}}
						tabindex={0}
						role="log"
						aria-label="Chat"
						onKeyDown={readerKeys}
						class={`flex-1 overflow-y-auto ${readerClass}`}
					>
						<div class="mx-auto max-w-[860px] px-6 py-5">
							<Show
								when={kit.main.items().length}
								fallback={
									<div class="text-[var(--gv-muted)]">
										Ask anything about the PR. Answers can carry diagrams,
										tables and code; pin any of them as a tab.
									</div>
								}
							>
								<Transcript
									kit={kit}
									session={kit.main}
									idPrefix="c-full"
									onJump={jumpTo}
								/>
							</Show>
						</div>
					</div>
					<div class="mx-auto w-full max-w-[860px] px-4">
						<ContextChips doc={kit.doc()} tab={kit.tab()} class="pt-2" />
						{composerEl("Message the agent… (↵)")}
					</div>
				</div>
			</Show>

			{/* The spotlight: a quick question, answered inside. */}
			<Show when={spot()}>
				<button
					type="button"
					aria-label="Close the spotlight"
					class="gv-proto fixed inset-0 z-[5] cursor-default bg-black/30"
					onClick={closeSpot}
				/>
				<div class="gv-proto fixed top-[14vh] left-1/2 z-[6] w-[680px] -translate-x-1/2 rounded-lg border border-[var(--gv-border)] bg-[var(--gv-bg-raised)] p-3 text-[13px] text-[var(--gv-fg)] shadow-[0_20px_60px_rgb(0_0_0/0.45)]">
					<div class="flex items-center gap-2">
						<span class="text-[var(--gv-accent)]">✦</span>
						<input
							ref={(el) => (spotInput = el)}
							value={line()}
							onInput={(e) => setLine(e.currentTarget.value)}
							class="min-w-0 flex-1 bg-transparent text-[15px] text-[var(--gv-fg)] outline-none"
							placeholder="Ask about the PR or the cursor…"
							onKeyDown={(ev) => {
								if (ev.key === "Escape") {
									ev.preventDefault();
									ev.stopPropagation();
									ev.currentTarget.blur();
									closeSpot();
								} else if (ev.key === "Tab" && answer()) {
									ev.preventDefault();
									expand();
								} else if (ev.key === "Enter") {
									ev.preventDefault();
									const text = line().trim();
									if (!text) return;
									ev.currentTarget.blur();
									spotAsk(text);
								}
							}}
						/>
					</div>
					<div class="mt-2 flex items-center gap-2">
						<ContextChips doc={kit.doc()} tab={kit.tab()} block={kit.block()} />
						<HarnessPicker session={kit.main} class="ml-auto" />
					</div>
					<Show
						when={kit.quick()}
						fallback={
							<div class="mt-2 flex flex-col gap-1">
								<For each={SUGGEST}>
									{(q) => (
										<button
											type="button"
											class="rounded px-2 py-1 text-left text-[12.5px] text-[var(--gv-muted)] hover:bg-[var(--gv-cursor)] hover:text-[var(--gv-fg)]"
											onClick={() => {
												setLine(q);
												spotAsk(q);
											}}
										>
											{q}
										</button>
									)}
								</For>
							</div>
						}
					>
						<div class="mt-3 max-h-[46vh] overflow-y-auto border-t border-[var(--gv-border)] pt-2">
							<Show
								when={answer()}
								fallback={
									<div class="gv-proto-pulse text-[12px] text-[var(--gv-muted)]">
										◌ looking…
									</div>
								}
							>
								{(a) => (
									<>
										<RichBlocks
											overlay={kit.overlay}
											blocks={answerBlocks(a())}
											id={`c-spot/${a().id}`}
											class={a().streaming.get() ? "gv-proto-caret" : ""}
										/>
										<Cites cites={a().cites.get()} onJump={jumpTo} />
									</>
								)}
							</Show>
						</div>
					</Show>
					<div class="mt-2 flex gap-3 text-[11px] text-[var(--gv-muted)]">
						<span>↵ ask</span>
						<span>
							<kbd>Tab</kbd> / <kbd>gm</kbd> expand into the chat
						</span>
						<span>
							<kbd>go</kbd> cited line
						</span>
						<span class="ml-auto">
							<kbd>Esc</kbd> close
						</span>
					</div>
				</div>
			</Show>

			<Show when={mode() === "off" && !spot()}>
				<div class="gv-proto fixed right-[120px] bottom-[2px] z-[2] font-[family-name:var(--gv-mono)] text-[11px] text-[var(--gv-muted)]">
					agent: <kbd>⌘/</kbd> ask · <kbd>gA</kbd> canvas · chat
				</div>
			</Show>
		</>
	);
}
