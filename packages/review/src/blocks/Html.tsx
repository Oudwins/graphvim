import type { Engine } from "@graphvim/vim";
import { Show } from "@solidjs/web";
import { createSignal, onCleanup, onSettled, untrack } from "solid-js";
import { useReview } from "../context.ts";
import {
	clampHeight,
	FRAME_SANDBOX,
	frameDocument,
	frameMessage,
	MIN_HEIGHT,
	themeCss,
} from "./html-frame.ts";
import type { BlockProps } from "./types.ts";

const HEAD = "data-gv-html";
const FOCUS = "html.focus";

// One binding per engine, shared by every html block on the page: the keys
// that open a fold (Enter, o, …) focus the frame instead when the cursor is
// on an html block's head.
const bound = new WeakMap<Engine, { users: number; undo: () => void }>();
function useFocusKeys(engine: Engine) {
	const held = bound.get(engine);
	if (held) held.users++;
	else {
		const sequences = engine
			.keymap()
			.filter((binding) => binding.command === "review.fold")
			.map((binding) => binding.sequence);
		const undo = [
			engine.defineCommand(FOCUS, ({ stop }) => {
				const frame = stop?.el
					.closest(".gv-html")
					?.querySelector<HTMLIFrameElement>("iframe");
				if (!frame) return;
				frame.focus();
				engine.flash("HTML: Esc to leave");
			}),
			...sequences.map((sequence) =>
				engine.bind({
					sequence,
					command: FOCUS,
					when: (stop) => stop.el.hasAttribute(HEAD),
					group: "Review",
					description: "Use the HTML block (Esc leaves it)",
				}),
			),
		];
		bound.set(engine, {
			users: 1,
			undo: () => {
				for (const fn of undo) fn();
			},
		});
	}
	onCleanup(() => {
		const entry = bound.get(engine);
		if (!entry || --entry.users > 0) return;
		entry.undo();
		bound.delete(engine);
	});
}

// The keys the frame hands back to the page: Escape leaves it, and the
// keys that move focus between the page and the agent chat leave it and
// then act.
const leaveKeys = (engine: Engine | undefined) => [
	"Escape",
	...(engine?.keymap() ?? [])
		.filter((binding) => binding.command.startsWith("chat.focus"))
		.map((binding) => binding.sequence),
];

// Markup the author wrote, in a sandboxed frame (see html-frame.ts). The
// head row is the block's cursor stop; the frame takes keys only once
// focused, with Enter on the head or a click, and gives them back with
// Escape.
export function HtmlView(props: BlockProps<"html">) {
	const review = useReview();
	const engine = review.engine();
	if (engine) useFocusKeys(engine);
	let frame: HTMLIFrameElement | undefined;
	let head: HTMLDivElement | undefined;
	const [content, setContent] = createSignal(MIN_HEIGHT);
	const [viewport, setViewport] = createSignal(window.innerHeight);
	const height = () => props.block.height ?? clampHeight(content(), viewport());
	// Built once: a new document would reload the frame and lose its state.
	// Theme changes reach it as messages.
	const srcdoc = untrack(() =>
		frameDocument(props.block.html, themeCss(), leaveKeys(engine)),
	);

	// The frame's script is the author's, so it may post any key: only the
	// keys it was given to hand back are taken.
	const allowed = new Set(untrack(() => leaveKeys(engine)));
	const leave = (key: string) => {
		if (!allowed.has(key)) return;
		frame?.blur();
		if (document.activeElement === frame)
			(document.activeElement as HTMLElement).blur();
		if (!engine) return;
		if (head) engine.setCursor(head, { scroll: false });
		engine.flash("");
		if (key === "Escape") return;
		const [mods, name] = splitKey(key);
		engine.dispatchKey(
			new KeyboardEvent("keydown", {
				key: name,
				ctrlKey: mods.includes("Ctrl"),
				altKey: mods.includes("Alt"),
				shiftKey: mods.includes("Shift"),
				metaKey: mods.includes("Meta"),
				cancelable: true,
			}),
		);
	};

	onSettled(() => {
		const onMessage = (event: MessageEvent) => {
			if (!frame || event.source !== frame.contentWindow) return;
			const message = frameMessage(event.data);
			if (message?.kind === "height") setContent(message.value);
			else if (message?.kind === "key") leave(message.key);
		};
		const postTheme = () =>
			frame?.contentWindow?.postMessage({ gv: "theme", css: themeCss() }, "*");
		const onResize = () => setViewport(window.innerHeight);
		const scheme = matchMedia("(prefers-color-scheme: dark)");
		const observer = new MutationObserver(postTheme);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-theme", "class", "style"],
		});
		window.addEventListener("message", onMessage);
		window.addEventListener("resize", onResize);
		scheme.addEventListener("change", postTheme);
		return () => {
			observer.disconnect();
			window.removeEventListener("message", onMessage);
			window.removeEventListener("resize", onResize);
			scheme.removeEventListener("change", postTheme);
		};
	});

	return (
		<div class="gv-html">
			<div
				class="gv-html-head"
				ref={(el) => {
					head = el;
				}}
				data-gv-html=""
				data-vim-stop="block-head"
				data-vim-group="block"
				data-vim-key={`${props.id}:head`}
			>
				<Show when={props.block.title}>
					{(title) => <span class="gv-html-title">{title()}</span>}
				</Show>
				<span class="gv-html-hint">
					HTML · <kbd>Enter</kbd> to use, <kbd>Esc</kbd> to leave
				</span>
			</div>
			<iframe
				ref={(el) => {
					frame = el;
				}}
				class="gv-html-frame"
				title={props.block.title || "HTML"}
				sandbox={FRAME_SANDBOX}
				srcdoc={srcdoc}
				tabindex={-1}
				style={{ height: `${height()}px` }}
			/>
		</div>
	);
}

// "Ctrl-Shift-ArrowUp" → modifiers and the key.
function splitKey(key: string): [string[], string] {
	const parts = key.split("-");
	const mods: string[] = [];
	while (
		parts.length > 1 &&
		["Ctrl", "Alt", "Shift", "Meta"].includes(parts[0] ?? "")
	)
		mods.push(parts.shift() ?? "");
	const name = parts.join("-");
	return [mods, name === "Space" ? " " : name];
}
