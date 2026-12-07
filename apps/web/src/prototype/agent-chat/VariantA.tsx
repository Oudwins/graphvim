// PROTOTYPE variant A, "Docked panel", redesigned around the three jobs.
// Narrow, the panel answers quick questions in a compact card (with the
// lines it cites) above its composer. When the agent writes or changes a
// tab, the tab opens in the main area with the changed blocks marked, and
// the panel keeps the conversation and the tab's history. Wide (gA), the
// panel is the full chat, answers rendered as document blocks.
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
	readerClass,
	readerKeys,
	useFollowEnd,
} from "./pr-context.tsx";

type Mode = "compact" | "wide" | "hidden";
// Wide, the panel is the full chat; it leaves the review (and a tab being
// written) a little under half the page.
const width = (m: Mode, page: number) =>
	m === "compact" ? 400 : m === "wide" ? Math.round(page * 0.55) : 0;
export const SUGGEST = [
	"What is this PR doing?",
	"I think the value is used before it is checked. Is my intuition right?",
	"Make me a tab that explains the data flow",
	"Show the change at a glance",
];

export function VariantA(props: { engine: Engine; overlay: Overlay }) {
	const kit = useAgentKit({
		engine: props.engine,
		overlay: props.overlay,
		label: (d) => (d.kept ? d.title : `✎ ${d.title}`),
	});
	const engine = props.engine;
	const since = useElapsed();
	const follow = useFollowEnd();
	const [mode, setMode] = createSignal<Mode>("compact");
	const [page, setPage] = createSignal(window.innerWidth);
	const onResize = () => setPage(window.innerWidth);
	window.addEventListener("resize", onResize);
	onCleanup(() => window.removeEventListener("resize", onResize));
	const [draft, setDraft] = createSignal("");
	const [withBlock, setWithBlock] = createSignal(true);
	let composer: HTMLTextAreaElement | undefined;
	let log: HTMLDivElement | undefined;

	const root = document.documentElement;
	createEffect(
		() => width(mode(), page()),
		(w) => {
			root.classList.toggle("gv-proto-a", w > 0);
			root.style.setProperty("--gv-proto-a-w", `${w}px`);
		},
	);
	onCleanup(() => {
		root.classList.remove("gv-proto-a");
		root.style.removeProperty("--gv-proto-a-w");
	});

	// Narrow, a message is a quick question; wide, it goes to the chat.
	const send = (text = draft()) => {
		const t = text.trim();
		if (!t) return;
		setDraft("");
		if (mode() === "wide") {
			kit.main.send(t, kit.context(withBlock()));
			// A tab being written opens in the main area: the panel narrows
			// to leave it room.
			if (jobFor(t)?.startsWith("author")) setMode("compact");
			return;
		}
		// A rich answer needs the full chat's width.
		if (kit.ask(t, withBlock()) === "rich") setMode("wide");
	};
	const whenOpen = (run: () => void) => {
		if (mode() === "hidden") setMode("compact");
		requestAnimationFrame(run);
	};
	const promote = () => {
		if (!kit.promote())
			return engine.flash("No quick answer to take to the chat");
		setMode("wide");
	};

	bindKeys(engine, [
		{
			sequence: "ga",
			description: "Agent: ask (quick question about the cursor or selection)",
			run: () => whenOpen(() => composer?.focus()),
		},
		{
			sequence: "gA",
			description: "Agent: panel narrow → wide (full chat) → hidden",
			run: () => {
				// Widening takes a quick answer on into the chat, not left behind.
				if (mode() === "compact") kit.promote();
				setMode((m) =>
					m === "compact" ? "wide" : m === "wide" ? "hidden" : "compact",
				);
			},
		},
		{
			sequence: "gm",
			description: "Agent: take the quick answer into the full chat",
			run: promote,
		},
		{
			sequence: "Escape",
			description: "Agent: dismiss the quick answer",
			run: () => kit.dismiss(),
			when: () =>
				Boolean(kit.quick()) &&
				!document.querySelector(".gv-help, .gv-palette"),
		},
		{
			sequence: "gw",
			description: "Agent: read the panel by keyboard (j/k, Esc back)",
			run: () => whenOpen(() => log?.focus()),
		},
	]);

	const quickAnswer = () =>
		kit
			.quick()
			?.items()
			.filter((i) => i.kind === "assistant")
			.at(-1);
	const quickQuestion = () =>
		kit
			.quick()
			?.items()
			.find((i) => i.kind === "user");
	const working = (s?: { status: () => string }) =>
		Boolean(s && ["running", "approval", "input"].includes(s.status()));

	return (
		<Show
			when={mode() !== "hidden"}
			fallback={
				<button
					type="button"
					class="gv-proto fixed top-[72px] right-0 z-[3] rounded-l border border-r-0 border-[var(--gv-border)] bg-[var(--gv-bg-raised)] px-2 py-3 text-[12px] text-[var(--gv-muted)] [writing-mode:vertical-rl]"
					onClick={() => setMode("compact")}
				>
					Agent · gA
				</button>
			}
		>
			<aside
				class="gv-proto fixed top-0 right-0 bottom-0 z-[3] flex flex-col border-l border-[var(--gv-border)] bg-[var(--gv-bg-raised)] text-[13px] text-[var(--gv-fg)] font-[family-name:var(--gv-sans)]"
				style={{ width: `${width(mode(), page())}px` }}
			>
				<header class="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--gv-border)] px-3 py-2">
					<span class="font-semibold">
						{mode() === "wide" ? "Agent · chat" : "Agent"}
					</span>
					<Show when={[kit.main, kit.quick()].find((x) => working(x))}>
						{(s) => (
							<span class="gv-proto-pulse text-[11px] text-[var(--gv-accent)]">
								● working {since(s().startedAt())}
							</span>
						)}
					</Show>
					<HarnessPicker session={kit.main} class="ml-auto" />
					<button
						type="button"
						class="rounded border border-[var(--gv-border)] px-1.5 text-[11px] text-[var(--gv-muted)]"
						title="Narrow ⇄ wide (gA)"
						onClick={() => setMode((m) => (m === "wide" ? "compact" : "wide"))}
					>
						{mode() === "wide" ? "⇥ narrow" : "⇤ full chat"}
					</button>
				</header>

				{/* The tab the agent is writing: its history, while the tab shows in the main area. */}
				<Show when={kit.draftHere()}>
					{(d) => (
						<div class="shrink-0 border-b border-[var(--gv-border)] bg-[var(--gv-bg)] px-3 py-1.5">
							<DraftBar kit={kit} draft={d()} />
						</div>
					)}
				</Show>

				<div
					ref={(el) => {
						log = el;
						follow(el);
					}}
					tabindex={0}
					role="log"
					aria-label="Agent"
					onKeyDown={readerKeys}
					class={`flex-1 overflow-y-auto px-3 py-3 ${readerClass}`}
				>
					<Show
						when={mode() === "wide" || kit.main.items().length}
						fallback={
							<div class="flex flex-col gap-1.5 text-[12px]">
								<div class="mb-1 text-[11px] tracking-wide text-[var(--gv-muted)] uppercase">
									Try
								</div>
								<For each={SUGGEST}>
									{(q) => (
										<button
											type="button"
											class="rounded border border-[var(--gv-border)] bg-[var(--gv-bg)] px-2 py-1 text-left hover:border-[var(--gv-accent)]"
											onClick={() => send(q)}
										>
											{q}
										</button>
									)}
								</For>
							</div>
						}
					>
						<Transcript
							kit={kit}
							session={kit.main}
							compact={mode() !== "wide"}
							idPrefix="a-chat"
						/>
					</Show>
				</div>

				{/* The quick answer: compact, right above where it was asked. */}
				<Show when={quickQuestion()}>
					{(q) => (
						<div class="max-h-[45%] shrink-0 overflow-y-auto border-t border-[var(--gv-accent)] bg-[var(--gv-bg)] px-3 py-2">
							<div class="mb-1 flex items-center gap-2 text-[11px] text-[var(--gv-muted)]">
								<span class="text-[var(--gv-accent)]">quick</span>
								<span class="truncate">
									{q().kind === "user" ? q().text : ""}
								</span>
								<span class="ml-auto shrink-0">
									<kbd>gm</kbd> to chat · <kbd>Esc</kbd>
								</span>
							</div>
							<Show
								when={quickAnswer()}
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
											id={`a-quick/${a().id}`}
											class={`gv-proto-rich-compact ${a().streaming.get() ? "gv-proto-caret" : ""}`}
										/>
										<Cites cites={a().cites.get()} onJump={kit.jump} />
									</>
								)}
							</Show>
						</div>
					)}
				</Show>

				<div class="shrink-0 border-t border-[var(--gv-border)] p-2">
					<ContextChips
						doc={kit.doc()}
						tab={kit.tab()}
						block={withBlock() ? kit.block() : undefined}
						class="mb-1.5"
					/>
					<textarea
						ref={(el) => (composer = el)}
						rows={mode() === "wide" ? 3 : 2}
						value={draft()}
						class="block w-full resize-none rounded-md border border-[var(--gv-border)] bg-[var(--gv-bg)] px-2 py-1.5 text-[13px] text-[var(--gv-fg)] outline-none focus:border-[var(--gv-accent)]"
						placeholder={
							mode() === "wide"
								? "Message the agent… (ask for a tab, a diagram, a table)"
								: kit.draftHere()
									? "Ask about this tab, or for a change to it… (↵)"
									: "Quick question about the PR or the cursor… (↵)"
						}
						onInput={(e) => setDraft(e.currentTarget.value)}
						onKeyDown={(ev) => {
							if (ev.key === "Escape") {
								ev.preventDefault();
								composer?.blur();
							} else if (ev.key === "Enter" && !ev.shiftKey) {
								ev.preventDefault();
								send();
							} else if (ev.key === "Tab" && ev.shiftKey) {
								ev.preventDefault();
								setWithBlock((on) => !on);
							}
						}}
					/>
					<div class="mt-1 flex gap-3 text-[11px] text-[var(--gv-muted)]">
						<span>↵ {mode() === "wide" ? "send" : "ask"}</span>
						<span>
							⇧⇥ {withBlock() ? "without" : "with"} the cursor's block
						</span>
						<span class="ml-auto">
							gA {mode() === "wide" ? "hide" : "full chat"} · Esc back
						</span>
					</div>
				</div>
			</aside>
		</Show>
	);
}
