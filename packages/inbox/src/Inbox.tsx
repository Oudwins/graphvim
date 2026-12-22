import type {
	Inbox as InboxData,
	InboxPR,
	Person,
	SnoozeInput,
} from "@graphvim/protocol";
import {
	Help,
	KeysError,
	keysOf,
	Palette,
	Prompt,
	Statusline,
	Tooltip,
} from "@graphvim/ui";
import { type Command, createEngine, type Stop } from "@graphvim/vim";
import { For, type JSX, Show } from "@solidjs/web";
import { createMemo, createSignal, flush, onSettled } from "solid-js";
import {
	DEFAULT_VIEW,
	type InboxHost,
	prKey,
	type Section,
	sections,
	type View,
} from "./host.ts";
import {
	BINDINGS,
	commandHelp,
	FILTER_HELP,
	SNOOZE_LINE_HELP,
} from "./keys.ts";
import {
	approveMove,
	closeMove,
	type Move,
	reopenMove,
	snoozeMove,
	wakeMove,
} from "./moves.ts";
import {
	type Choice,
	describe,
	parseWhen,
	pick,
	rejection,
	snoozeInput,
} from "./snooze.ts";
import { type Line, lines, type StackGroup } from "./stacks.ts";
import {
	ago,
	CI,
	COLUMNS,
	DOC,
	DRAFT,
	EXPLAIN,
	type ExplainKey,
	fitReviewers,
	full,
	hiddenReviewersTip,
	hm,
	MERGE,
	MERGE_LEGEND,
	mergeTip,
	REVIEW,
	ref,
	reviewerShort,
	reviewerTip,
	type SectionId,
	SIGN,
	short,
	wakes,
	when,
	wokeSignTip,
	wokeTip,
	wokeWhy,
} from "./text.ts";

const TICK = 30_000;
// How long the cursor rests on a PR before its page is prepared.
const WARM = 200;

const errorText = (err: unknown) =>
	err instanceof Error ? err.message : String(err);

const isSnoozeLine = (line: string) => /^\s*snooze(\s|$)/.test(line);
const snoozeArg = (line: string) => line.replace(/^\s*snooze\s*/, "");

const names = (prs: readonly InboxPR[]) => prs.map(ref).join(", ");
// "acme/web#3", or "3 PRs".
const counted = (prs: readonly InboxPR[]) =>
	prs.length === 1 ? names(prs) : `${prs.length} PRs`;

// The last snooze, wake or close, and what `u` does about it: each PR, and
// the snooze it had or was given; the PRs a close closed.
type Undo =
	| {
			did: "snooze" | "wake";
			items: { pr: InboxPR; input: SnoozeInput }[];
	  }
	| { did: "close"; prs: InboxPR[] };

// The home page: the viewer's open PRs from the daemon, in its groups and
// order, as a vim buffer with folds, a sign column and the command line.
export function Inbox(props: { host: InboxHost }) {
	const host = props.host;
	const saved = host.view.get() ?? DEFAULT_VIEW;
	// The daemon's inbox, and the writes not answered yet, each moving its
	// PR at once: the page shows the one with the others applied. So are the
	// approvals made on a PR's page the daemon's inbox does not have yet.
	const [daemon, setDaemon] = createSignal(host.last());
	const [moves, setMoves] = createSignal<{ apply: Move }[]>([]);
	const approving = () => host.approving?.() ?? [];
	const data = createMemo(() => {
		const inbox = daemon();
		if (!inbox) return inbox;
		const moved = moves().reduce((shown, move) => move.apply(shown), inbox);
		return approving().reduce((shown, key) => approveMove(key)(shown), moved);
	});
	const [error, setError] = createSignal("");
	// How many R reads run.
	const [refreshing, setRefreshing] = createSignal(0);
	const reading = () =>
		refreshing() > 0 || (daemon() ? daemon()?.revalidating === true : !error());
	const [folds, setFolds] = createSignal(saved.folds);
	const [filter, setFilter] = createSignal(saved.filter);
	const [now, setNow] = createSignal(Date.now());
	const [reviews, setReviews] = createSignal(Number.POSITIVE_INFINITY);
	const [help, setHelp] = createSignal(false);
	const [palette, setPalette] = createSignal(false);
	// The command line's text while it holds a :snooze, for the picker above
	// it, and the option highlighted there.
	const [snoozeLine, setSnoozeLine] = createSignal<string | null>(null);
	const [picked, setPicked] = createSignal(0);
	// How many PRs the visual selection holds; null out of visual mode.
	const [selected, setSelected] = createSignal<number | null>(null);

	const viewer = (): Person => data()?.viewer ?? { login: "" };
	const shown = createMemo(() => {
		const inbox = data();
		return inbox ? sections(inbox, filter(), inbox.viewer) : [];
	});
	const byKey = createMemo(
		() =>
			new Map(
				shown().flatMap((s) => s.prs.map((pr) => [prKey(pr), pr] as const)),
			),
	);

	let buffer: HTMLDivElement | undefined;
	const engine = createEngine({
		get root() {
			return buffer ?? document.body;
		},
		bindings: host.keys?.groups.inbox ?? BINDINGS,
	});
	const flash = (text: string) => engine.flash(text);
	// What a text says about a command's key: " <key> <does>", or nothing
	// when the config file unbound it.
	const press = (command: string, does: string) => {
		const key = keysOf(engine, command)[0];
		return key ? ` ${key} ${does}` : "";
	};

	// ------------------------------------------------------------ cursor

	// The row the cursor is on, followed by key across refreshes, folds and
	// filters; its place, for the nearest row when its own is gone. Until the
	// rows first show, the cursor waits for the row it was on when the user
	// left, or the first PR when none is saved.
	let last: NonNullable<View["cursor"]> = saved.cursor ?? { key: "", index: 0 };
	let placed = false;
	// Back from a PR's page, until a key or a click: what the user did there
	// can move the PR (a comment makes it the newest of its group, a review
	// puts it in another), now or once GitHub is read again. The cursor then
	// stays in its place, on the row that followed the PR, as in a vim buffer
	// whose line was moved away.
	let parked = saved.cursor !== undefined;
	let marked: Element | undefined;

	const save = (scroll?: number) =>
		host.view.set({ cursor: last, folds: folds(), filter: filter(), scroll });

	// Every row shows its distance from the cursor, the cursor row its own
	// number, like Vim's number and relativenumber together.
	const number = () => {
		const at = engine.cursor()?.index ?? -1;
		for (const stop of engine.stops())
			stop.el.setAttribute(
				"data-rel",
				String(stop.index === at ? at + 1 : Math.abs(stop.index - at)),
			);
	};
	// The PR the cursor rests on is prepared after WARM ms, one at a time:
	// moving on cancels it. Opening it does not, so its page finds what was
	// begun.
	let warming:
		| {
				key: string;
				timer: ReturnType<typeof setTimeout>;
				abort: AbortController;
		  }
		| undefined;
	const warm = () => {
		const pr = prAt(engine.cursor());
		const key = pr ? prKey(pr) : "";
		if (warming?.key === key) return;
		clearTimeout(warming?.timer);
		warming?.abort.abort();
		warming = undefined;
		if (!pr) return;
		const abort = new AbortController();
		warming = {
			key,
			abort,
			timer: setTimeout(() => host.warm(pr, abort.signal), WARM),
		};
	};
	const mark = () => {
		warm();
		marked?.removeAttribute("data-cursor");
		const cursor = engine.cursor();
		marked = cursor?.el;
		marked?.setAttribute("data-cursor", "");
		if (cursor?.key && placed) {
			const above = engine.stops()[cursor.index - 1]?.key;
			last = { key: cursor.key, index: cursor.index, above };
			save();
		}
		number();
	};
	const restore = () => {
		const stops = engine.stops();
		if (!stops.length) return;
		const find = (key?: string | null) =>
			key ? stops.findIndex((stop) => stop.key === key) : -1;
		const own = find(last.key);
		// Its place: below the row that was above it, unless that row is the
		// one that moved.
		const line = parked ? find(last.above) + 1 : 0;
		const off = (index: number) => Math.abs(index - last.index);
		const at = line && (own < 0 || off(line) <= off(own)) ? line : own;
		const near = stops[Math.min(at < 0 ? last.index : at, stops.length - 1)];
		if (!placed) {
			placed = true;
			if (!last.key || saved.scroll === undefined) {
				const first = stops.find((stop) => stop.kind === "pr") ?? stops[0];
				engine.setCursor((last.key ? near : first) ?? null);
				return;
			}
			window.scrollTo(0, saved.scroll);
		}
		engine.setCursor(near ?? null, { scroll: false });
		near?.el.scrollIntoView({ block: "nearest" });
	};
	// The rows of the visual selection's PRs are marked for CSS; section
	// headings are never part of it.
	let painted: Element[] = [];
	const paint = () => {
		for (const el of painted) el.removeAttribute("data-visual");
		painted = engine.visualAnchor()
			? engine
					.selection()
					.filter((stop) => stop.kind === "pr")
					.map((stop) => stop.el)
			: [];
		for (const el of painted) el.setAttribute("data-visual", "");
		setSelected(engine.visualAnchor() ? painted.length : null);
	};
	// The visual selection starts again from its first row, found by key
	// among the new rows, and ends when that row is gone.
	const reanchor = (key: string) => {
		const from = engine.stops().find((stop) => stop.key === key);
		const cursor = engine.cursor();
		engine.clearVisual();
		if (!from || !cursor) return;
		engine.setCursor(from, { scroll: false });
		engine.toggleVisual();
		engine.setCursor(cursor, { scroll: false });
	};
	// After the rows changed: the stops are read again and the cursor goes
	// back to its row, the visual selection to its first row.
	const rebuild = () => {
		flush();
		const keep = last;
		const anchor = engine.visualAnchor()?.key;
		engine.rebuild();
		last = keep;
		restore();
		if (anchor) reanchor(anchor);
		paint();
		save();
	};

	const prAt = (stop: Stop | null) =>
		stop?.key ? byKey().get(stop.key) : undefined;
	// A stack heading's first PR, the one on the line below it.
	const firstAt = (stop: Stop | null) =>
		stop?.kind === "stack"
			? byKey().get(stop.el.getAttribute("data-first") ?? "")
			: undefined;
	const sectionAt = (stop: Stop | null) => {
		const id = stop?.el.getAttribute("data-section");
		return shown().find((s) => s.id === id);
	};
	const sectionIds = () => shown().map((s) => s.id);
	const withPr = (stop: Stop | null, run: (pr: InboxPR) => void) => {
		const pr = prAt(stop);
		if (!pr) return flash("Move to a PR first");
		run(pr);
	};
	// The PRs a command acts on: the visual selection's, else the one under
	// the cursor.
	const targets = (stop: Stop | null) =>
		(engine.visualAnchor() ? engine.selection() : stop ? [stop] : []).flatMap(
			(s) => prAt(s) ?? [],
		);
	const withPrs = (stop: Stop | null, run: (prs: InboxPR[]) => void) => {
		const prs = targets(stop);
		if (!prs.length)
			return flash(
				engine.visualAnchor() ? "No PRs selected" : "Move to a PR first",
			);
		run(prs);
	};

	// ------------------------------------------------------------ reads

	let alive = true;
	// The closes and reopens GitHub refused that the page has said or that
	// came before it; the daemon took each back already.
	const told = new Set((host.last()?.refused ?? []).map((r) => r.id));
	let first = !host.last();
	const tell = (next: InboxData) => {
		const fresh = (next.refused ?? []).filter((r) => !told.has(r.id));
		for (const r of fresh) told.add(r.id);
		if (first) {
			first = false;
			return;
		}
		if (!fresh.length) return;
		// `u` no longer reopens a PR whose close was refused.
		const kept = new Set(
			fresh.filter((r) => r.kind === "close").map((r) => prKey({ key: r.pr })),
		);
		if (undo?.did === "close") {
			const prs = undo.prs.filter((pr) => !kept.has(prKey(pr)));
			undo = prs.length ? { did: "close", prs } : undefined;
		}
		flash(
			fresh
				.map(
					(r) =>
						`Not ${r.kind === "close" ? "closed" : "reopened"}: ${r.pr.owner}/${r.pr.repo}#${r.pr.number}: ${r.error}`,
				)
				.join("; "),
		);
	};
	// The daemon's inbox: the first, then one at every change.
	const take = (next: InboxData) => {
		if (!alive) return;
		setDaemon(next);
		setError("");
		rebuild();
		tell(next);
	};
	// R: the new inbox comes through follow before this ends.
	const refresh = async () => {
		setRefreshing((n) => n + 1);
		try {
			await host.refresh();
			const inbox = daemon();
			if (alive && inbox)
				flash(
					inbox.failure
						? `Could not read GitHub: ${inbox.failure}`
						: `Read GitHub at ${hm(new Date(inbox.fetchedAt))}`,
				);
		} catch (err) {
			if (!alive) return;
			if (daemon()) flash(`Could not read the inbox: ${errorText(err)}`);
			else setError(errorText(err));
		} finally {
			setRefreshing((n) => n - 1);
		}
	};

	// ------------------------------------------------------------ writes

	let undo: Undo | undefined;
	// Before the writes: the visual selection ends, and the cursor goes to
	// `cursor` if given.
	const begin = (cursor?: string) => {
		engine.clearVisual();
		if (cursor) last = { ...last, key: cursor };
	};
	// Every item's move shows at once; then one write per item, one after
	// another, each move dropped once its write is answered: the daemon's
	// inbox then has it, or, refused, the PR goes back. Each failure keeps
	// its reason.
	const each = async <T extends { pr: InboxPR }>(
		items: readonly T[],
		move: (item: T) => Move,
		run: (item: T) => Promise<void>,
	) => {
		const pending = items.map((item) => ({
			item,
			move: { apply: move(item) },
		}));
		setMoves((m) => [...m, ...pending.map((p) => p.move)]);
		rebuild();
		const done: T[] = [];
		const failed: { pr: InboxPR; why: string }[] = [];
		for (const { item, move } of pending) {
			try {
				await run(item);
				done.push(item);
			} catch (err) {
				failed.push({ pr: item.pr, why: errorText(err) });
			}
			if (!alive) continue;
			setMoves((m) => m.filter((other) => other !== move));
			rebuild();
		}
		return { done, failed };
	};
	// What a write says of the PRs it could not change: one PR's reason
	// alone, or each PR with its reason.
	const failures = (failed: readonly { pr: InboxPR; why: string }[]) =>
		failed.map((f) => `${ref(f.pr)}: ${f.why}`).join("; ");

	// The PRs move and `said` says so at once; a refusal is said once
	// answered. `tail` ends the message.
	const snoozeAll = async (
		items: { pr: InboxPR; input: SnoozeInput }[],
		said: (prs: InboxPR[]) => string,
		cursor?: string,
		tail = "",
	) => {
		const before = undo;
		const at = new Date().toISOString();
		begin(cursor);
		undo = { did: "snooze", items };
		flash(`${said(items.map((item) => item.pr))}${tail}`);
		const { done, failed } = await each(
			items,
			(item) => snoozeMove(item.pr, item.input, at),
			(item) => host.snooze(item.pr, item.input),
		);
		if (!alive || !failed.length) return;
		if (!done.length) {
			undo = before;
			return flash(
				items.length === 1
					? (failed[0]?.why ?? "")
					: `Not snoozed: ${failures(failed)}`,
			);
		}
		undo = { did: "snooze", items: done };
		flash(
			`${said(done.map((item) => item.pr))} Not snoozed: ${failures(failed)}.${tail}`,
		);
	};
	// Each item's input is the snooze it ends, for `u` to give back.
	const wakeAll = async (
		items: { pr: InboxPR; input: SnoozeInput }[],
		said: (prs: InboxPR[]) => string,
		cursor?: string,
	) => {
		const before = undo;
		begin(cursor);
		undo = { did: "wake", items };
		flash(said(items.map((item) => item.pr)));
		const { done, failed } = await each(
			items,
			(item) => wakeMove(item.pr),
			(item) => host.wake(item.pr),
		);
		if (!alive || !failed.length) return;
		if (!done.length) {
			undo = before;
			return flash(
				items.length === 1
					? (failed[0]?.why ?? "")
					: `Not woken: ${failures(failed)}`,
			);
		}
		undo = { did: "wake", items: done };
		flash(
			`${said(done.map((item) => item.pr))} Not woken: ${failures(failed)}`,
		);
	};
	const wakeNow = (prs: InboxPR[]) => {
		const items = prs.flatMap((pr) => {
			const was = pr.snooze;
			if (!was) return [];
			const input: SnoozeInput =
				was.kind === "time"
					? { kind: "time", until: was.until }
					: { kind: "activity" };
			return [{ pr, input }];
		});
		if (!items.length)
			return flash(
				engine.visualAnchor()
					? "No snoozed PR is selected"
					: "The cursor is not on a snoozed PR",
			);
		wakeAll(items, (woke) => {
			const [one] = woke;
			return one && woke.length === 1
				? `Woke ${ref(one)}: back in ${shown().find((s) => s.id === one.group)?.name ?? one.group}`
				: `Woke ${woke.length} PRs: ${names(woke)}`;
		});
	};

	const snoozeCommand: Command = ({ stop, args }) =>
		withPrs(stop, (prs) => {
			const awake = prs.filter((pr) => !pr.snooze);
			if (!awake.length) {
				const [one] = prs;
				return flash(
					one && prs.length === 1
						? `${ref(one)} is already snoozed. :wake brings it back`
						: "Every selected PR is snoozed already. :wake brings them back",
				);
			}
			const arg = args.join(" ");
			const at = new Date();
			const choice = parseWhen(arg || "tomorrow", at);
			if (!choice)
				return flash(
					rejection(arg) ??
						`Not a time: ${arg}. Try 2.5h, 3d, fri, fri 14:00, 16:30, tomorrow or activity`,
				);
			if ("until" in choice && choice.until <= at)
				return flash("That time has passed; pick a later one");
			const left = prs.length - awake.length;
			const input = snoozeInput(choice);
			snoozeAll(
				awake.map((pr) => ({ pr, input })),
				(done) =>
					`Snoozed ${counted(done)} ${describe(choice, at)}${done.length > 1 ? `: ${names(done)}` : ""}.${left ? ` ${left} snoozed already, left as ${left === 1 ? "it was" : "they were"}.` : ""}`,
				undefined,
				press("inbox.undo", "undoes it"),
			);
		});
	const wakeCommand: Command = ({ stop }) => withPrs(stop, wakeNow);

	// Closing is a GitHub write, done at once with no question; `u` right
	// after reopens what it closed. The PRs GitHub does not let the viewer
	// close (viewerCanClose in the last read) are left out before any write,
	// and named.
	const closeCommand: Command = ({ stop }) =>
		withPrs(stop, (prs) => {
			const allowed = prs.filter((pr) => pr.viewerCanClose);
			const refused = prs.filter((pr) => !pr.viewerCanClose);
			if (!allowed.length)
				return flash(
					`GitHub does not let you close ${refused.length === 1 ? names(refused) : `any of ${names(refused)}`}`,
				);
			closeAll(allowed, refused);
		});
	const closeAll = async (allowed: InboxPR[], refused: InboxPR[]) => {
		begin();
		flash(`Closing ${counted(allowed)} on GitHub…`);
		const { done, failed } = await each(
			allowed.map((pr) => ({ pr })),
			({ pr }) => closeMove(pr),
			({ pr }) => host.close(pr),
		);
		if (!alive) return;
		const closed = done.map(({ pr }) => pr);
		const parts = [
			`closed ${closed.length}`,
			refused.length && `${refused.length} not allowed`,
			failed.length && `${failed.length} failed`,
		].filter(Boolean);
		const detail = [
			closed.length && `closed ${names(closed)}`,
			refused.length && `not allowed ${names(refused)}`,
			failed.length && `failed ${failures(failed)}`,
		].filter(Boolean);
		const summary =
			refused.length || failed.length
				? `${parts.join(", ")}: ${detail.join("; ")}`
				: `closed ${counted(closed)} on GitHub${closed.length > 1 ? `: ${names(closed)}` : ""}`;
		const reopens = press(
			"inbox.undo",
			`reopens ${closed.length === 1 ? "it" : "them"}`,
		);
		if (closed.length) undo = { did: "close", prs: closed };
		flash(
			`${summary.charAt(0).toUpperCase()}${summary.slice(1)}${closed.length && reopens ? ` ·${reopens}` : ""}`,
		);
	};

	const undoLast = () => {
		const u = undo;
		if (!u) return flash("Nothing to undo");
		if (u.did === "close") return reopen(u.prs);
		const [first] = u.items;
		const key = first && prKey(first.pr);
		const prs = u.items.map((item) => item.pr);
		if (u.did === "snooze")
			return wakeAll(
				u.items,
				(done) =>
					`Undone: ${counted(done)} ${done.length === 1 ? "is" : "are"} back in the inbox`,
				key,
			);
		const live = u.items.filter(
			(item) => !item.input.until || Date.parse(item.input.until) > Date.now(),
		);
		const ended = prs.filter((pr) => !live.some((item) => item.pr === pr));
		if (!live.length)
			return flash(
				`Not undone: the snooze of ${names(ended)} would have ended already`,
			);
		snoozeAll(
			live,
			(done) =>
				`Undone: ${counted(done)} ${done.length === 1 ? "is" : "are"} snoozed again${ended.length ? `; the snooze of ${names(ended)} would have ended already` : ""}`,
			live[0] && prKey(live[0].pr),
		);
	};
	// Reopens on GitHub the PRs the last close closed. `u` then has nothing
	// to undo: closing again needs dd and its question.
	const reopen = async (prs: InboxPR[]) => {
		const [first] = prs;
		begin(first && prKey(first));
		flash(`Reopening ${counted(prs)} on GitHub…`);
		const { done, failed } = await each(
			prs.map((pr) => ({ pr })),
			({ pr }) => reopenMove(pr),
			({ pr }) => host.reopen(pr),
		);
		if (!alive) return;
		const back = done.map(({ pr }) => pr);
		undo = failed.length
			? { did: "close", prs: failed.map((f) => f.pr) }
			: undefined;
		flash(
			back.length
				? `Reopened ${counted(back)} on GitHub${back.length > 1 ? `: ${names(back)}` : ""}.${failed.length ? ` Not reopened: ${failures(failed)}` : ""}`
				: `Not reopened: ${failures(failed)}`,
		);
	};

	// ---------------------------------------------------- folds, filter

	const fold = (ids: readonly SectionId[], on: boolean, cursor?: string) => {
		setFolds((f) => ({
			...f,
			...Object.fromEntries(ids.map((id) => [id, on])),
		}));
		if (cursor) last = { ...last, key: cursor };
		rebuild();
	};
	const isFolded = (id: SectionId) => folds()[id] === true;
	const applyFilter = (text: string) => {
		setFilter(text);
		rebuild();
	};

	// ---------------------------------------------------- command line

	// The snooze picker's options for the line, and a move through them.
	const options = createMemo(() => {
		const line = snoozeLine();
		return line === null ? [] : pick(snoozeArg(line), new Date());
	});
	const movePick = (dir: 1 | -1) => {
		const n = options().length;
		setPicked((i) => (n ? (i + dir + n) % n : 0));
	};
	const exHooks = {
		input: (line: string) => {
			const next = isSnoozeLine(line) ? line : null;
			if (next !== snoozeLine()) setPicked(0);
			setSnoozeLine(next);
		},
		// After "snooze ", Tab moves through the picker; before it, it
		// completes the command name.
		complete: (line: string, dir: 1 | -1) => {
			if (!/^\s*snooze\s/.test(line)) return engine.completeLine(line);
			movePick(dir);
			return line;
		},
		move: (dir: 1 | -1) => {
			if (snoozeLine() !== null) movePick(dir);
		},
		cancel: () => setSnoozeLine(null),
	};
	// Enter on a :snooze line snoozes until the highlighted option.
	const openLine = (initial: string) =>
		engine.openPrompt(
			":",
			(line) => {
				const option = isSnoozeLine(line) ? options()[picked()] : undefined;
				setSnoozeLine(null);
				engine.runLine(option ? `snooze ${option.line}` : line);
			},
			initial,
			exHooks,
		);

	// -------------------------------------------------------- commands

	const jump =
		(dir: 1 | -1, target: (stop: Stop) => boolean, none: string): Command =>
		({ count }) => {
			const match = engine.findStop(
				engine.cursor(),
				dir,
				target,
				Math.max(1, count),
			);
			if (match) engine.setCursor(match);
			else flash(none);
		};
	const isSection = (stop: Stop) => stop.kind === "section";
	const isNew = (stop: Stop) => stop.groups.has("new");

	const commands: Record<string, Command> = {
		"inbox.line": ({ count }) => {
			const stops = engine.stops();
			const target = count
				? stops[Math.min(count, stops.length) - 1]
				: stops.at(-1);
			if (target) engine.setCursor(target);
		},
		"inbox.nextSection": jump(1, isSection, "No next section"),
		"inbox.prevSection": jump(-1, isSection, "No previous section"),
		"inbox.nextNew": jump(1, isNew, "No more PRs with new activity"),
		"inbox.prevNew": jump(-1, isNew, "No more PRs with new activity"),
		"inbox.activate": ({ stop }) => {
			const pr = prAt(stop) ?? firstAt(stop);
			if (pr) return host.open(pr);
			engine.execute("inbox.fold");
		},
		"inbox.yank": ({ stop }) =>
			withPr(stop, (pr) =>
				navigator.clipboard.writeText(pr.url).then(
					() => flash(`Yanked ${ref(pr)}`),
					() => flash("Could not write to the clipboard"),
				),
			),
		"inbox.rule": ({ stop }) => {
			const section = sectionAt(stop);
			if (section)
				flash(section.rule ? `${section.name}: ${section.rule}` : section.name);
		},
		// In visual mode too: the selection keeps its rows still shown.
		"inbox.fold": ({ stop }) => {
			const id = sectionAt(stop)?.id;
			if (id) fold([id], !isFolded(id), `sec:${id}`);
		},
		"inbox.foldAll": ({ stop }) => {
			const id = sectionAt(stop)?.id;
			fold(sectionIds(), true, id && `sec:${id}`);
		},
		"inbox.unfoldAll": () => fold(sectionIds(), false),
		// When every PR it acts on is snoozed, s wakes them.
		"inbox.snooze": ({ stop }) =>
			withPrs(stop, (prs) =>
				prs.every((pr) => pr.snooze) ? wakeNow(prs) : openLine("snooze "),
			),
		"inbox.close": closeCommand,
		"inbox.toggleSnoozed": () => {
			// Opening puts the cursor on the first snoozed PR shown.
			const folded = isFolded("snoozed");
			const first = data()?.snoozed.find((pr) => byKey().has(prKey(pr)));
			fold(
				["snoozed"],
				!folded,
				folded && first ? prKey(first) : "sec:snoozed",
			);
		},
		"inbox.undo": undoLast,
		"inbox.filter": () => {
			const before = filter();
			engine.openPrompt(
				"/",
				(text) => {
					applyFilter(text.trim());
					if (text.trim())
						flash(
							`Filter: ${text.trim()}.${press("inbox.cancel", "clears it")}`,
						);
				},
				before,
				{
					input: (text) => {
						if (text !== filter()) applyFilter(text);
					},
					cancel: () => applyFilter(before),
				},
			);
		},
		"inbox.ex": () => openLine(""),
		"inbox.refresh": () => {
			refresh();
		},
		"inbox.help": () => setHelp((open) => !open),
		"inbox.palette": () => setPalette((open) => !open),
		"inbox.cancel": () => {
			if (help()) return setHelp(false);
			if (engine.visualAnchor()) return engine.clearVisual();
			if (filter()) {
				applyFilter("");
				return flash("Filter cleared");
			}
			engine.execute("cancel");
		},
	};
	for (const [id, run] of Object.entries(commands))
		engine.defineCommand(id, run);
	const exCommands: Record<string, Command> = {
		snooze: snoozeCommand,
		wake: wakeCommand,
		close: closeCommand,
		refresh: () => {
			refresh();
		},
		noh: () => {
			applyFilter("");
			flash("Filter cleared");
		},
	};
	for (const [name, run] of Object.entries(exCommands))
		engine.defineExCommand(name, run);

	// ------------------------------------------------------------ mount

	const onClick = (ev: MouseEvent) => {
		parked = false;
		if (!(ev.target instanceof Element)) return;
		const row = ev.target.closest("[data-vim-stop]");
		if (!(row instanceof HTMLElement)) return;
		engine.setCursor(row, { scroll: false });
		if (row.getAttribute("data-vim-stop") === "section")
			engine.execute("inbox.fold");
	};
	const onDoubleClick = (ev: MouseEvent) => {
		if (
			ev.target instanceof Element &&
			ev.target.closest('[data-vim-stop="pr"], [data-vim-stop="stack"]')
		)
			engine.execute("inbox.activate");
	};

	onSettled(() => {
		const offs = [
			engine.on("cursor", mark),
			engine.on("stops", number),
			// Not on "stops": a status line memo can read the stops again, and
			// paint writes a signal. rebuild paints.
			engine.on("selection", paint),
			engine.on("mode", paint),
			engine.on("keys", () => {
				parked = false;
			}),
		];
		buffer?.addEventListener("click", onClick);
		buffer?.addEventListener("dblclick", onDoubleClick);
		engine.mount();
		restore();
		// The daemon reads GitHub again while the inbox is followed: no read
		// here but R.
		const unfollow = host.follow({
			inbox: take,
			failure: (message) => {
				if (!alive) return;
				if (daemon()) flash(`Could not read the inbox: ${message}`);
				else setError(message);
			},
		});
		const tick = setInterval(() => setNow(Date.now()), TICK);
		const visible = () => {
			if (document.visibilityState === "visible") setNow(Date.now());
		};
		document.addEventListener("visibilitychange", visible);
		// The reviews column's width comes from the stylesheet, which narrows
		// it in a narrow window; with none (no stylesheet), every mark shows.
		const measure = () => {
			if (!buffer) return;
			const width = Number.parseFloat(
				getComputedStyle(buffer).getPropertyValue("--gv-inbox-reviews"),
			);
			setReviews(Number.isNaN(width) ? Number.POSITIVE_INFINITY : width);
		};
		measure();
		window.addEventListener("resize", measure);
		return () => {
			save(window.scrollY);
			window.removeEventListener("resize", measure);
			alive = false;
			clearTimeout(warming?.timer);
			for (const off of offs) off();
			buffer?.removeEventListener("click", onClick);
			buffer?.removeEventListener("dblclick", onDoubleClick);
			unfollow();
			clearInterval(tick);
			document.removeEventListener("visibilitychange", visible);
			engine.unmount();
		};
	});

	// ----------------------------------------------------------- render

	const right = () => {
		const inbox = data();
		return (
			<>
				<Show when={filter()}>
					<span>/{filter()}</span>
				</Show>
				<Show when={reading()}>
					<span class="gv-inbox-reading">reading GitHub…</span>
				</Show>
				<Show when={inbox?.failure}>
					{(failure) => (
						<span
							class="gv-inbox-failure"
							data-tip={`The last read of GitHub failed: ${failure()}. The list is from ${hm(new Date(inbox?.fetchedAt ?? 0))}.`}
						>
							GitHub: {failure()}
						</span>
					)}
				</Show>
				<span>{inbox?.snoozed.length ?? 0} snoozed</span>
			</>
		);
	};

	return (
		<div class="gv-inbox">
			<div
				class="gv-inbox-buf"
				ref={(el) => {
					buffer = el;
				}}
			>
				<Columns />
				<Show
					when={data()}
					fallback={
						<Show
							when={error()}
							fallback={
								<Note text="Reading your open pull requests from GitHub…" />
							}
						>
							{(text) => (
								<Note
									class="is-error"
									text={`Could not read your pull requests from GitHub: ${text()}${press("inbox.refresh", "tries again.")}`}
								/>
							)}
						</Show>
					}
				>
					{/* Keyed by id, not by object: every read brings new objects,
					    and its rows are updated in place, not built again. */}
					<For each={shown()} keyed={(section) => section.id}>
						{(section, i) => (
							<>
								<Show when={i()}>
									<Blank />
								</Show>
								<SectionView
									section={section()}
									folded={isFolded(section().id)}
									filter={filter()}
									viewer={viewer()}
									now={now()}
									reviews={reviews()}
								/>
							</>
						)}
					</For>
					<Show when={data()?.truncated}>
						<Blank />
						<Note text="GitHub sent only part of the list: some of your open pull requests are not shown." />
					</Show>
				</Show>
				<Blank />
				<Legend />
			</div>
			<Show when={snoozeLine() !== null}>
				<SnoozePicker
					arg={snoozeArg(snoozeLine() ?? "")}
					options={options()}
					picked={picked()}
					prs={targets(engine.cursor())}
				/>
			</Show>
			<Show when={palette()}>
				<Palette
					engine={engine}
					extras={() =>
						commandHelp((name) =>
							name === "snooze" ? openLine("snooze ") : engine.runLine(name),
						)
					}
					omit={["inbox.palette", "inbox.cancel"]}
					open={palette}
					onClose={() => setPalette(false)}
				/>
			</Show>
			<Show when={help()}>
				<Help
					engine={engine}
					extras={() => commandHelp((name) => openLine(`${name} `))}
					open={help}
					onClose={() => setHelp(false)}
				>
					<HelpParts sections={shown()} />
				</Help>
			</Show>
			<Prompt engine={engine} />
			<KeysError
				text={[host.keys?.error, data()?.configError].filter(Boolean).join(" ")}
			/>
			<Statusline
				engine={engine}
				left={() => (
					<Show when={selected() !== null}>
						{selected()} {selected() === 1 ? "PR" : "PRs"} selected
					</Show>
				)}
				where={(stop) => {
					const pr = prAt(stop);
					const first = firstAt(stop);
					const section = sectionAt(stop);
					const at = `${stop.index + 1}/${engine.stops().length}`;
					if (pr) return `${ref(pr)} ${at}`;
					if (first) return `${first.owner}/${first.repo} stack ${at}`;
					return section ? `${section.name} ${at}` : "";
				}}
				right={right}
			/>
			<Tooltip />
		</div>
	);
}

// --------------------------------------------------------------- lines

function Note(props: { text: string; class?: string }) {
	return (
		<div class={`ln note ${props.class ?? ""}`}>
			<span />
			<span>{props.text}</span>
		</div>
	);
}

function Blank() {
	return <div class="ln blank" />;
}

// The column names as a line of their own, held at the top like a winbar.
function Columns() {
	const head = (id: keyof typeof COLUMNS, cls = "") => (
		<span class={cls} data-col={id} data-tip={COLUMNS[id][1]}>
			{COLUMNS[id][0]}
		</span>
	);
	return (
		<div class="ln cols">
			<span />
			<span />
			{head("ref")}
			{head("title")}
			{head("author", "au")}
			{head("reviews")}
			{head("ci", "ci")}
			{head("merge", "mg")}
			{head("doc")}
			{head("size", "sz")}
			{head("age", "ag")}
		</div>
	);
}

function SectionView(props: {
	section: Section;
	folded: boolean;
	filter: string;
	viewer: Person;
	now: number;
	reviews: number;
}) {
	const id = () => props.section.id;
	return (
		<>
			<div
				class={{ ln: true, head: true, closed: props.folded }}
				data-vim-stop="section"
				data-vim-key={`sec:${id()}`}
				data-section={id()}
			>
				<span>{props.folded ? "+" : "-"}</span>
				<span class="h">
					<span data-tip={props.section.rule || undefined}>
						{props.section.name}
					</span>
					{` (${props.section.prs.length})${props.folded ? ` ${"·".repeat(40)}` : ""}`}
				</span>
			</div>
			<Show when={!props.folded}>
				<Show
					when={props.section.prs.length}
					fallback={
						<Note
							text={
								props.filter
									? `no matches for /${props.filter}`
									: "nothing here"
							}
						/>
					}
				>
					<For
						each={lines(id(), props.section.prs)}
						keyed={(line) => ("pr" in line ? prKey(line.pr) : line.group.key)}
					>
						{(line) => (
							<SectionLine
								line={line()}
								section={id()}
								viewer={props.viewer}
								now={props.now}
								reviews={props.reviews}
							/>
						)}
					</For>
				</Show>
			</Show>
		</>
	);
}

// One of a section's lines: a PR, or a GitHub stack's heading with its PRs
// in the section below it.
function SectionLine(props: {
	line: Line;
	section: SectionId;
	viewer: Person;
	now: number;
	reviews: number;
}) {
	const pr = () => ("pr" in props.line ? props.line.pr : undefined);
	const group = () => ("group" in props.line ? props.line.group : undefined);
	const row = (pr: () => InboxPR, member?: () => { last: boolean }) => (
		<Row
			pr={pr()}
			member={member?.()}
			section={props.section}
			viewer={props.viewer}
			now={props.now}
			reviews={props.reviews}
		/>
	);
	return (
		<>
			<Show when={pr()}>{(pr) => row(pr)}</Show>
			<Show when={group()}>
				{(group) => (
					<>
						<StackHead group={group()} section={props.section} />
						<For each={group().prs} keyed={prKey}>
							{(pr, i) =>
								row(pr, () => ({ last: i() === group().prs.length - 1 }))
							}
						</For>
					</>
				)}
			</Show>
		</>
	);
}

// A GitHub stack's heading in a section, the root of its PRs' tree: its
// repository, how many PRs the stack has and how many of them are merged.
// Enter opens the PR below it.
function StackHead(props: { group: StackGroup; section: SectionId }) {
	const first = () => props.group.prs[0];
	return (
		<div
			class="ln stack"
			data-vim-stop="stack"
			data-vim-key={props.group.key}
			data-section={props.section}
			data-first={first() && prKey(first())}
		>
			<span />
			<span class="stk">
				<span class="root" aria-hidden="true">
					┌─{" "}
				</span>
				<span class="name">
					{props.group.owner}/{props.group.repo}
				</span>
				<span> · </span>
				<span>stack {props.group.stack.size}</span>
				<Show when={props.group.stack.merged}>
					{(merged) => (
						<>
							<span> · </span>
							<span class="merged">{merged()} merged</span>
						</>
					)}
				</Show>
			</span>
		</div>
	);
}

function Row(props: {
	pr: InboxPR;
	// Set for a PR under its stack's heading: whether it is the last there.
	member?: { last: boolean };
	section: SectionId;
	viewer: Person;
	now: number;
	// The reviews column's width in characters.
	reviews: number;
}) {
	const pr = () => props.pr;
	const snoozed = () => props.section === "snoozed";
	const fit = createMemo(() =>
		fitReviewers(pr().reviewers, props.viewer, props.reviews),
	);
	const sign = () => {
		const woke = pr().woke;
		if (woke) return { mark: SIGN.woke.mark, tip: wokeSignTip(woke) };
		if (snoozed()) return { mark: SIGN.snoozed.mark, tip: SIGN.snoozed.text };
		if (pr().new) return { mark: SIGN.new.mark, tip: SIGN.new.text };
		return { mark: " ", tip: undefined };
	};
	return (
		<div
			class="ln pr"
			data-vim-stop="pr"
			data-vim-key={prKey(pr())}
			data-vim-group={pr().new ? "new" : undefined}
			data-section={props.section}
			data-woke={pr().woke ? "" : undefined}
		>
			<span class="sg" data-tip={sign().tip}>
				{sign().mark}
			</span>
			<span class="dr" data-tip={pr().isDraft ? DRAFT.text : undefined}>
				{pr().isDraft ? DRAFT.mark : " "}
			</span>
			<span class="rf" data-tip={ref(pr())}>
				<Show
					when={props.member && pr().stack}
					fallback={
						<>
							<span class="rp">{pr().repo}</span>#{pr().number}
						</>
					}
				>
					{(stack) => (
						<>
							<span class={{ tree: true, last: props.member?.last }}>
								{props.member?.last ? "└─ " : "├─ "}
							</span>
							<span class="pos">
								{stack().position}/{stack().size}
							</span>
							<span> #{pr().number}</span>
						</>
					)}
				</Show>
			</span>
			<Show when={pr().woke} fallback={<span class="ttl">{pr().title}</span>}>
				{(woke) => (
					<span class="ttl has-woke">
						<span class="tt">{pr().title}</span>
						<span class="tag woke" data-tip={wokeTip(woke(), props.now)}>
							woke
						</span>
						<span class="why" data-tip={wokeTip(woke(), props.now)}>
							{wokeWhy(woke(), props.viewer)}
						</span>
					</span>
				)}
			</Show>
			<span class="au" data-tip={full(pr().author)}>
				{short(pr().author, props.viewer)}
			</span>
			<span class="revs">
				<For each={fit().shown}>
					{(reviewer, i) => (
						<>
							{i() ? " " : ""}
							<span
								data-state={reviewer.state}
								data-tip={reviewerTip(reviewer)}
							>
								{REVIEW[reviewer.state].mark}
								{reviewerShort(reviewer, props.viewer)}
							</span>
						</>
					)}
				</For>
				<Show when={fit().hidden.length}>
					{(n) => (
						<>
							{fit().shown.length ? " " : ""}
							<span class="more" data-tip={hiddenReviewersTip(fit().hidden)}>
								+{n()}
							</span>
						</>
					)}
				</Show>
			</span>
			<span class="ci" data-ci={pr().ci} data-tip={CI[pr().ci].text}>
				{CI[pr().ci].mark}
			</span>
			<span class="mg" data-m={pr().merge} data-tip={mergeTip(pr())}>
				{MERGE[pr().merge].mark}
			</span>
			<span class="dc" data-d={pr().doc} data-tip={DOC[pr().doc].text}>
				{DOC[pr().doc].mark}
			</span>
			<span class="sz">
				<span class="a">+{pr().additions}</span>/
				<span class="d">-{pr().deletions}</span>
			</span>
			<span class="ag">
				{snoozed() ? wakes(pr()) : ago(pr().updatedAt, props.now)}
			</span>
		</div>
	);
}

// ------------------------------------------------------------ the key

function Explained(props: { key: ExplainKey; text: string }) {
	return (
		<span class="ex" data-tip={EXPLAIN[props.key]}>
			{props.text}
		</span>
	);
}

const REVIEW_STATES = [
	"approved",
	"changes_requested",
	"commented",
	"requested",
] as const;
const DOC_STATES = ["written", "stale", "none"] as const;

// The two lines at the bottom of the buffer: what every mark means, each
// entry explained on hover.
function Legend() {
	return (
		<>
			<div class="ln legend">
				<span />
				<span>
					<Explained key="group.reviews" text="reviews:" />{" "}
					<For each={REVIEW_STATES}>
						{(state, i) => (
							<>
								{i() ? " " : ""}
								<Explained
									key={`review.${state}`}
									text={`${REVIEW[state].mark}${REVIEW[state].legend}`}
								/>
							</>
						)}
					</For>
					{"   "}
					<Explained key="group.doc" text="doc:" />{" "}
					<For each={DOC_STATES}>
						{(state, i) => (
							<>
								{i() ? "  " : ""}
								<Explained
									key={`doc.${state}`}
									text={`${DOC[state].mark} ${DOC[state].legend}`}
								/>
							</>
						)}
					</For>
					{"   "}
					<For each={["new", "woke", "snoozed"] as const}>
						{(sign, i) => (
							<>
								{i() ? "  " : ""}
								<Explained
									key={`sign.${sign}`}
									text={`${SIGN[sign].mark} ${SIGN[sign].legend}`}
								/>
							</>
						)}
					</For>
				</span>
			</div>
			<div class="ln legend">
				<span />
				<span>
					<Explained key="group.merge" text="merge:" />{" "}
					<For each={MERGE_LEGEND}>
						{(state, i) => (
							<>
								{i() ? "  " : ""}
								<Explained
									key={`merge.${state}`}
									text={`${MERGE[state].mark} ${MERGE[state].legend}`}
								/>
							</>
						)}
					</For>
				</span>
			</div>
		</>
	);
}

// The key list's own parts after the keys: the snooze line, filter words,
// what each column's marks mean (the legend's texts) and the sections'
// rules.
function HelpParts(props: { sections: readonly Section[] }) {
	// Keys in kbd; terms (filter words, column names) as plain text.
	const rows = (items: readonly (readonly string[])[], keys = false) => (
		<For each={items}>
			{([term, text]) => (
				<div class="gv-help-row">
					<dt class={{ "gv-inbox-term": !keys }}>
						{keys ? <kbd>{term}</kbd> : term}
					</dt>
					<dd>{text}</dd>
				</div>
			)}
		</For>
	);
	const row = (term: string, text: JSX.Element) => (
		<div class="gv-help-row">
			<dt class="gv-inbox-term">{term}</dt>
			<dd class="gv-inbox-help">{text}</dd>
		</div>
	);
	const marks = <K extends string>(
		states: readonly K[],
		key: (state: K) => ExplainKey,
		mark: (state: K) => string,
		text: (state: K) => string,
		cls: string,
		attr: string,
	) => (
		<For each={states}>
			{(state, i) => (
				<>
					{i() ? "  " : ""}
					<span class="ex" data-tip={EXPLAIN[key(state)]}>
						<span class={cls} {...{ [attr]: state }}>
							{mark(state)}
						</span>
						{text(state)}
					</span>
				</>
			)}
		</For>
	);
	return (
		<>
			<dt class="gv-help-group">On the snooze line</dt>
			{rows(SNOOZE_LINE_HELP, true)}
			<dt class="gv-help-group">Filter words</dt>
			{rows(FILTER_HELP)}
			<dt class="gv-help-group">Columns</dt>
			{row("pr title author", "Repository and number, title, author")}
			{row(
				"reviews",
				marks(
					REVIEW_STATES,
					(s) => `review.${s}`,
					(s) => REVIEW[s].mark,
					(s) => REVIEW[s].text,
					"rv",
					"data-state",
				),
			)}
			{row(
				"ci",
				marks(
					["passed", "failed", "running", "none"] as const,
					(s) => `ci.${s}`,
					(s) => CI[s].mark,
					(s) => ` ${CI[s].text.replace("checks ", "")}`,
					"ci",
					"data-ci",
				),
			)}
			{row(
				"mg",
				<>
					Merge:{" "}
					{marks(
						MERGE_LEGEND,
						(s) => `merge.${s}`,
						(s) => MERGE[s].mark,
						(s) => ` ${MERGE[s].legend}`,
						"mg",
						"data-m",
					)}
				</>,
			)}
			{row(
				"doc",
				marks(
					DOC_STATES,
					(s) => `doc.${s}`,
					(s) => DOC[s].mark,
					(s) => ` ${DOC[s].help}`,
					"dc",
					"data-d",
				),
			)}
			{row(
				"+/- updated",
				"Lines added and removed; time since the last activity (when it wakes, for Snoozed)",
			)}
			{row(
				"sign column",
				<>
					<span class="ex" data-tip={EXPLAIN["sign.new"]}>
						<span class="sg">{SIGN.new.mark}</span> new activity
					</span>
					{"  "}
					<span class="ex" data-tip={EXPLAIN["sign.woke"]}>
						<span class="sg is-woke">{SIGN.woke.mark}</span> woke from a snooze
					</span>
					{"  "}
					<span class="ex" data-tip={EXPLAIN["sign.snoozed"]}>
						<span class="sg">{SIGN.snoozed.mark}</span> snoozed
					</span>
					;{"  "}
					<span class="ex" data-tip={EXPLAIN["merge.draft"]}>
						<span class="dr">{DRAFT.mark}</span> in the next column: draft
					</span>
				</>,
			)}
			<dt class="gv-help-group">Sections</dt>
			<For each={props.sections}>
				{(section) => (
					<div class="gv-help-row">
						<dt class="gv-inbox-term">
							<b>{section.name}</b>
						</dt>
						<dd>{section.rule}</dd>
					</div>
				)}
			</For>
		</>
	);
}

// Above the command line while it holds :snooze: what the PRs are snoozed
// until, for each option the typed text finds (the one Enter picks
// highlighted), or why the text is not a time yet.
function SnoozePicker(props: {
	arg: string;
	options: { line: string; choice: Choice }[];
	picked: number;
	prs: InboxPR[];
}) {
	const now = () => new Date();
	const hint = () => {
		if (props.options.length)
			return `Snooze ${props.prs.length === 1 ? names(props.prs) : `${props.prs.length} PRs`}: ↑↓ Tab move, Enter picks`;
		return rejection(props.arg) ?? "not a time yet";
	};
	return (
		<div class="gv-inbox-wild" data-vim-ignore>
			<span class={{ hint: true, bad: !props.options.length }}>{hint()}</span>
			<For each={props.options}>
				{(option, i) => (
					<span class={{ opt: true, "is-active": i() === props.picked }}>
						<span class="w">{option.line}</span>
						<Show when={"until" in option.choice && option.choice}>
							{(c) => <span class="at">→ {when(c().until, now())}</span>}
						</Show>
					</span>
				)}
			</For>
		</div>
	);
}
