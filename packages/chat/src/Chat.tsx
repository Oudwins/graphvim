import type { Block, ChatItem, Cite } from "@graphvim/protocol";
import {
	Blocks,
	cursorContext,
	type Host,
	Markdown,
	ReviewProvider,
	screenContext,
	visibleTabs,
} from "@graphvim/review";
import {
	type Binding,
	type Engine,
	keyFromEvent,
	parseSequence,
} from "@graphvim/vim";
import { For, Show } from "@solidjs/web";
import { createEffect, createMemo, createSignal, flush } from "solid-js";
import {
	type Attachment,
	type ChatHost,
	createChatBuffer,
	type Mode,
} from "./host.ts";
import { CHAT_BINDINGS, COMPOSER } from "./keys.ts";
import { Picker } from "./Picker.tsx";
import { busy, newest, type Turn } from "./reducer.ts";

const errorText = (err: unknown) =>
	err instanceof Error ? err.message : String(err);

// How long a stop shows before the agent's turn ends; then it works again.
const STOP_TIMEOUT = 10_000;

// The images a message may carry, as the daemon takes them.
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_IMAGE_BYTES = 5 << 20;
const MAX_IMAGES = 10;

const readImage = (file: Blob) =>
	new Promise<Attachment>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const url = String(reader.result);
			resolve({
				mimeType: file.type,
				data: url.slice(url.indexOf(",") + 1),
				url,
			});
		};
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(file);
	});

// The PR page's agent chat: a panel docked on the right (gc), or the whole
// page (gC), over the page's engine. `page` is the review's host: answers
// render with the review's own block views, and the PR's files, hunks and
// tabs are what @ mentions.
export function Chat(props: {
	host: ChatHost;
	page: Host;
	engine?: Engine;
	// The chat group's keys from the config file; absent: the defaults.
	bindings?: readonly Binding[];
}) {
	const { mode, setMode, draft, setDraft, attached, setAttached } =
		props.host.buffer ?? createChatBuffer();
	const [note, setNote] = createSignal("");
	// Images pasted or dropped whose bytes are still being read: a plain
	// count, as a signal's write shows only after the batch it is in.
	let reading = 0;
	let upload: HTMLInputElement | undefined;
	let composer: HTMLTextAreaElement | undefined;
	let log: HTMLDivElement | undefined;
	let aside: HTMLElement | undefined;
	const bindings = () => props.bindings ?? CHAT_BINDINGS;
	const view = () => props.host.view();
	// The agent then works through graphvim's tools alone.
	const failedCheckout = () => {
		const checkout = props.page.checkout?.();
		return checkout?.state === "failed" ? checkout : undefined;
	};
	// Messages sent that the chat's events have not brought yet, shown at
	// once as waiting or queued turns: the daemon's event for one carries its
	// id, and replaces it.
	const [sending, setSending] = createSignal<readonly Turn[]>([]);
	const turns = createMemo(() => {
		const ids = new Set(view().turns.map((turn) => turn.id));
		const own = sending().filter((turn) => !ids.has(turn.id));
		return [...view().turns, ...own].filter(
			(turn) => turn.status !== "removed",
		);
	});

	const focusComposer = () => requestAnimationFrame(() => composer?.focus());
	// Scrolls the log half its height for chat.scrollDown and chat.scrollUp,
	// and says whether the command was one of them.
	const scroll = (command: string) => {
		const step = { "chat.scrollDown": 1, "chat.scrollUp": -1 }[command];
		if (!step) return false;
		log?.scrollBy({ top: step * Math.round(log.clientHeight / 2) });
		return true;
	};
	const toPage = () => {
		composer?.blur();
		if (mode() === "full") setMode("panel");
	};
	const open = (next: Mode) => {
		setMode(next);
		if (next === "closed") return;
		focusComposer();
		props.host.warm().catch(() => {});
	};

	// The page makes room for the panel.
	createEffect(mode, (m) => {
		document.documentElement.classList.toggle("gv-chat-open", m === "panel");
		return () => document.documentElement.classList.remove("gv-chat-open");
	});

	// Tells the daemon what the page shows, for the agent's screen tool: a
	// moment after what can change it (scrolling, keys, clicks, the wheel,
	// the window's size, the chat opening or closing), when it changed. In
	// full screen the chat hides the page.
	createEffect(
		() => ({ engine: props.engine, mode: mode() }),
		({ engine, mode }) => {
			if (!engine) return;
			let last = "";
			let timer: ReturnType<typeof setTimeout> | undefined;
			const report = () => {
				clearTimeout(timer);
				timer = setTimeout(() => {
					const page =
						mode === "full"
							? {
									tab: engine.scope() || undefined,
									blocks: [],
									lines: [],
									graphs: [],
								}
							: screenContext(
									engine,
									aside?.getBoundingClientRect().left ?? innerWidth,
								);
					const screen = { ...page, chat: mode };
					const json = JSON.stringify(screen);
					if (json === last) return;
					last = json;
					props.host.screen(screen).catch(() => {});
				}, 300);
			};
			const events = ["scroll", "resize", "keyup", "pointerup", "wheel"];
			for (const name of events)
				window.addEventListener(name, report, { capture: true, passive: true });
			report();
			return () => {
				clearTimeout(timer);
				for (const name of events)
					window.removeEventListener(name, report, { capture: true });
			};
		},
	);
	// Full screen covers the page below its top bar, so its tabs stay in
	// sight. The page's keys are held back, but for the chat's and the
	// tabs', which leave full screen (a tab key, or a click on a tab, then
	// shows that tab); any other key typed outside the composer goes to
	// it, and Escape goes back to the page.
	const [top, setTop] = createSignal(0);
	createEffect(
		() => ({ full: mode() === "full", engine: props.engine }),
		({ full, engine }) => {
			if (!full || !engine) return;
			setTop(
				document.querySelector(".gv-top")?.getBoundingClientRect().bottom ?? 0,
			);
			engine.unmount();
			// Read at each key: a chat that comes back in full screen is here
			// before the page has the chat's keys.
			const heldKeys = () =>
				engine
					.keymap()
					.filter((b) =>
						/^(chat\.(open|full)|tab\.(next|prev|\d))$/.test(b.command),
					)
					.map((b) => ({
						command: b.command,
						tokens: parseSequence(b.sequence),
					}));
			let pending: string[] = [];
			const leave = (command: string) => {
				setMode(command === "chat.open" ? "closed" : "panel");
				composer?.blur();
				// The page's engine is mounted again by now.
				flush();
				if (command.startsWith("tab.")) engine.execute(command);
			};
			const onKey = (ev: KeyboardEvent) => {
				if (
					ev.target instanceof HTMLTextAreaElement ||
					(ev.target instanceof Element && ev.target.closest(".gv-model-menu"))
				)
					return;
				if (ev.target instanceof HTMLIFrameElement) return;
				if (["Shift", "Control", "Alt", "Meta"].includes(ev.key)) return;
				if (ev.key === "Escape") {
					ev.preventDefault();
					pending = [];
					return toPage();
				}
				const typed = [...pending, keyFromEvent(ev)];
				const same = (tokens: string[]) =>
					tokens.length === typed.length &&
					tokens.every((t, i) => t === typed[i]);
				const keys = heldKeys();
				const match = keys.find((k) => same(k.tokens));
				if (match) {
					ev.preventDefault();
					pending = [];
					return leave(match.command);
				}
				if (
					keys.some(
						(k) =>
							k.tokens.length > typed.length &&
							typed.every((t, i) => t === k.tokens[i]),
					)
				) {
					ev.preventDefault();
					pending = typed;
					return;
				}
				pending = [];
				const own = bindings().find((b) => b.sequence === typed.at(-1));
				if (own && scroll(own.command)) return ev.preventDefault();
				if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey)
					composer?.focus();
			};
			const onClick = (ev: MouseEvent) => {
				if (
					ev.target instanceof Element &&
					ev.target.closest(".gv-tabbar button")
				)
					setMode("panel");
			};
			window.addEventListener("keydown", onKey);
			window.addEventListener("click", onClick, true);
			return () => {
				window.removeEventListener("keydown", onKey);
				window.removeEventListener("click", onClick, true);
				engine.mount();
			};
		},
	);

	// The page's chat keys.
	let cite = -1;
	createEffect(
		() => ({ engine: props.engine, bindings: bindings() }),
		({ engine, bindings }) => {
			if (!engine) return;
			const commands: Record<string, () => void> = {
				"chat.open": () => open(mode() === "closed" ? "panel" : "closed"),
				"chat.full": () => open(mode() === "full" ? "panel" : "full"),
				"chat.focusRight": () => focusComposer(),
				"chat.jumpCite": () => {
					const cites = newest(view())?.cites ?? [];
					if (!cites.length)
						return engine.flash("The newest answer cites no line");
					cite = (cite + 1) % cites.length;
					const target = cites[cite];
					if (target) jump(engine, target);
				},
				"chat.pin": () => pin(engine),
			};
			const undo = Object.entries(commands).map(([id, run]) =>
				engine.defineCommand(id, run),
			);
			for (const binding of bindings) {
				if (COMPOSER.has(binding.command)) continue;
				undo.push(
					engine.bind(
						binding.command === "chat.focusRight"
							? { ...binding, when: () => mode() !== "closed" }
							: binding,
					),
				);
			}
			return () => {
				for (const fn of undo) fn();
			};
		},
	);

	// Moves the page's cursor to a cited line: on the tab shown, else on the
	// Review tab, which holds every hunk.
	const jump = (engine: Engine, target: Cite) => {
		const cited = (el: Element) =>
			el.getAttribute("data-path") === target.path &&
			Number(el.getAttribute("data-line")) === target.lines[0] &&
			(el.getAttribute("data-side") === "LEFT") === (target.side === "LEFT");
		const find = () => engine.stops().find((stop) => cited(stop.el));
		const at = `${target.path}:${target.lines[0]}`;
		// A folded file or hunk keeps its rows on the page, hidden: the folds
		// around the cited one open, the outermost first.
		const unfold = () => {
			const row = [
				...engine.root.querySelectorAll(
					".gv-tab:not([hidden]) [data-path][data-line]",
				),
			].find(cited);
			const folds: Element[] = [];
			for (
				let fold = row?.closest("[data-folded]");
				fold;
				fold = fold.parentElement?.closest("[data-folded]")
			)
				folds.unshift(fold);
			for (const fold of folds) {
				const head = fold.querySelector("[data-vim-stop]");
				if (!(head instanceof HTMLElement)) continue;
				engine.setCursor(head, { scroll: false });
				engine.execute("review.fold");
				flush();
				engine.rebuild();
			}
		};
		// Ctrl-o comes back to where the jump started, not to a fold it
		// opened on the way; a jump to another tab leaves nothing to come
		// back to, as the engine's jumps stay within a tab.
		const from = engine.cursor();
		const tab = engine.scope();
		const go = () => {
			if (!find()) unfold();
			const stop = find();
			if (!stop) return false;
			if (mode() === "full") setMode("panel");
			composer?.blur();
			if (from && from.el !== stop.el && engine.scope() === tab)
				engine.jumpPush(from);
			engine.setCursor(stop);
			stop.el.scrollIntoView({ block: "center" });
			engine.flash(at);
			return true;
		};
		if (go()) return;
		const review = visibleTabs(props.page.snapshot()).findIndex(
			(tab) => tab.id === "review",
		);
		if (review < 0 || review > 8 || engine.scope() === "review")
			return engine.flash(`${at} is not on the page`);
		engine.execute(`tab.${review + 1}`);
		flush();
		requestAnimationFrame(() => {
			engine.rebuild();
			if (!go()) engine.flash(`${at} is not on the page`);
		});
	};

	// The newest answer as a tab: its blocks, else its text as prose.
	const pin = (engine: Engine) => {
		const answer = newest(view());
		if (!answer) return engine.flash("No answer to pin yet");
		const prose: Block = { id: "", type: "prose", markdown: answer.text };
		// Ids were given per show call, so they may clash with each other or
		// with the document's: the tab's write gives new ones.
		const blocks = withoutIds(answer.blocks.length ? answer.blocks : [prose]);
		const title = answer.turn.text.trim().slice(0, 40) || "From the chat";
		engine.flash(`Pinned as the tab “${title}”`);
		props.host
			.pin({ id: `chat-${answer.turn.id}`, title, blocks })
			.catch((err: unknown) => engine.flash(`Not pinned: ${errorText(err)}`));
	};

	// Attaches the images among files, and says whether there were any.
	const attach = (files: readonly File[]) => {
		const images = files.filter((file) => file.type.startsWith("image/"));
		for (const file of images) {
			if (!IMAGE_TYPES.includes(file.type)) {
				setNote(`${file.name} is not a PNG, JPEG, GIF or WebP image`);
				continue;
			}
			if (file.size > MAX_IMAGE_BYTES) {
				setNote(`${file.name} is over 5 MB`);
				continue;
			}
			if (attached().length + reading >= MAX_IMAGES) {
				setNote(`A message carries at most ${MAX_IMAGES} images`);
				break;
			}
			reading++;
			readImage(file)
				.then(
					(image) => setAttached((all) => [...all, image]),
					(err: unknown) => setNote(errorText(err)),
				)
				.finally(() => reading--);
		}
		return images.length > 0;
	};

	const send = () => {
		const text = draft().trim();
		const images = attached();
		if (reading) return setNote("Wait for the images to load");
		if (images.length > MAX_IMAGES)
			return setNote(
				`A message carries at most ${MAX_IMAGES} images: remove ${images.length - MAX_IMAGES}`,
			);
		if (!text && !images.length) return;
		const context = props.engine ? cursorContext(props.engine) : {};
		const mentions = mentionsIn(text, candidates());
		if (mentions.length) context.mentions = mentions;
		setNote("");
		setDraft("");
		setMention(undefined);
		setAttached([]);
		pinned = true;
		toEnd();
		const id = crypto.randomUUID();
		const shown = new Set(view().turns.map((turn) => turn.id));
		setSending((all) => [
			...all.filter((turn) => !shown.has(turn.id)),
			{
				id,
				text,
				context,
				images: [],
				previews: images.map((image) => image.url),
				items: [],
				status: busy(view()) ? "queued" : "waiting",
				streaming: new Set(),
			},
		]);
		props.host
			.send({
				id,
				text,
				context,
				images: images.map(({ mimeType, data }) => ({ mimeType, data })),
			})
			.catch((err: unknown) => {
				setSending((all) => all.filter((turn) => turn.id !== id));
				// Above what was typed since.
				setDraft((typed) => [text, typed].filter(Boolean).join("\n\n"));
				setAttached((all) => [...images, ...all]);
				setNote(errorText(err));
			});
	};
	const refused = (err: unknown) => setNote(errorText(err));
	// Takes a queued message back into the composer, above what is typed
	// there. Its images are read first, so a failure leaves it queued.
	const edit = async (turn: Turn) => {
		const images = await Promise.all(
			turn.images.map(async (image) => {
				const res = await fetch(props.host.image(image.id));
				if (!res.ok) throw new Error("The message's images could not be read");
				return readImage(await res.blob());
			}),
		);
		await props.host.unqueue(turn.id);
		setDraft((text) => [turn.text, text].filter(Boolean).join("\n\n"));
		setAttached((all) => [...images, ...all]);
		focusComposer();
	};
	// A stop shows at once: the agent no longer works, until its turn ends,
	// or, refused or not ended in time, it works again (the note says why).
	// A plain signal, not an action, so waiting on the turn holds up nothing.
	const [stopping, setStopping] = createSignal(false);
	const working = () => busy(view()) && !stopping();
	createEffect(
		() => busy(view()),
		(on) => {
			if (!on) setStopping(false);
		},
	);
	let stopTimer: ReturnType<typeof setTimeout> | undefined;
	const stop = () => {
		setStopping(true);
		clearTimeout(stopTimer);
		stopTimer = setTimeout(() => setStopping(false), STOP_TIMEOUT);
		props.host.interrupt().catch((err: unknown) => {
			clearTimeout(stopTimer);
			setStopping(false);
			setNote(errorText(err));
		});
	};

	// @ mentions: the PR's files, hunks and tabs.
	const candidates = createMemo(() => {
		const snap = props.page.snapshot();
		return [
			...snap.files.map((f) => ({ name: f.path, hint: "file" })),
			...snap.hunks.map((h) => ({ name: h.id, hint: `${h.path} ${h.header}` })),
			...snap.tabs.map((t) => ({ name: t.id, hint: `tab ${t.title}` })),
		];
	});
	// / at the message's start: the agent's slash commands, skills among
	// them, which the harness runs only there.
	const commands = createMemo(() =>
		(view().chat.commands ?? []).map((c) => ({
			name: c.name,
			hint: c.description ?? "",
		})),
	);
	const [mention, setMention] = createSignal<{
		query: string;
		at: number;
		slash: boolean;
	}>();
	const [pick, setPick] = createSignal(0);
	const matches = createMemo(() => {
		const m = mention();
		if (!m) return [];
		const q = m.query.toLowerCase();
		const found = (m.slash ? commands() : candidates()).filter((c) =>
			c.name.toLowerCase().includes(q),
		);
		// Every command, scrolled, its names starting with what was typed
		// first, so Enter on a whole name picks it.
		if (!m.slash) return found.slice(0, 8);
		const rank = ({ name }: { name: string }) => {
			const n = name.toLowerCase();
			return n === q ? 0 : n.startsWith(q) ? 1 : 2;
		};
		return found.sort((a, b) => rank(a) - rank(b));
	});
	let popup: HTMLDivElement | undefined;
	const readMention = (el: HTMLTextAreaElement) => {
		const before = el.value.slice(0, el.selectionStart);
		const slash = /^\s*\/(\S*)$/.exec(before);
		const m = slash ?? /(^|\s)@([^\s@]*)$/.exec(before);
		const query = (slash ? m?.[1] : m?.[2]) ?? "";
		setMention(
			m
				? { query, at: before.length - query.length, slash: !!slash }
				: undefined,
		);
		setPick(0);
		if (popup) popup.scrollTop = 0;
	};
	const choose = (name: string) => {
		const m = mention();
		if (!m || !composer) return;
		const value = composer.value;
		const end = m.at + m.query.length;
		const next = `${value.slice(0, m.at)}${name} ${value.slice(end)}`;
		setDraft(next);
		composer.value = next;
		const caret = m.at + name.length + 1;
		composer.setSelectionRange(caret, caret);
		setMention(undefined);
	};

	const onKey = (ev: KeyboardEvent) => {
		const list = matches();
		if (list.length) {
			const step =
				ev.key === "ArrowDown" || (ev.ctrlKey && ev.key === "n")
					? 1
					: ev.key === "ArrowUp" || (ev.ctrlKey && ev.key === "p")
						? -1
						: 0;
			if (step) {
				ev.preventDefault();
				const next = (pick() + step + list.length) % list.length;
				popup?.children[next]?.scrollIntoView({ block: "nearest" });
				return setPick(next);
			}
			if (ev.key === "Tab" || ev.key === "Enter") {
				ev.preventDefault();
				const chosen = list[pick()];
				if (chosen) choose(chosen.name);
				return;
			}
			if (ev.key === "Escape") {
				ev.preventDefault();
				return setMention(undefined);
			}
		}
		if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
			ev.preventDefault();
			return send();
		}
		const key = keyFromEvent(ev);
		// The page's ⌘ keys (⌘ never types text) and its palette work from
		// the composer too: they leave it, and full screen, then act.
		const engine = props.engine;
		const page = engine
			?.keymap()
			.find(
				(b) =>
					b.sequence === key &&
					!b.command.startsWith("chat.") &&
					(key.startsWith("Meta-") || b.command === "ui.palette"),
			);
		if (engine && page) {
			ev.preventDefault();
			toPage();
			flush();
			return engine.execute(page.command);
		}
		const binding = bindings().find(
			(b) => COMPOSER.has(b.command) && b.sequence === key,
		);
		if (!binding) return;
		if (binding.command === "chat.stop") {
			if (!working()) return;
			ev.preventDefault();
			return void stop();
		}
		ev.preventDefault();
		if (!scroll(binding.command)) toPage();
	};

	const key = (command: string) =>
		bindings().find((b) => b.command === command)?.sequence ?? "";

	// The log opens at its end and stays there while what it shows grows
	// (streamed output, answers rendering late, the panel's width). Only
	// scrolling up leaves the end, since growth alone never moves the log up;
	// scrolling back near the end, or sending, follows again.
	let pinned = true;
	let above = 0;
	const toEnd = () => {
		if (log) log.scrollTop = log.scrollHeight;
	};
	const follow = new ResizeObserver(() => {
		if (pinned) toEnd();
	});

	// Answers render with the review's views; the excerpts they show bring
	// their lines along.
	const sources = createMemo(() =>
		Object.assign(
			{},
			...view().turns.flatMap((t) => t.items.map((i) => i.sources ?? {})),
		),
	);
	const blockHost: Host = {
		...props.page,
		snapshot: () => {
			const snap = props.page.snapshot();
			return { ...snap, sources: { ...snap.sources, ...sources() } };
		},
	};

	return (
		<Show when={mode() !== "closed"}>
			<aside
				ref={(el) => {
					aside = el;
				}}
				class="gv-chat"
				data-mode={mode()}
				aria-label="Agent chat"
				style={mode() === "full" ? { top: `${top()}px` } : undefined}
			>
				<header class="gv-chat-head">
					<Show when={working()}>
						<span class="gv-chat-working">● working</span>
					</Show>
					<Show when={props.host.connection() !== "live"}>
						<span class="gv-chat-offline">○ {props.host.connection()}</span>
					</Show>
					<span class="gv-chat-tools">
						<button
							type="button"
							title={`Full screen (${key("chat.full")})`}
							onClick={() => open(mode() === "full" ? "panel" : "full")}
						>
							{mode() === "full" ? "⇥" : "⤢"}
						</button>
						<button
							type="button"
							aria-label="Close"
							title={`Close (${key("chat.open")})`}
							onClick={() => setMode("closed")}
						>
							×
						</button>
					</span>
				</header>
				<ReviewProvider host={blockHost}>
					<div
						class="gv-chat-log"
						role="log"
						ref={(el) => {
							log = el;
						}}
						onScroll={(ev) => {
							const el = ev.currentTarget;
							if (el.scrollHeight - el.clientHeight - el.scrollTop <= 40)
								pinned = true;
							else if (el.scrollTop < above) pinned = false;
							above = el.scrollTop;
						}}
					>
						<div
							ref={(el) => {
								pinned = true;
								follow.disconnect();
								follow.observe(el);
							}}
						>
							<Show
								when={turns().length}
								fallback={
									<p class="gv-chat-empty">
										Ask about the PR or the line under the cursor, ask for a tab
										of the review, or for a diagram. Enter sends,{" "}
										{key("chat.leave")} goes back to the page.
									</p>
								}
							>
								<For each={turns()}>
									{(turn) => (
										<TurnView
											turn={turn}
											image={props.host.image}
											onCite={(c) => props.engine && jump(props.engine, c)}
											onSendNow={() =>
												props.host.sendNow(turn.id).catch(refused)
											}
											onEdit={() => edit(turn).catch(refused)}
											onRemove={() =>
												props.host.unqueue(turn.id).catch(refused)
											}
										/>
									)}
								</For>
							</Show>
							<Show when={failedCheckout()}>
								{(checkout) => (
									<p class="gv-chat-note">
										No checkout of this PR ({checkout().error}): the agent reads
										it through graphvim's tools only.
									</p>
								)}
							</Show>
						</div>
					</div>
				</ReviewProvider>
				<div class="gv-chat-compose">
					<Show when={matches().length}>
						<div
							class="gv-chat-mentions"
							ref={(el) => {
								popup = el;
							}}
						>
							<For each={matches()}>
								{(c, i) => (
									<button
										type="button"
										tabindex={-1}
										aria-current={i() === pick() ? "true" : undefined}
										onMouseDown={(ev) => {
											ev.preventDefault();
											choose(c.name);
										}}
									>
										<span>{mention()?.slash ? `/${c.name}` : c.name}</span>
										<small>{c.hint}</small>
									</button>
								)}
							</For>
						</div>
					</Show>
					<Show when={attached().length}>
						<div class="gv-chat-attached">
							<For each={attached()}>
								{(image, i) => (
									<span>
										<img src={image.url} alt={`Attachment ${i() + 1}`} />
										<button
											type="button"
											aria-label={`Remove image ${i() + 1}`}
											title="Remove"
											onClick={() =>
												setAttached((all) => all.filter((a) => a !== image))
											}
										>
											×
										</button>
									</span>
								)}
							</For>
						</div>
					</Show>
					<textarea
						class="gv-chat-input"
						rows={2}
						placeholder="Ask about this PR…"
						aria-label="Ask about this PR"
						title={`@ mentions a file, hunk or tab · / at the start runs a command or skill · Paste or drop images · Enter sends · Shift-Enter adds a line · ${key("chat.leave")} returns to the page`}
						value={draft()}
						ref={(el) => {
							composer = el;
						}}
						onInput={(ev) => {
							setDraft(ev.currentTarget.value);
							readMention(ev.currentTarget);
						}}
						onKeyDown={onKey}
						onDragOver={(ev) => {
							if (ev.dataTransfer?.types.includes("Files")) ev.preventDefault();
						}}
						onDrop={(ev) => {
							if (attach([...(ev.dataTransfer?.files ?? [])])) {
								ev.preventDefault();
								composer?.focus();
							}
						}}
						onPaste={(ev) => {
							if (attach([...(ev.clipboardData?.files ?? [])]))
								ev.preventDefault();
						}}
						onBlur={() => setMention(undefined)}
					/>
					<div class="gv-chat-actions">
						<input
							hidden
							type="file"
							multiple
							accept={IMAGE_TYPES.join(",")}
							ref={(el) => {
								upload = el;
							}}
							onChange={(ev) => {
								attach([...(ev.currentTarget.files ?? [])]);
								ev.currentTarget.value = "";
								focusComposer();
							}}
						/>
						<button
							type="button"
							aria-label="Attach images"
							title="Attach images"
							onClick={() => upload?.click()}
						>
							<svg aria-hidden="true" viewBox="0 0 24 24">
								<path d="m20 12-8.5 8.5a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 1 1-2.8-2.8l8.2-8.2" />
							</svg>
						</button>
						<Picker
							host={props.host}
							focusComposer={focusComposer}
							onError={setNote}
						/>
						<Show when={working()}>
							<button
								type="button"
								class="gv-chat-stop"
								aria-label="Stop"
								title={`Stop (${key("chat.stop")})`}
								onClick={stop}
							>
								■
							</button>
						</Show>
						<button
							type="button"
							class="gv-chat-send"
							aria-label="Send"
							title="Send (Enter)"
							disabled={!draft().trim() && !attached().length}
							onClick={() => {
								send();
								focusComposer();
							}}
						>
							<svg aria-hidden="true" viewBox="0 0 24 24">
								<path d="M12 20V4m-7 7 7-7 7 7" />
							</svg>
						</button>
					</div>
					<Show when={note()}>
						<output class="gv-chat-error">{note()}</output>
					</Show>
				</div>
			</aside>
		</Show>
	);
}

function TurnView(props: {
	turn: Turn;
	image: (id: string) => string;
	onCite: (cite: Cite) => void;
	onSendNow: () => void;
	onEdit: () => void;
	onRemove: () => void;
}) {
	const images = () =>
		props.turn.previews ??
		props.turn.images.map((image) => props.image(image.id));
	return (
		<section class="gv-chat-turn" data-status={props.turn.status}>
			<div class="gv-chat-you">
				<Show when={images().length}>
					<div class="gv-chat-images">
						<For each={images()}>
							{(src, i) => (
								<a href={src} target="_blank" rel="noreferrer">
									<img src={src} alt={`Sent ${i() + 1}`} />
								</a>
							)}
						</For>
					</div>
				</Show>
				{props.turn.text}
			</div>
			<Show when={props.turn.status === "queued" && props.turn.sent}>
				<div class="gv-chat-queued">
					<time>
						{new Date(props.turn.sent ?? 0).toLocaleTimeString([], {
							hour: "2-digit",
							minute: "2-digit",
							hourCycle: "h23",
						})}
					</time>
					<button
						type="button"
						title="Stop the running turn and send this now"
						onClick={() => props.onSendNow()}
					>
						<svg aria-hidden="true" viewBox="0 0 24 24">
							<path d="M12 20V4m-7 7 7-7 7 7" />
						</svg>
						Send now
					</button>
					<button
						type="button"
						aria-label="Edit"
						title="Edit in the composer"
						onClick={() => props.onEdit()}
					>
						<svg aria-hidden="true" viewBox="0 0 24 24">
							<path d="m4 20 1-4.5L16.3 4.2a2.1 2.1 0 0 1 3 0l.5.5a2.1 2.1 0 0 1 0 3L8.5 19zM14 6.5l3.5 3.5" />
						</svg>
					</button>
					<button
						type="button"
						aria-label="Remove"
						title="Remove"
						onClick={() => props.onRemove()}
					>
						<svg aria-hidden="true" viewBox="0 0 24 24">
							<path d="m5 5 14 14M19 5 5 19" />
						</svg>
					</button>
				</div>
			</Show>
			<Show when={props.turn.duration}>
				{(seconds) => (
					<div class="gv-chat-duration">
						Worked for{" "}
						{seconds() >= 60 ? `${Math.floor(seconds() / 60)}m ` : ""}
						{seconds() % 60}s
					</div>
				)}
			</Show>
			<For each={props.turn.items}>
				{(item) => (
					<ItemView
						item={item}
						streaming={props.turn.streaming.has(item.id)}
						turn={props.turn.id}
						onCite={props.onCite}
					/>
				)}
			</For>
			<Show when={props.turn.status === "waiting"}>
				<div class="gv-chat-wait">◌ …</div>
			</Show>
			<Show when={props.turn.status === "failed"}>
				<div class="gv-chat-failed">
					{props.turn.error || "The agent failed."} Send again to retry.
				</div>
			</Show>
			<Show when={props.turn.status === "interrupted"}>
				<div class="gv-chat-stopped">stopped</div>
			</Show>
		</section>
	);
}

function ItemView(props: {
	item: ChatItem;
	streaming: boolean;
	turn: string;
	onCite: (cite: Cite) => void;
}) {
	const item = () => props.item;
	return (
		<>
			<Show when={item().kind === "text"}>
				<Show
					when={!props.streaming}
					fallback={<div class="gv-chat-text is-streaming">{item().text}</div>}
				>
					<Markdown
						text={item().text ?? ""}
						rows={false}
						class="gv-chat-text"
					/>
				</Show>
			</Show>
			<Show when={item().kind === "reasoning"}>
				<details class="gv-chat-reasoning">
					<summary>Thinking</summary>
					<div>{item().text}</div>
				</details>
			</Show>
			<Show when={item().kind === "tool"}>
				<details class="gv-chat-tool" data-status={item().status}>
					<summary>
						<span title={toolTitle(item())}>{toolTitle(item())}</span>
						<Show when={item().status === "failed"}> · failed</Show>
						<Show
							when={
								item().status === "in_progress" || item().status === "pending"
							}
						>
							{" "}
							…
						</Show>
					</summary>
					<Show when={item().input}>
						<pre>{item().input}</pre>
					</Show>
					<Show when={item().output}>
						<pre>{item().output}</pre>
					</Show>
				</details>
			</Show>
			<Show when={item().kind === "plan"}>
				<ul class="gv-chat-plan">
					<For each={item().steps ?? []}>
						{(step) => (
							<li data-status={step.status}>
								{step.status === "completed" ? "☑" : "☐"} {step.content}
							</li>
						)}
					</For>
				</ul>
			</Show>
			<Show when={item().kind === "blocks"}>
				<div class="gv-chat-blocks">
					<Blocks
						blocks={item().blocks ?? []}
						id={`chat/${props.turn}/${item().id}`}
					/>
				</div>
			</Show>
			<Show when={item().kind === "cite"}>
				<div class="gv-chat-cites">
					<For each={item().refs ?? []}>
						{(cite) => (
							<button
								type="button"
								title={cite.path}
								onClick={() => props.onCite(cite)}
							>
								{cite.path.split("/").at(-1)}:{cite.lines[0]}
								{cite.lines[1] !== cite.lines[0] ? `-${cite.lines[1]}` : ""} ↗
							</button>
						)}
					</For>
				</div>
			</Show>
		</>
	);
}

// The candidates the text mentions, as @name.
export const mentionsIn = (
	text: string,
	candidates: readonly { name: string }[],
) => {
	const names = new Set(candidates.map((c) => c.name));
	return [
		...new Set(
			[...text.matchAll(/(?:^|\s)@([^\s@]+)/g)].map((m) => m[1] ?? ""),
		),
	].filter((name) => names.has(name));
};

// A tool call's title as the harness gave it, with an MCP tool's
// mcp__server__tool name written as "server tool".
const toolTitle = (item: ChatItem) =>
	(item.title || item.tool || "").replace(/^mcp__([^_]+)__/, "$1 ");

// Copies of blocks with every id cleared, nested ones too.
const withoutIds = (blocks: readonly Block[]): Block[] =>
	blocks.map((block) =>
		block.type === "section"
			? { ...block, id: "", blocks: withoutIds(block.blocks) }
			: { ...block, id: "" },
	);
