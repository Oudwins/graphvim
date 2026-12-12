import { registerGraphCommands } from "@graphvim/graph";
import type { OutboxEntry, Tab } from "@graphvim/protocol";
import {
	Help,
	KeysError,
	keysOf,
	Palette,
	Prompt,
	Statusline,
	Tooltip,
} from "@graphvim/ui";
import { createEngine, type Engine } from "@graphvim/vim";
import { For, type JSX, Show } from "@solidjs/web";
import {
	createEffect,
	createMemo,
	createSignal,
	flush,
	onSettled,
	untrack,
} from "solid-js";
import { blockViews } from "./blocks/index.ts";
import { Blocks } from "./blocks/list.tsx";
import {
	createReviewState,
	ReviewContext,
	type ReviewState,
	useReview,
} from "./context.ts";
import type { Host, Mutations } from "./host.ts";
import { errorText, lineAt, registerReviewCommands } from "./keys.ts";
import { describeWrite } from "./outbox.ts";
import { StackLine } from "./stack.tsx";
import { changedBlocks, hasNode, progress } from "./state.ts";
import { prState, Signals, StatePill, viewerReviewer } from "./status.tsx";
import { CommentEditor } from "./threads/Editor.tsx";
import { pendingCount, prChanged } from "./threads/logic.ts";

const listen = (
	el: HTMLElement,
	type: "click",
	fn: (ev: MouseEvent) => void,
) => {
	el.addEventListener(type, fn);
	return () => el.removeEventListener(type, fn);
};

// The daemon's checkout of the PR, in the status line; "none" is not shown.
const shownCheckout = (host: Host) => {
	const checkout = host.checkout?.();
	return checkout?.state === "none" ? undefined : checkout;
};

const checkoutLabels = {
	none: "",
	queued: "◌ checkout queued",
	cloning: "◌ cloning",
	fetching: "◌ fetching",
	ready: "✓ checkout",
	failed: "✕ no checkout",
	removed: "○ checkout removed",
};

// The review surface for one PR: header, tabs, the active tab's blocks,
// status line, command line, palette and help, driven by the vim engine.
// `onEngine` gets the engine once it is mounted, for keys and commands of a
// caller's own (the agent chat); what it returns runs on unmount.
export function Review(props: {
	host: Host;
	onEngine?: (engine: Engine) => (() => void) | undefined;
}) {
	return (
		<ReviewProvider host={props.host}>
			<Surface onEngine={props.onEngine} />
		</ReviewProvider>
	);
}

// The shared state alone, for rendering blocks or primitives outside the
// whole surface (stories, tests).
export function ReviewProvider(props: { host: Host; children: JSX.Element }) {
	const review = createReviewState(props.host, blockViews);
	return <ReviewContext value={review}>{props.children}</ReviewContext>;
}

function Surface(props: {
	onEngine?: (engine: Engine) => (() => void) | undefined;
}) {
	const review = useReview();
	const host = review.host;
	const [help, setHelp] = createSignal(false);
	const [palette, setPalette] = createSignal(false);
	let main: HTMLElement | undefined;

	const engine = createEngine({
		get root() {
			return main ?? document.body;
		},
		// The vim package's defaults, or the config file's keys for them.
		bindings: host.keys?.groups.vim,
		persistence: {
			readCursor: (scope) => host.storage.get("cursors")?.[scope] ?? null,
			writeCursor: (scope, key) =>
				host.storage.set("cursors", {
					...host.storage.get("cursors"),
					[scope]: key,
				}),
		},
	});
	review.attach(engine);

	const { tabs, activeIndex } = review;
	const active = () => tabs()[activeIndex()];
	// Every tab of this document the page has shown stays rendered, hidden
	// while another is shown, so going back to it renders and highlights
	// nothing again; the others are rendered hidden once the page is idle
	// (see `prerender`). A new document starts again from the tab shown.
	const [idle, setIdle] = createSignal<readonly Tab[]>([]);
	const shown = createMemo((seen?: ReadonlySet<Tab>) => {
		const current = new Set(
			[...(seen ?? []), ...idle()].filter((t) => tabs().includes(t)),
		);
		const tab = active();
		if (tab) current.add(tab);
		return current;
	});
	// Half a second after the page settles, the tabs not shown yet are
	// rendered hidden, so showing one for the first time renders nothing
	// either.
	let pending: ReturnType<typeof setTimeout> | undefined;
	const prerender = () => {
		clearTimeout(pending);
		pending = setTimeout(() => setIdle(tabs()), 500);
	};
	// Each tab's scroll position, kept when another is shown.
	const scrolls = new Map<string, number>();

	// The row the cursor was last on, to come back to when its row is gone or
	// hidden.
	let last = { key: "", index: 0 };
	const restore = (key: string, index: number) => {
		const stops = engine.stops();
		const rows = [...engine.root.querySelectorAll("[data-vim-key]")];
		// Keys nest with "/" (a comment's rows inside its thread inside its
		// line), so a row that went away gives way to its parent.
		for (let k = key; k; k = k.slice(0, Math.max(0, k.lastIndexOf("/")))) {
			const match = stops.find((stop) => stop.key === k);
			if (match) return engine.setCursor(match, { scroll: false });
			// A row still on the page but hidden gives way to the last row
			// shown above it: the head of the fold that hides it. Focus inside
			// what is hidden (an open editor) is let go, so keys come back to
			// the page; not every browser does that by itself.
			const row = rows.find((el) => el.getAttribute("data-vim-key") === k);
			const above =
				row &&
				stops
					.filter(
						(stop) =>
							stop.el.compareDocumentPosition(row) &
							Node.DOCUMENT_POSITION_FOLLOWING,
					)
					.at(-1);
			if (above) {
				const focused = document.activeElement;
				if (
					focused instanceof HTMLElement &&
					row.closest("[hidden]")?.contains(focused)
				)
					focused.blur();
				return engine.setCursor(above, { scroll: false });
			}
		}
		const near = stops[Math.min(index, stops.length - 1)];
		if (near) engine.setCursor(near, { scroll: false });
	};
	const rebuild = () => {
		const { key, index } = last;
		engine.rebuild();
		restore(key, index);
	};

	// Until the user moves, the row the cursor belongs on: the tab's stored
	// row, or its first one (null). Markdown, highlighting and graph layouts
	// render after the tab opens, so either can come late.
	let wanted: { key: string | null } | null = null;
	const enterTab = () => {
		const scope = active()?.id ?? "";
		engine.clearVisual();
		engine.setScope(scope);
		last = { key: "", index: 0 };
		engine.rebuild();
		engine.restoreCursor();
		wanted = { key: host.storage.get("cursors")?.[scope] ?? null };
		engine.cursor()?.el.scrollIntoView({ block: "center" });
		// The tab bar scrolls sideways: bring the shown tab's button into it.
		const button = main
			?.closest(".gv-review")
			?.querySelector(".gv-tabbar .is-active");
		const bar = button?.parentElement;
		if (button && bar) {
			const b = button.getBoundingClientRect();
			const r = bar.getBoundingClientRect();
			if (b.left < r.left) bar.scrollLeft -= r.left - b.left;
			else if (b.right > r.right) bar.scrollLeft += b.right - r.right;
		}
	};
	const showTab = (index: number) => {
		const tab = tabs()[index];
		if (!tab) return;
		const from = active()?.id;
		if (from) scrolls.set(from, window.scrollY);
		review.setTab(tab.id);
		review.closeEditor();
		if (!review.pinned()) review.closeInspector();
		flush();
		enterTab();
		const y = scrolls.get(tab.id);
		if (y !== undefined) window.scrollTo(0, y);
	};

	const commands = registerReviewCommands(engine, review, {
		tabs,
		activeTab: activeIndex,
		showTab,
		toggleHelp: () => setHelp((open) => !open),
		togglePalette: () => setPalette((open) => !open),
		closeOverlays: () => {
			const open = help() || palette();
			setHelp(false);
			setPalette(false);
			return open;
		},
		rebuild,
	});

	// The cursor row and the visual selection are marked for CSS, and every
	// row shows its distance from the cursor in the gutter, like Vim's
	// relativenumber, so counts like 5j can be read off it.
	let marked: Element[] = [];
	let renumbering = false;
	const renumber = () => {
		if (renumbering) return;
		renumbering = true;
		requestAnimationFrame(() => {
			renumbering = false;
			const at = engine.cursor()?.index ?? 0;
			for (const stop of engine.stops())
				stop.el.setAttribute("data-rel", String(Math.abs(stop.index - at)));
		});
	};
	const mark = () => {
		for (const el of marked) {
			el.removeAttribute("data-cursor");
			el.removeAttribute("data-visual");
		}
		const cursor = engine.cursor();
		const selection = engine.visualAnchor() ? engine.selection() : [];
		marked = [
			...selection.map((stop) => stop.el),
			...(cursor ? [cursor.el] : []),
		];
		for (const stop of selection) stop.el.setAttribute("data-visual", "");
		cursor?.el.setAttribute("data-cursor", "");
		if (cursor?.key) last = { key: cursor.key, index: cursor.index };
		renumber();
	};

	// The cursor's row can go or be hidden by many causes: a view replacing it
	// on its own (markdown arriving from the engine replaces its plain text),
	// a fold another browser tab closed, a new document. Whatever the cause, a
	// cursor whose row is no longer shown moves to what replaced it or to the
	// row shown above it (see `restore`), before the next key acts. One that
	// has not found its row yet (`wanted`) goes there once it renders.
	const watchCursor = () => {
		let frame = 0;
		const check = () => {
			frame = 0;
			const shown = engine.stops();
			const cursor = engine.cursor();
			const anchor = engine.visualAnchor();
			// A selection whose first row is no longer shown is dropped.
			if (anchor && !shown.includes(anchor)) engine.clearVisual();
			if (!cursor || !shown.includes(cursor)) rebuild();
			const key = wanted?.key;
			if (key === undefined) return;
			const stops = engine.stops();
			const stop = key === null ? stops[0] : stops.find((s) => s.key === key);
			if (!stop) return;
			// The first row can still change (a graph laid out above it).
			if (key !== null) wanted = null;
			if (stop !== engine.cursor())
				engine.setCursor(stop, { scroll: key !== null });
		};
		const observer = new MutationObserver(() => {
			if (!frame) frame = requestAnimationFrame(check);
		});
		observer.observe(engine.root, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["data-vim-stop", "hidden"],
		});
		// A key that comes before the frame acts on a checked cursor.
		const offKeys = engine.on("keys", () => {
			if (!frame) return;
			cancelAnimationFrame(frame);
			check();
		});
		// A frame still queued when the surface goes would move a dead cursor.
		return () => {
			observer.disconnect();
			offKeys();
			cancelAnimationFrame(frame);
		};
	};

	onSettled(() => {
		const undo = [
			engine.on("cursor", mark),
			engine.on("selection", mark),
			engine.on("stops", renumber),
			engine.on("keys", () => {
				wanted = null;
			}),
			registerGraphCommands(engine, host.keys?.groups.graph),
			host.onFailure?.((text) => {
				const shown = `GitHub: ${text}`;
				engine.flash(shown);
				// Only while nothing else has replaced it.
				return () => {
					if (engine.message() === shown) engine.flash("");
				};
			}),
			listen(engine.root, "click", onClick),
			watchCursor(),
		];
		engine.mount();
		enterTab();
		prerender();
		const offEngine = props.onEngine?.(engine);
		return () => {
			offEngine?.();
			clearTimeout(pending);
			commands.dispose();
			for (const fn of undo) fn?.();
			engine.unmount();
		};
	});

	// New document or threads: the rows are re-rendered, so the cursor goes
	// back to the row it was on. When the document hid the tab it was on, the
	// tab shown instead is entered. An inspector whose node the document
	// removed closes.
	let mounted = false;
	createEffect(
		() => [host.snapshot(), review.live()],
		() => {
			// The cursor listeners read signals once, on purpose; untrack says
			// so to Solid's dev checks.
			if (mounted)
				untrack(() => {
					const open = review.inspected();
					if (open && !hasNode(tabs(), open)) review.closeInspector();
					active()?.id === engine.scope() ? rebuild() : enterTab();
					prerender();
				});
			mounted = true;
		},
	);

	const onClick = (ev: MouseEvent) => {
		wanted = null;
		if (!(ev.target instanceof Element)) return;
		if (ev.target.closest("a, button, textarea, input")) return;
		const row = ev.target.closest("[data-vim-stop]");
		// Graph nodes handle their own clicks.
		if (!(row instanceof HTMLElement)) return;
		engine.setCursor(row, { scroll: false });
		if (row.matches(".gv-thread-head"))
			return engine.execute("review.toggleThreads");
		const fold = row.parentElement;
		if (fold?.hasAttribute("data-fold") && fold.firstElementChild === row)
			engine.execute("review.fold");
	};

	// A tab is shown as it is, or as it was before its last change (gb).
	const shownBlocks = (tab: Tab) => {
		const history = review.history(tab.id);
		if (review.comparing() !== tab.id || !history) return tab.blocks;
		return history.versions[history.shown - 1]?.tab?.blocks ?? [];
	};

	const floating = () => {
		const state = review.editor();
		return state?.at === null ? state : undefined;
	};

	return (
		<div
			class="gv-review"
			data-changed={prChanged(host.snapshot().pr, host.live()) ? "" : undefined}
			data-stale={host.snapshot().stale ? "" : undefined}
		>
			<div class="gv-top">
				<Header
					review={review}
					onApprove={() => engine.runLine("approve")}
					tabs={
						<nav class="gv-tabbar">
							<For each={tabs()}>
								{(tab, i) => (
									<button
										type="button"
										class={{
											"is-active": i() === activeIndex(),
											"is-stale": tab.stale,
										}}
										title={
											tab.stale
												? "Written for an earlier version of the PR"
												: undefined
										}
										onClick={() => showTab(i())}
									>
										<Show when={keysOf(engine, `tab.${i() + 1}`)[0]}>
											{(key) => <kbd>{key()}</kbd>}
										</Show>
										{tab.title}
										<Show when={tab.stale}>
											<span class="gv-stale-label">stale</span>
										</Show>
									</button>
								)}
							</For>
						</nav>
					}
				/>
				<Show when={host.snapshot().stale}>
					<output class="gv-stale">
						This review was written for an earlier version of the PR. Content
						whose code changed is hidden.
					</output>
				</Show>
			</div>
			<main
				class="gv-main"
				ref={(el) => {
					main = el;
				}}
			>
				<For each={tabs().filter((tab) => shown().has(tab))}>
					{(tab) => (
						<div
							class="gv-tab"
							hidden={tab !== active()}
							aria-hidden={tab === active() ? undefined : "true"}
							data-vim-ignore={tab === active() ? undefined : ""}
						>
							<Show when={tab === active()}>
								<HistoryBar engine={engine} tab={tab.id} />
							</Show>
							<Blocks
								blocks={shownBlocks(tab)}
								id={tab.id}
								changed={changedBlocks(review.history(tab.id))}
							/>
						</div>
					)}
				</For>
			</main>
			<Show when={floating()} keyed>
				{(state) => <CommentEditor state={state} />}
			</Show>
			<Show when={help()}>
				<Help
					engine={engine}
					extras={() =>
						commands
							.palette()
							.filter((action) => action.keys[0]?.startsWith(":"))
					}
					open={help}
					onClose={() => setHelp(false)}
				/>
			</Show>
			<Show when={palette()}>
				<Palette
					engine={engine}
					extras={commands.palette}
					omit={commands.omit()}
					open={palette}
					onClose={() => setPalette(false)}
				/>
			</Show>
			<Prompt engine={engine} />
			<Tooltip />
			<KeysError
				text={[host.keys?.error, host.files?.error].filter(Boolean).join(" ")}
			/>
			<Statusline
				engine={engine}
				where={(stop) => {
					const line = lineAt(stop.el);
					return line ? `${line.path}:${line.num}` : "";
				}}
				right={() => {
					const { done, total } = progress(
						host.snapshot().hunks,
						review.isReviewed,
					);
					return (
						<>
							<Show when={shownCheckout(host)}>
								{(c) => (
									<span
										class="gv-checkout"
										data-state={c().state}
										title={
											c().error ?? `the checkout of ${c().head?.slice(0, 7)}`
										}
									>
										{checkoutLabels[c().state]}
									</span>
								)}
							</Show>
							{`${done}/${total} reviewed`}
						</>
					);
				}}
			/>
		</div>
	);
}

// The top bar: a strip with the PR's state, reference, branches, size,
// author, stack and links, then the title with its reviewers beside the tabs.
function Header(props: {
	review: ReviewState;
	onApprove(): void;
	tabs: JSX.Element;
}) {
	const host = props.review.host;
	const pr = () => host.snapshot().pr;
	const live = () => props.review.live();
	const status = () => pr().status;
	const pending = () => pendingCount(live());
	const state = () => prState(status());
	const done = () => state() === "merged" || state() === "closed";
	const arrow = () =>
		state() === "merged" ? "⇒" : state() === "closed" ? "✕" : "→";
	// Approve waits for the viewer, and goes once their standing review is
	// an approval, as their mark says.
	const approved = () =>
		viewerReviewer(props.review.reviewers(), live()?.viewer)?.state ===
		"approved";
	const approve = () => (
		<Show
			when={
				host.mutations && live() && status().state === "OPEN" && !approved()
			}
		>
			<button
				type="button"
				class="gv-approve"
				onClick={(ev) => {
					ev.currentTarget.blur();
					if (
						confirm(
							`Approve #${pr().number}? Pending comments are submitted with it.`,
						)
					)
						props.onApprove();
				}}
			>
				Approve
			</button>
		</Show>
	);
	return (
		<header class="gv-header" data-state={state()}>
			<div class="gv-strip">
				<StatePill pr={pr()} />
				<a class="gv-ref" href={pr().url} target="_blank" rel="noreferrer">
					{pr().owner}/{pr().repo}#{pr().number}
				</a>
				<span class="gv-branch">
					<Show when={!done()}>
						<span class="gv-head" title={pr().headRefName}>
							{pr().headRefName}
						</span>
					</Show>
					<span class="gv-base">
						{arrow()} {pr().baseRefName}
						<Show when={state() === "merged" && status().mergeCommit}>
							{(oid) => ` (${oid().slice(0, 7)})`}
						</Show>
					</span>
				</span>
				<span class="gv-size">
					<span class="gv-add">+{pr().additions}</span>
					<span class="gv-del">−{pr().deletions}</span>
				</span>
				<span class="gv-author">{pr().author}</span>
				<span class="gv-strip-end">
					<StackLine host={host} engine={props.review.engine()} />
					<Show when={pending()}>
						{(n) => (
							<span
								class="gv-pending"
								title="Comments in your pending review, sent with it"
							>
								{n()} pending
							</span>
						)}
					</Show>
					<Show when={props.review.sending()}>
						{(n) => (
							<span
								class="gv-sending"
								title="Writes the daemon sends to GitHub, also with the page closed"
							>
								{n()} sending
							</span>
						)}
					</Show>
					<Show when={!host.mutations}>
						<span
							class="gv-readonly"
							title="No server: comments cannot be posted"
						>
							read-only
						</span>
					</Show>
					<span class="gv-links">
						<Show when={host.download}>
							{(download) => (
								<button type="button" onClick={() => download()()}>
									<span aria-hidden="true">⤓</span>download
								</button>
							)}
						</Show>
						<a href={pr().url} target="_blank" rel="noreferrer">
							github<span aria-hidden="true">↗</span>
						</a>
					</span>
				</span>
			</div>
			<div class="gv-header-main">
				<div class="gv-lead">
					<h1 class="gv-title" title={pr().title}>
						{pr().title}
					</h1>
					<Signals
						status={status()}
						reviewers={props.review.reviewers()}
						viewer={live()?.viewer}
						approve={approve}
					/>
				</div>
				{props.tabs}
			</div>
			<Show when={host.connection() === "gone"}>
				<div class="gv-banner">
					GitHub says this pull request or its repository no longer exists, or
					gh cannot see it, so the page stopped following it.
				</div>
			</Show>
			<For each={props.review.failed()}>
				{(entry) => <FailedWrite review={props.review} entry={entry} />}
			</For>
			<Show when={prChanged(pr(), host.live())}>
				<div class="gv-banner">
					The PR changed on GitHub and this page has not caught up yet, so
					threads may sit on the wrong lines.
				</div>
			</Show>
		</header>
	);
}

// A write GitHub refused (or that may have been sent when the daemon
// stopped), rolled back on the page: what it was, GitHub's message, and the
// buttons to send it again or drop it.
function FailedWrite(props: { review: ReviewState; entry: OutboxEntry }) {
	const act = (run: (mutations: Mutations) => Promise<void>) => {
		const mutations = props.review.host.mutations;
		if (mutations)
			run(mutations).catch((err: unknown) =>
				props.review.engine()?.flash(errorText(err)),
			);
	};
	return (
		<div class="gv-banner gv-write-failed" data-write={props.entry.id}>
			<span>
				Could not {describeWrite(props.entry)}: {props.entry.error}
			</span>
			<Show when={props.review.host.mutations}>
				<button
					type="button"
					onClick={() => act((m) => m.retry(props.entry.id))}
				>
					Retry
				</button>
				<button
					type="button"
					onClick={() => act((m) => m.dismiss(props.entry.id))}
				>
					Dismiss
				</button>
			</Show>
		</div>
	);
}

// Over a tab with earlier versions (an agent or `graphvim tab put` changed
// it): which change it shows, how many blocks that change made, and the
// keys to step through them.
function HistoryBar(props: { engine: Engine; tab: string }) {
	const review = useReview();
	const history = () => review.history(props.tab);
	const key = (command: string) => keysOf(props.engine, command)[0] ?? "";
	return (
		<Show when={(history()?.versions.length ?? 0) > 1 ? history() : undefined}>
			{(h) => (
				<output class="gv-history">
					<Show
						when={review.comparing() === props.tab}
						fallback={
							<>
								<span>
									Change {h().shown} of {h().versions.length - 1}
									{h().shown > 0
										? ` · ${changedBlocks(h()).size} block${changedBlocks(h()).size === 1 ? "" : "s"} changed`
										: " · before the first change"}
								</span>
								<span class="gv-history-keys">
									<kbd>{key("tab.undo")}</kbd> undo <kbd>{key("tab.redo")}</kbd>{" "}
									redo <kbd>{key("tab.compare")}</kbd> before/after
								</span>
							</>
						}
					>
						<span>Before change {h().shown}, read-only</span>
						<span class="gv-history-keys">
							<kbd>{key("tab.compare")}</kbd> back
						</span>
					</Show>
				</output>
			)}
		</Show>
	);
}
