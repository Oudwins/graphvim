// PROTOTYPE variant B, "Chat as a tab". The full chat is a tab of the
// review itself ("Chat", after the document's tabs, gt / ⌘n like any): each
// exchange is a section block of the document, rendered by the review's own
// block views, so j/k, folds, ]] and search work in it. Quick questions use
// a popover anchored to the cursor (ga), answered in place; Esc dismisses,
// gm sends the exchange on into the Chat tab. Tabs the agent writes appear
// as draft tabs in the tab bar until kept.
import type { Block, Tab } from "@graphvim/protocol";
import type { Engine } from "@graphvim/vim";
import { For, Show } from "@solidjs/web";
import { createEffect, createSignal, onCleanup } from "solid-js";
import { showTab } from "./authoring.ts";
import type { Item } from "./fake-session.ts";
import {
	answerBlocks,
	Cites,
	ContextChips,
	DraftBar,
	HarnessPicker,
	RichBlocks,
	useAgentKit,
} from "./kit.tsx";
import type { Overlay } from "./overlay.ts";
import { bindKeys } from "./pr-context.tsx";
import { SUGGEST } from "./VariantA.tsx";

const CHAT = "agent-chat";

// The chat as document blocks: one section per question, its answer
// inside (text, rich blocks, cited lines as an excerpt, the tool calls and
// requests as short prose).
function chatBlocks(items: readonly Item[]): Block[] {
	const out: Block[] = [];
	let section: { id: string; title: string; blocks: Block[] } | undefined;
	const add = (b: Block) => {
		if (!section) {
			section = { id: "x-start", title: "Agent", blocks: [] };
			out.push({ ...section, type: "section" });
		}
		section.blocks.push(b);
	};
	for (const item of items) {
		switch (item.kind) {
			case "user": {
				section = {
					id: `x-${item.id}`,
					title: `You: ${item.text}`,
					blocks: [],
				};
				out.push({ type: "section", ...section });
				if (item.context?.block)
					section.blocks.push({
						id: `${item.id}-ctx`,
						type: "prose",
						markdown: `_about ${item.context.block}_`,
					});
				break;
			}
			case "assistant": {
				const blocks = answerBlocks(item);
				const first = blocks[0];
				if (first?.type === "prose" && item.streaming.get())
					blocks[0] = { ...first, markdown: `${first.markdown} ▍` };
				for (const b of blocks) add(b);
				const cites = item.cites.get();
				if (cites.length)
					add({
						id: `${item.id}-cites`,
						type: "excerpt",
						caption: `Cited: ${cites.map((c) => `\`${c.path.split("/").pop()}:${c.line}\` ${c.note}`).join("; ")} (go jumps to the diff)`,
						code: cites.map((c) => ({ hunk: c.hunk, lines: [c.line, c.line] })),
					});
				break;
			}
			case "tool": {
				// A run of tool calls is one line.
				const line = `${item.status.get() === "running" ? "◌" : "✓"} ${item.title} \`${item.target.split("/").pop()}\``;
				const last = section?.blocks.at(-1);
				if (last?.type === "prose" && last.id.endsWith("-t"))
					section?.blocks.splice(-1, 1, {
						...last,
						markdown: `${last.markdown.slice(0, -1)} · ${line}_`,
					});
				else add({ id: `${item.id}-t`, type: "prose", markdown: `_${line}_` });
				break;
			}
			case "approval":
				add({
					id: `${item.id}-a`,
					type: "prose",
					markdown:
						item.state.get() === "pending"
							? `**Waiting for approval:** ${item.plan ? "the plan" : `run \`${item.command}\``}. \`gy\` approve, \`gn\` deny.`
							: `_${item.plan ? "Plan" : `\`${item.command}\``}: ${item.state.get()}_`,
				});
				break;
			case "note":
				add({
					id: `${item.id}-n`,
					type: "prose",
					markdown:
						item.tone === "error"
							? `**Error:** ${item.text} \`gr\` retries.`
							: `_${item.tone === "interrupted" ? "stopped" : item.text}_`,
				});
				break;
			case "input":
				add({
					id: `${item.id}-q`,
					type: "prose",
					markdown: `**The agent asks:** ${item.question} ${item.options.map((o, i) => `\`g${i + 1}\` ${o}`).join(", ")}`,
				});
				break;
			case "plan":
				add({
					id: `${item.id}-p`,
					type: "prose",
					markdown: item.steps
						.map((s) => `- ${s.status.get() === "done" ? "✓" : "·"} ${s.text}`)
						.join("\n"),
				});
				break;
		}
	}
	return out;
}

export function VariantB(props: { engine: Engine; overlay: Overlay }) {
	const engine = props.engine;
	const kit = useAgentKit({
		engine,
		overlay: props.overlay,
		label: (d) =>
			d.kept
				? d.title
				: `${d.title} · draft${d.versions.length > 1 ? ` v${d.at + 1}` : ""}`,
	});
	const [popover, setPopover] = createSignal<{
		x: number;
		y: number;
		width: number;
	}>();
	const [line, setLine] = createSignal("");
	const [chatLine, setChatLine] = createSignal("");
	const onChat = () => kit.shown() === CHAT;
	let ask: HTMLInputElement | undefined;
	let composer: HTMLInputElement | undefined;
	let back = "";

	// The Chat tab follows the chat (a little behind the stream).
	let pending: ReturnType<typeof setTimeout> | undefined;
	createEffect(
		() => chatBlocks(kit.main.items()),
		(blocks) => {
			clearTimeout(pending);
			pending = setTimeout(() => {
				const tab: Tab = {
					id: CHAT,
					title: ["running", "approval", "input"].includes(kit.main.status())
						? "Chat ●"
						: "Chat",
					blocks: blocks.length
						? blocks
						: [
								{
									id: "hello",
									type: "prose",
									markdown: `Ask the agent anything about this PR here (**i** to type), or ask quickly anywhere with **ga**. Try:\n${SUGGEST.map((q) => `- ${q}`).join("\n")}`,
								},
							],
				};
				props.overlay.setTabs("chat", [tab]);
			}, 120);
		},
	);
	onCleanup(() => clearTimeout(pending));
	// The composer or the draft bar at the foot: the page ends above it.
	const root = document.documentElement;
	createEffect(
		() => onChat() || Boolean(kit.draftHere()),
		(foot) => {
			root.classList.toggle("gv-proto-b-foot", foot);
		},
	);
	onCleanup(() => root.classList.remove("gv-proto-b-foot"));

	// The newest question's section head: where reading starts.
	const toLatest = () =>
		requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				// Questions' own heads only (agent-chat/x-<id>), not the sections
				// inside an answer.
				const heads = [
					...document.querySelectorAll(
						`[data-vim-key^="${CHAT}/x-"][data-vim-stop="section-head"]`,
					),
				].filter((el) =>
					/^agent-chat\/x-[^/]+$/.test(el.getAttribute("data-vim-key") ?? ""),
				);
				const last = heads.at(-1);
				if (last instanceof HTMLElement) {
					engine.setCursor(last, { scroll: false });
					last.scrollIntoView({ block: "start" });
				}
			}),
		);
	const openChat = () => {
		back = kit.shown() ?? back;
		showTab(CHAT, kit.tabs);
		toLatest();
	};
	// A new question in the Chat tab is brought to the top as it lands.
	createEffect(
		() => kit.main.items().filter((i) => i.kind === "user").length,
		(n) => {
			if (n && onChat()) setTimeout(toLatest, 200);
		},
	);
	// The quick popover sits under the cursor's row.
	// The quick popover sits to the right of the cursor's row, level with
	// it, so the code asked about stays in view; it follows the cursor (a
	// cited line jumped to with go).
	const place = () => {
		const r = engine.cursor()?.el.getBoundingClientRect();
		const width = Math.min(500, Math.round(window.innerWidth * 0.36));
		setPopover({
			x: Math.max(8, window.innerWidth - width - 24),
			width,
			y: Math.max(72, Math.min((r?.top ?? 120) - 8, window.innerHeight - 360)),
		});
	};
	onCleanup(
		engine.on("cursor", () => {
			if (popover()) queueMicrotask(place);
		}),
	);
	const onMove = () => {
		if (popover()) place();
	};
	window.addEventListener("scroll", onMove, { passive: true });
	window.addEventListener("resize", onMove);
	onCleanup(() => {
		window.removeEventListener("scroll", onMove);
		window.removeEventListener("resize", onMove);
	});
	const openAsk = () => {
		place();
		kit.dismiss();
		setLine("");
		requestAnimationFrame(() => ask?.focus());
	};
	const closeAsk = () => {
		setPopover(undefined);
		kit.dismiss();
	};
	const promote = () => {
		if (!kit.promote()) return engine.flash("No quick answer to send on");
		setPopover(undefined);
		openChat();
	};
	// The answer under the cursor in the Chat tab (any of its blocks, or its
	// question's section), else the last one.
	const pinHere = () => {
		const key =
			engine
				.cursor()
				?.el.closest("[data-vim-key]")
				?.getAttribute("data-vim-key") ?? "";
		const items = kit.main.items();
		const parts = key.startsWith(`${CHAT}/`) ? key.split("/").slice(1) : [];
		const own = parts
			.map((p) => p.match(/^(m\d+)-/)?.[1])
			.find((id) => id && items.some((i) => i.id === id));
		const section = parts[0]?.replace(/^x-/, "");
		const from = items.findIndex((i) => i.id === section);
		const target =
			items.find((i) => i.id === own) ??
			(from >= 0
				? items.slice(from).find((i) => i.kind === "assistant")
				: undefined) ??
			items.filter((i) => i.kind === "assistant").at(-1);
		if (target?.kind === "assistant") kit.pin(target);
		else engine.flash("No answer to pin");
	};

	bindKeys(engine, [
		{
			sequence: "ga",
			description:
				"Agent: quick question at the cursor (popover; in the Chat tab, type)",
			run: () => (onChat() ? composer?.focus() : openAsk()),
		},
		{
			sequence: "gA",
			description: "Agent: the Chat tab (again: back to where you were)",
			run: () => (onChat() && back ? showTab(back, kit.tabs) : openChat()),
		},
		{
			sequence: "gm",
			description: "Agent: send the quick answer on into the Chat tab",
			run: promote,
		},
		{
			sequence: "i",
			description: "Agent: Chat tab: type a message",
			run: () => composer?.focus(),
			when: onChat,
		},
		{
			sequence: "gP",
			description:
				"Agent: pin the answer under the cursor (or the last) as a tab",
			run: pinHere,
		},
		{
			sequence: "Escape",
			description: "Agent: close the quick popover",
			run: closeAsk,
			when: () =>
				Boolean(popover()) && !document.querySelector(".gv-help, .gv-palette"),
		},
	]);

	const answer = () =>
		kit
			.quick()
			?.items()
			.filter((i) => i.kind === "assistant")
			.at(-1);

	return (
		<>
			{/* The quick popover, under the row asked about. */}
			<Show when={popover()}>
				{(at) => (
					<div
						class="gv-proto fixed z-[4] rounded-md border border-[var(--gv-accent)] bg-[var(--gv-bg-raised)] p-2 text-[13px] text-[var(--gv-fg)] shadow-[0_8px_30px_rgb(0_0_0/0.35)]"
						style={{
							left: `${at().x}px`,
							top: `${at().y}px`,
							width: `${at().width}px`,
						}}
					>
						<ContextChips
							doc={kit.doc()}
							tab={kit.tab()}
							block={kit.block()}
							class="mb-1.5"
						/>
						<input
							ref={(el) => (ask = el)}
							value={line()}
							onInput={(e) => setLine(e.currentTarget.value)}
							class="block w-full rounded border border-[var(--gv-border)] bg-[var(--gv-bg)] px-2 py-1 text-[13px] text-[var(--gv-fg)] outline-none focus:border-[var(--gv-accent)]"
							placeholder="Ask about this… (↵ ask · ⌃↵ ask in the Chat tab · Esc)"
							onKeyDown={(ev) => {
								if (ev.key === "Escape") {
									ev.preventDefault();
									ev.stopPropagation();
									ev.currentTarget.blur();
									closeAsk();
								} else if (ev.key === "Enter") {
									ev.preventDefault();
									const text = line().trim();
									if (!text) return;
									ev.currentTarget.blur();
									if (ev.ctrlKey || ev.metaKey) {
										kit.main.send(text, kit.context());
										setPopover(undefined);
										openChat();
									} else {
										const where = kit.ask(text);
										// A tab or a rich answer: the conversation goes on in the Chat tab.
										if (where !== "quick") setPopover(undefined);
										if (where === "rich") openChat();
										else if (where === "tab")
											engine.flash(
												"Writing the tab; the conversation is in the Chat tab (gA)",
											);
									}
								}
							}}
						/>
						<Show when={answer()}>
							{(a) => (
								<div class="mt-2 max-h-[260px] overflow-y-auto">
									{/* What the answer is about, as asked (the chips follow the cursor). */}
									<Show
										when={
											kit
												.quick()
												?.items()
												.find((i) => i.kind === "user")?.context?.block
										}
									>
										{(about) => (
											<div class="mb-1 text-[11px] text-[var(--gv-muted)]">
												answer about {about()}
											</div>
										)}
									</Show>
									<RichBlocks
										overlay={kit.overlay}
										blocks={answerBlocks(a())}
										id={`b-quick/${a().id}`}
										class={`gv-proto-rich-compact ${a().streaming.get() ? "gv-proto-caret" : ""}`}
									/>
									<Cites cites={a().cites.get()} onJump={kit.jump} />
								</div>
							)}
						</Show>
						<Show when={kit.quick() && !answer()}>
							<div class="gv-proto-pulse mt-2 text-[12px] text-[var(--gv-muted)]">
								◌ looking…
							</div>
						</Show>
						<div class="mt-1.5 flex gap-3 text-[11px] text-[var(--gv-muted)]">
							<span>
								<kbd>go</kbd> jump to cited line
							</span>
							<span>
								<kbd>gm</kbd> on into the Chat tab
							</span>
							<span class="ml-auto">
								<kbd>Esc</kbd> close
							</span>
						</div>
					</div>
				)}
			</Show>

			{/* The Chat tab's composer, or the draft tab's history. */}
			<Show when={onChat()}>
				<div class="gv-proto fixed right-0 bottom-[26px] left-0 z-[3] border-t border-[var(--gv-accent)] bg-[var(--gv-bg-raised)] px-3 py-2">
					<div class="mx-auto flex max-w-[1100px] flex-col gap-1.5">
						<div class="flex items-center gap-2">
							<ContextChips doc={kit.doc()} tab="Chat" />
							<HarnessPicker session={kit.main} class="ml-auto" />
						</div>
						<input
							ref={(el) => (composer = el)}
							value={chatLine()}
							onInput={(e) => setChatLine(e.currentTarget.value)}
							class="block w-full rounded border border-[var(--gv-border)] bg-[var(--gv-bg)] px-2 py-1.5 text-[13px] text-[var(--gv-fg)] outline-none focus:border-[var(--gv-accent)]"
							placeholder="Message the agent (↵ send · Esc back to the page keys · gP pins an answer as a tab)"
							onKeyDown={(ev) => {
								if (ev.key === "Escape") {
									ev.preventDefault();
									ev.currentTarget.blur();
								} else if (ev.key === "Enter") {
									ev.preventDefault();
									const text = chatLine().trim();
									if (!text) return;
									kit.main.send(text, kit.context(false));
									setChatLine("");
								}
							}}
						/>
					</div>
				</div>
			</Show>
			<Show when={!onChat() && kit.draftHere()}>
				{(d) => (
					<div class="gv-proto fixed right-0 bottom-[26px] left-0 z-[3] border-t border-[var(--gv-pending)] bg-[var(--gv-bg-raised)] px-3 py-1.5">
						<DraftBar kit={kit} draft={d()} />
						<div class="mt-1 text-[11px] text-[var(--gv-muted)]">
							<Show
								when={kit.main
									.items()
									.filter((i) => i.kind === "assistant")
									.at(-1)}
								fallback={
									<>
										Changed blocks are marked. Ask for changes with{" "}
										<kbd>ga</kbd> here or in the Chat tab.
									</>
								}
							>
								{(a) => (
									<span class="flex gap-2">
										<span
											class={
												kit.main.status() === "running"
													? "gv-proto-pulse text-[var(--gv-accent)]"
													: ""
											}
										>
											agent{" "}
											{kit.main.status() === "running"
												? "working…"
												: kit.main.status()}
											:
										</span>
										<span class="truncate">
											{a().kind === "assistant"
												? a().text.get().replace(/[*`]/g, "").split("\n")[0]
												: ""}
										</span>
										<span class="ml-auto shrink-0">
											<kbd>ga</kbd> ask · <kbd>gA</kbd> the conversation
										</span>
									</span>
								)}
							</Show>
						</div>
					</div>
				)}
			</Show>
			<Show when={!onChat() && !popover()}>
				<div class="gv-proto fixed right-[120px] bottom-[2px] z-[2] font-[family-name:var(--gv-mono)] text-[11px] text-[var(--gv-muted)]">
					<For each={[kit.main.status()]}>
						{(st) => (
							<span class={st === "approval" ? "text-[var(--gv-pending)]" : ""}>
								agent: {st} · <kbd>ga</kbd> ask · <kbd>gA</kbd> chat
							</span>
						)}
					</For>
				</div>
			</Show>
		</>
	);
}
