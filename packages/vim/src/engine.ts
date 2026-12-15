import { builtinCommands, defaultBindings } from "./defaults.ts";
import { isModifier, isPrintableDigit, keyFromEvent } from "./keys.ts";
import { scanStops } from "./stops.ts";
import type {
	Binding,
	BindingMode,
	Command,
	CommandContext,
	Engine,
	EngineEvent,
	EngineOptions,
	Mode,
	PromptHandler,
	Search,
	Stop,
} from "./types.ts";

type Listeners = { [K in EngineEvent]: Set<() => void> };

const JUMPLIST_MAX = 100;

export function normaliseModes(mode: Binding["mode"]): readonly BindingMode[] {
	if (!mode) return ["normal", "visual"];
	if (Array.isArray(mode)) return mode;
	return [mode as BindingMode];
}

function findStopFromElement(stops: readonly Stop[], el: Element): Stop | null {
	for (const stop of stops) if (stop.el === el) return stop;
	return null;
}

export function createEngine(options: EngineOptions): Engine {
	const commands = new Map<string, Command>();
	const exCommands = new Map<string, Command>();
	const bindings: Binding[] = [];
	const listeners: Listeners = {
		mode: new Set(),
		cursor: new Set(),
		keys: new Set(),
		search: new Set(),
		selection: new Set(),
		message: new Set(),
		stops: new Set(),
		prompt: new Set(),
	};

	const isVisible = options.isVisible;
	const persistence = options.persistence;
	const onFlash = options.onFlash;
	let prompter: PromptHandler | null = options.promptHandler ?? null;

	const emit = (event: EngineEvent) => {
		for (const cb of listeners[event]) cb();
	};

	let stopCache: Stop[] = [];
	let stopsDirty = true;
	let mode: Mode = "normal";
	let cursorStop: Stop | null = null;
	let visualAnchor: Stop | null = null;
	let count = "";
	let pending = "";
	let search: Search | null = null;
	let message = "";
	let scope = "";
	let promptOpen = false;
	const jumpStack: (Stop | null)[] = [];

	const setMode = (next: Mode) => {
		if (mode === next) return;
		mode = next;
		emit("mode");
	};

	const refreshStops = () => {
		if (!stopsDirty) return;
		stopCache = scanStops(options.root, isVisible);
		stopsDirty = false;
		// A rescan makes new Stop objects; the cursor and visual anchor follow
		// their element so motions keep starting from where they are.
		const anchor = (stop: Stop | null) =>
			stop ? (findStopFromElement(stopCache, stop.el) ?? stop) : null;
		cursorStop = anchor(cursorStop);
		visualAnchor = anchor(visualAnchor);
		emit("stops");
	};

	const flash = (text: string) => {
		message = text;
		emit("message");
		onFlash?.(text);
	};

	const findIndex = (stop: Stop | null): number => {
		if (!stop) return -1;
		return stopCache.indexOf(stop);
	};

	const stopFromAnything = (
		target: Stop | HTMLElement | SVGElement | null,
	): Stop | null => {
		if (!target) return null;
		return findStopFromElement(stopCache, "el" in target ? target.el : target);
	};

	const setCursor: Engine["setCursor"] = (target, opts = {}) => {
		refreshStops();
		const next = stopFromAnything(target);
		if (!next) return;
		const previous = cursorStop;
		if (opts.pushJump && previous && previous !== next) {
			jumpStack.push(previous);
			if (jumpStack.length > JUMPLIST_MAX) jumpStack.shift();
		}
		cursorStop = next;
		if (opts.scroll !== false) next.el.scrollIntoView({ block: "center" });
		if (!visualAnchor && next.key && scope)
			persistence?.writeCursor(scope, next.key);
		emit("cursor");
		if (visualAnchor) emit("selection");
	};

	const selection = (): readonly Stop[] => {
		if (!visualAnchor || !cursorStop) return cursorStop ? [cursorStop] : [];
		const a = findIndex(visualAnchor);
		const b = findIndex(cursorStop);
		if (a < 0 || b < 0) return [cursorStop];
		const [lo, hi] = a < b ? [a, b] : [b, a];
		return stopCache.slice(lo, hi + 1);
	};

	const findStop: Engine["findStop"] = (from, dir, predicate, n = 1) => {
		refreshStops();
		// `from` may predate the rescan, so it is found by its element.
		let i = from ? stopCache.findIndex((stop) => stop.el === from.el) : -1;
		if (i < 0) i = dir > 0 ? -1 : stopCache.length;
		let steps = n;
		let last: Stop | null = null;
		for (let j = i + dir; j >= 0 && j < stopCache.length; j += dir) {
			const candidate = stopCache[j];
			if (candidate && predicate(candidate)) {
				last = candidate;
				steps--;
				if (steps === 0) return last;
			}
		}
		return last;
	};

	const nearestStop: Engine["nearestStop"] = (from, dx, dy) => {
		refreshStops();
		const fromRect = from.el.getBoundingClientRect();
		const [cx, cy] = [
			fromRect.left + fromRect.width / 2,
			fromRect.top + fromRect.height / 2,
		];
		let best: Stop | null = null;
		let bestScore = Infinity;
		for (const stop of stopCache) {
			if (stop === from) continue;
			// Only 2D-aware stops participate in spatial motions.
			if (!stop.pos) continue;
			const rect = stop.el.getBoundingClientRect();
			const [ox, oy] = [
				rect.left + rect.width / 2 - cx,
				rect.top + rect.height / 2 - cy,
			];
			const along = ox * dx + oy * dy;
			if (along <= 0) continue;
			const across = dx ? Math.abs(oy) : Math.abs(ox);
			const score = along + 2 * across;
			if (score < bestScore) {
				best = stop;
				bestScore = score;
			}
		}
		return best;
	};

	const executeCommand = (
		id: string,
		opts: { count?: number; args?: readonly string[] } = {},
	) => {
		const handler = commands.get(id);
		if (!handler) {
			flash(`Unknown command: ${id}`);
			return;
		}
		const ctx: CommandContext = {
			engine,
			stop: cursorStop,
			count: opts.count ?? 0,
			args: opts.args ?? [],
			selection: selection(),
		};
		handler(ctx);
	};

	// The ex commands whose name starts with the typed text, for completion.
	const exMatches = (name: string) =>
		[...exCommands.keys()].filter((c) => c.startsWith(name));

	const matchBinding = (sequence: string): Binding | undefined => {
		const modesForCurrent: BindingMode = visualAnchor ? "visual" : mode;
		for (let i = bindings.length - 1; i >= 0; i--) {
			const b = bindings[i];
			if (!b || b.sequence !== sequence) continue;
			const bindingModes = normaliseModes(b.mode);
			if (
				!bindingModes.includes("any") &&
				!bindingModes.includes(modesForCurrent)
			)
				continue;
			if (b.when && !(cursorStop && b.when(cursorStop))) continue;
			return b;
		}
		return undefined;
	};

	const isPrefix = (sequence: string): boolean => {
		for (const b of bindings)
			if (b.sequence.startsWith(sequence) && b.sequence !== sequence)
				return true;
		return false;
	};

	const dispatchKey: Engine["dispatchKey"] = (ev) => {
		if (promptOpen || mode === "insert") return false;
		if (isModifier(ev)) return false;
		// A focused control gets its own keys: all of them in a field, the
		// ones that activate it (Enter, Space) on a button or link. Other keys
		// reach the page, since a click also leaves a button or link focused.
		const target = ev.target as HTMLElement | null;
		if (
			target &&
			(target.isContentEditable ||
				target instanceof HTMLInputElement ||
				target instanceof HTMLTextAreaElement ||
				((target instanceof HTMLButtonElement ||
					target instanceof HTMLAnchorElement) &&
					(ev.key === "Enter" || ev.key === " ")))
		) {
			return false;
		}
		const token = keyFromEvent(ev);
		// Counts: digits 1-9 start one, 0 continues one.
		if (
			!pending &&
			isPrintableDigit(token) &&
			(count.length > 0 || token !== "0") &&
			!ev.ctrlKey &&
			!ev.metaKey &&
			!ev.altKey
		) {
			if (isPrintableDigit(token)) {
				count += token;
				ev.preventDefault();
				emit("keys");
				return true;
			}
		}
		const sequence = pending + token;
		const matched = matchBinding(sequence);
		if (matched) {
			const n = count ? Number(count) : 0;
			pending = "";
			count = "";
			emit("keys");
			ev.preventDefault();
			executeCommand(matched.command, { count: n, args: matched.args });
			return true;
		}
		if (isPrefix(sequence)) {
			pending = sequence;
			ev.preventDefault();
			emit("keys");
			return true;
		}
		// No match and no prefix: reset.
		pending = "";
		count = "";
		emit("keys");
		return false;
	};

	const onKeydown = (ev: Event) => {
		dispatchKey(ev as KeyboardEvent);
	};

	const mutationObserver =
		typeof MutationObserver !== "undefined"
			? new MutationObserver(() => {
					stopsDirty = true;
				})
			: null;

	let mounted = false;
	let keyTarget: Window | HTMLElement | null = null;

	const mount = () => {
		if (mounted) return;
		mounted = true;
		keyTarget =
			options.keyTarget ?? (typeof window !== "undefined" ? window : null);
		keyTarget?.addEventListener("keydown", onKeydown as EventListener);
		mutationObserver?.observe(options.root, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: [
				"hidden",
				"data-vim-stop",
				"data-vim-group",
				"data-vim-x",
				"data-vim-y",
			],
		});
		refreshStops();
		if (!cursorStop && stopCache.length) cursorStop = stopCache[0] ?? null;
		emit("cursor");
	};

	const unmount = () => {
		if (!mounted) return;
		mounted = false;
		keyTarget?.removeEventListener("keydown", onKeydown as EventListener);
		keyTarget = null;
		mutationObserver?.disconnect();
	};

	const engine: Engine = {
		get root() {
			return options.root;
		},
		mode: () => mode,
		cursor: () => cursorStop,
		pending: () => pending,
		count: () => count,
		search: () => search,
		selection,
		message: () => message,
		scope: () => scope,
		visualAnchor: () => visualAnchor,

		mount,
		unmount,

		defineCommand(id, handler) {
			commands.set(id, handler);
			return () => commands.delete(id);
		},
		bind(binding) {
			bindings.push(binding);
			return () => {
				const i = bindings.indexOf(binding);
				if (i >= 0) bindings.splice(i, 1);
			};
		},
		defineExCommand(name, handler) {
			exCommands.set(name, handler);
			return () => exCommands.delete(name);
		},
		keymap: () => bindings,

		execute(id, opts) {
			executeCommand(id, opts);
		},
		runLine(line) {
			const [name, ...args] = line.trim().split(/\s+/);
			if (!name) return;
			// Only the full name runs a command: some of them write to GitHub, so
			// a prefix such as `:a` must not approve the PR.
			const handler = exCommands.get(name);
			if (!handler) {
				const matches = exMatches(name);
				flash(
					matches.length
						? `Not a command: ${name} (${matches.join(", ")})`
						: `Not a command: ${name}`,
				);
				return;
			}
			handler({
				engine,
				stop: cursorStop,
				count: 0,
				args,
				selection: selection(),
			});
		},
		completeLine(line) {
			if (/\s/.test(line)) return line;
			if (exCommands.has(line)) return `${line} `;
			const matches = exMatches(line);
			const [first] = matches;
			if (first === undefined) return line;
			if (matches.length === 1) return `${first} `;
			let common = first;
			for (const name of matches)
				while (!name.startsWith(common)) common = common.slice(0, -1);
			return common;
		},
		dispatchKey,

		setCursor,
		rebuild() {
			stopsDirty = true;
			refreshStops();
			if (cursorStop && !stopCache.includes(cursorStop)) {
				cursorStop = stopCache[0] ?? null;
			}
			emit("cursor");
		},

		invalidate() {
			stopsDirty = true;
		},

		stops() {
			refreshStops();
			return stopCache;
		},
		findStop,
		nearestStop,

		setScope(next) {
			scope = next;
		},
		restoreCursor() {
			refreshStops();
			if (!scope) return;
			const key = persistence?.readCursor(scope);
			if (!key) return;
			const match = stopCache.find((s) => s.key === key);
			if (match) setCursor(match, { scroll: false });
		},

		openPrompt(prefix, onSubmit, initial = "", hooks) {
			if (!prompter) return;
			promptOpen = true;
			setMode("prompt");
			prompter.open(
				prefix,
				initial,
				(value) => {
					promptOpen = false;
					setMode(visualAnchor ? "visual" : "normal");
					emit("prompt");
					onSubmit(value);
				},
				() => {
					promptOpen = false;
					setMode(visualAnchor ? "visual" : "normal");
					emit("prompt");
					hooks?.cancel?.();
				},
				hooks,
			);
			emit("prompt");
		},
		closePrompt() {
			if (!promptOpen) return;
			prompter?.close();
			promptOpen = false;
			setMode(visualAnchor ? "visual" : "normal");
			emit("prompt");
		},

		startSearch(direction) {
			engine.openPrompt(direction > 0 ? "/" : "?", (value) => {
				const pattern = value || search?.pattern || "";
				if (!pattern) return;
				search = { pattern, direction };
				emit("search");
				engine.repeatSearch(direction);
			});
		},
		repeatSearch(direction) {
			refreshStops();
			if (!search) return;
			const pattern = search.pattern;
			const caseSensitive = pattern !== pattern.toLowerCase();
			const start = Math.max(findIndex(cursorStop), 0);
			const n = stopCache.length;
			for (let step = 1; step <= n; step++) {
				const index = (((start + direction * step) % n) + n) % n;
				const candidate = stopCache[index];
				if (!candidate) continue;
				const text = candidate.el.textContent ?? "";
				if ((caseSensitive ? text : text.toLowerCase()).includes(pattern)) {
					setCursor(candidate);
					return;
				}
			}
			flash(`Pattern not found: ${pattern}`);
		},

		toggleVisual() {
			if (visualAnchor) {
				visualAnchor = null;
				setMode("normal");
				emit("selection");
			} else if (cursorStop) {
				visualAnchor = cursorStop;
				setMode("visual");
				emit("selection");
			}
		},
		clearVisual() {
			if (!visualAnchor) return;
			visualAnchor = null;
			setMode("normal");
			emit("selection");
		},
		jumpPush(stop) {
			const s = stop === undefined ? cursorStop : stop;
			if (!s) return;
			jumpStack.push(s);
			if (jumpStack.length > JUMPLIST_MAX) jumpStack.shift();
		},
		jumpBack() {
			const target = jumpStack.pop();
			if (!target) return;
			setCursor(target);
		},

		flash,

		setPromptHandler(handler) {
			prompter = handler;
		},

		on(event, cb) {
			listeners[event].add(cb);
			return () => listeners[event].delete(cb);
		},
	};

	const initialBindings = options.bindings ?? defaultBindings();
	for (const b of initialBindings) bindings.push(b);
	for (const [id, handler] of Object.entries(builtinCommands()))
		commands.set(id, handler);
	if (options.commands)
		for (const [id, handler] of Object.entries(options.commands))
			commands.set(id, handler);
	if (options.exCommands)
		for (const [name, handler] of Object.entries(options.exCommands))
			exCommands.set(name, handler);

	return engine;
}
