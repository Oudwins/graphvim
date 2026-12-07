// PROTOTYPE (agent chat in the review). What the agent would see of the
// page (the PR, the tab shown, the block or selection under the vim
// cursor), moving the review's cursor to a row, prototype-local keys bound
// through the page's engine, and reading a transcript by keyboard.
import type { Snapshot } from "@graphvim/protocol";
import type { Engine } from "@graphvim/vim";
import { createSignal, onCleanup } from "solid-js";
import type { AgentContext } from "./fake-session.ts";

export const prName = (doc: Snapshot) =>
	`${doc.pr.owner}/${doc.pr.repo}#${doc.pr.number}`;

// The tab shown, read off the tab bar (the surface keeps it to itself).
const activeTab = () => {
	const tab = document.querySelector(".gv-tabbar .is-active");
	const key = tab?.querySelector("kbd")?.textContent ?? "";
	return (tab?.textContent ?? "")
		.slice(key.length)
		.replace(/stale$/, "")
		.trim();
};

// The block a row is in: its hunk, its fold (a file, a section), its block.
export function blockOf(el: Element | null | undefined) {
	if (!el) return undefined;
	const anchor =
		el.closest(".gv-hunk") ??
		el.closest("[data-fold]") ??
		el.closest(".gv-block");
	if (!(anchor instanceof HTMLElement)) return undefined;
	const at = el.getAttribute("data-path");
	const line =
		at && el.getAttribute("data-line")
			? `${at}:${el.getAttribute("data-line")}`
			: "";
	const head = anchor.querySelector("[data-vim-key]");
	const headText = (head?.textContent ?? el.textContent ?? "")
		.replace(/\s+/g, " ")
		.trim();
	const isHunk = anchor.classList.contains("gv-hunk");
	const path =
		at ?? anchor.querySelector("[data-path]")?.getAttribute("data-path");
	// A hunk under its file's head shows only its range; the path comes first.
	// Prose is quoted, so the chip reads as a place, not as text.
	const text = isHunk
		? path && !headText.startsWith(path)
			? `${path} ${headText}`
			: headText
		: `“${headText.length > 40 ? `${headText.slice(0, 39)}…` : headText}”`;
	return {
		anchor,
		key:
			head?.getAttribute("data-vim-key") ??
			el.getAttribute("data-vim-key") ??
			"",
		kind: isHunk
			? "hunk"
			: line
				? "line"
				: (anchor.closest(".gv-block")?.getAttribute("data-block") ?? "block"),
		label: line || (text.length > 60 ? `${text.slice(0, 59)}…` : text),
		path: path ?? undefined,
		hunk: anchor.closest(".gv-hunk")?.getAttribute("data-hunk") ?? undefined,
	};
}

export type Block = NonNullable<ReturnType<typeof blockOf>>;

// What the cursor points at: a visual selection of diff lines (V), else the
// block under the cursor.
export function pointed(engine: Engine) {
	const block = blockOf(engine.cursor()?.el);
	if (!engine.visualAnchor() || !block) return block;
	const lines = engine.selection().flatMap((stop) => {
		const path = stop.el.getAttribute("data-path");
		const n = Number(stop.el.getAttribute("data-line"));
		return path && n ? [{ path, n }] : [];
	});
	const first = lines[0];
	const last = lines.at(-1);
	if (!first || !last) return block;
	return {
		...block,
		kind: "lines",
		label: `${first.path}:${first.n}${last.n !== first.n ? `–${last.n}` : ""}`,
		path: first.path,
	};
}

// The block under the cursor (or the selection), kept current from the
// engine's events.
export function useCursorBlock(engine: Engine) {
	const [block, setBlock] = createSignal(pointed(engine));
	const [tab, setTab] = createSignal(activeTab());
	// Cursor events can come from inside the review's own computations,
	// where Solid 2 refuses writes, so the write waits a microtask.
	const update = () =>
		queueMicrotask(() => {
			setBlock(pointed(engine));
			setTab(activeTab());
		});
	onCleanup(engine.on("cursor", update));
	onCleanup(engine.on("selection", update));
	return { block, tab };
}

export const contextOf = (
	doc: Snapshot,
	tab: string,
	block?: Block,
	mentions?: string[],
): AgentContext => ({
	pr: prName(doc),
	tab,
	block: block && `${block.kind} ${block.label}`,
	path: block?.path,
	mentions,
});

// Moves the review's cursor to a row, showing its tab first when it is in
// another one. Every tab is rendered once the page is idle, in tab order.
export function revealRow(engine: Engine, el: Element) {
	const tab = el.closest(".gv-tab");
	if (tab instanceof HTMLElement && tab.hidden) {
		const i = [...engine.root.querySelectorAll(".gv-tab")].indexOf(tab);
		const button = document.querySelectorAll(".gv-tabbar button")[i];
		if (button instanceof HTMLElement) button.click();
		setTimeout(() => revealRow(engine, el), 60);
		return;
	}
	const stop = el.closest("[data-vim-stop]") ?? el;
	if (stop instanceof HTMLElement) engine.setCursor(stop, { pushJump: true });
}

let bound = 0;

// Prototype-only keys, bound through the page's engine (so they show in
// g? under their own group) and undone on cleanup. Not in REVIEW_BINDINGS.
export function bindKeys(
	engine: Engine,
	keys: {
		sequence: string;
		description: string;
		run: () => void;
		when?: () => boolean;
		// "normal": not in visual mode, where y and friends keep their meaning.
		mode?: "normal";
	}[],
) {
	// Ids unique per call: a variant coming in binds before the one going
	// out undoes its own.
	const call = ++bound;
	const undo = keys.flatMap((k, i) => {
		const id = `proto.agent.${call}.${i}`;
		const when = k.when;
		return [
			engine.defineCommand(id, k.run),
			engine.bind({
				sequence: k.sequence,
				command: id,
				group: "Agent (prototype)",
				description: k.description,
				...(k.mode ? { mode: k.mode } : {}),
				...(when ? { when: () => when() } : {}),
			}),
		];
	});
	onCleanup(() => {
		for (const fn of undo) fn();
	});
}

// Keeps a transcript in view as it grows. A new question (an element
// marked data-proto-turn) is brought to the top, so a tall answer (a
// diagram, a table) is read from its start; after that the transcript only
// follows its end while the reader is at the end. Returns the ref.
export function useFollowEnd(slack = 80) {
	let undo: (() => void) | undefined;
	onCleanup(() => undo?.());
	return (el: HTMLElement) => {
		undo?.();
		let pinned = true;
		// The question asked last, kept at the top while its answer grows,
		// until the reader scrolls.
		let anchor: Element | undefined;
		let turns = el.querySelectorAll("[data-proto-turn]").length;
		const atEnd = () =>
			el.scrollHeight - el.scrollTop - el.clientHeight < slack;
		// Only the reader's own scrolling (after a wheel, touch, key or
		// pointer) decides what to follow; the browser's and ours do not.
		let input = 0;
		const onInput = () => {
			input = Date.now();
		};
		const onScroll = () => {
			if (Date.now() - input > 600) return;
			anchor = undefined;
			pinned = atEnd();
		};
		const scroll = (move: () => void) => move();
		const follow = () => {
			const all = el.querySelectorAll("[data-proto-turn]");
			if (all.length > turns) {
				turns = all.length;
				anchor = all[all.length - 1];
				pinned = false;
			}
			if (anchor) {
				const a = anchor;
				scroll(() => a.scrollIntoView({ block: "start" }));
			} else if (pinned)
				scroll(() => {
					el.scrollTop = el.scrollHeight;
				});
		};
		// Children mounted later (a list replacing a placeholder) are watched too.
		const mutations = new MutationObserver(() => {
			watch();
			follow();
		});
		mutations.observe(el, {
			childList: true,
			subtree: true,
			characterData: true,
		});
		const sizes = new ResizeObserver(follow);
		const watch = () => {
			for (const child of el.children) sizes.observe(child);
		};
		watch();
		const inputs = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
		for (const type of inputs)
			el.addEventListener(type, onInput, { passive: true });
		el.addEventListener("scroll", onScroll);
		undo = () => {
			mutations.disconnect();
			sizes.disconnect();
			for (const type of inputs) el.removeEventListener(type, onInput);
			el.removeEventListener("scroll", onScroll);
		};
	};
}

// While `active`, only the listed key sequences reach the page's engine:
// the review behind a full-screen view must not act on keys it cannot
// show. The first key of a chord is held until the chord is known, then
// the whole chord is handed to the engine or dropped, so a dropped chord
// never leaves the engine waiting on its first key. In a focused
// transcript its own reading keys still work. One capture-phase
// listener, so help and the palette list nothing extra.
const READING = [
	"Escape",
	"j",
	"k",
	"ArrowDown",
	"ArrowUp",
	"Ctrl-d",
	"Ctrl-u",
	"G",
	"Home",
	"End",
];
export function guardKeys(
	engine: Engine,
	active: () => boolean,
	allowed: readonly string[],
	// Keys left alone entirely (the switcher's Alt-arrows, a native Tab).
	pass: (ev: KeyboardEvent) => boolean = () => false,
) {
	let held: KeyboardEvent[] = [];
	const name = (ev: KeyboardEvent) =>
		[
			ev.ctrlKey && "Ctrl",
			ev.altKey && "Alt",
			ev.shiftKey && ev.key.length > 1 && "Shift",
			ev.metaKey && "Meta",
			ev.key,
		]
			.filter(Boolean)
			.join("-");
	const replay = (ev: KeyboardEvent) =>
		engine.dispatchKey(
			new KeyboardEvent("keydown", {
				key: ev.key,
				ctrlKey: ev.ctrlKey,
				altKey: ev.altKey,
				shiftKey: ev.shiftKey,
				metaKey: ev.metaKey,
			}),
		);
	const guard = (ev: KeyboardEvent) => {
		if (!active() || ["Shift", "Control", "Alt", "Meta"].includes(ev.key))
			return;
		if (!ev.isTrusted) return;
		const target = ev.target;
		if (
			target instanceof HTMLInputElement ||
			target instanceof HTMLTextAreaElement ||
			target instanceof HTMLSelectElement ||
			(target instanceof HTMLElement && target.isContentEditable) ||
			document.querySelector(".gv-help, .gv-palette")
		)
			return;
		if (!held.length && pass(ev)) return;
		const key = name(ev);
		const inLog = target instanceof HTMLElement && target.closest("[role=log]");
		if (!held.length && inLog && READING.includes(key)) return;
		const sequence = [...held.map(name), key].join("");
		ev.preventDefault();
		ev.stopImmediatePropagation();
		if (allowed.includes(sequence)) {
			for (const e of [...held, ev]) replay(e);
			held = [];
		} else if (allowed.some((a) => a.startsWith(sequence)))
			held = [...held, ev];
		else {
			held = [];
			engine.flash("The review is hidden here; Esc goes back to it");
		}
	};
	window.addEventListener("keydown", guard, true);
	onCleanup(() => window.removeEventListener("keydown", guard, true));
}

// A transcript read by keyboard, like a vim window: focus it (gw), then
// j/k scroll, Ctrl-d/Ctrl-u half a page, G / Home end and top, Esc back to
// the review. Those keys stop there; every other key (g-chords such as gy)
// still reaches the review's engine. Focus on a link inside counts too.
export function readerKeys(ev: KeyboardEvent) {
	const el = ev.currentTarget;
	const target = ev.target;
	if (
		!(el instanceof HTMLElement) ||
		!(target instanceof Node) ||
		!el.contains(target) ||
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement
	)
		return;
	const half = el.clientHeight / 2;
	const by: Record<string, number> = {
		j: 40,
		ArrowDown: 40,
		k: -40,
		ArrowUp: -40,
		"Ctrl-d": half,
		"Ctrl-u": -half,
	};
	const key = ev.ctrlKey ? `Ctrl-${ev.key}` : ev.key;
	if (key in by) el.scrollBy({ top: by[key] });
	else if (key === "G" || key === "End") el.scrollTop = el.scrollHeight;
	else if (key === "Home") el.scrollTop = 0;
	else if (key === "Escape") {
		if (target instanceof HTMLElement) target.blur();
		el.blur();
	} else return;
	ev.preventDefault();
	ev.stopPropagation();
}

export const readerClass =
	"outline-none focus:shadow-[inset_0_0_0_1px_var(--gv-accent)]";
