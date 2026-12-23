import type {
	BlockType,
	Hunk,
	OutboxEntry,
	OutboxWrite,
	SuggestionReply,
	TabHistory,
	Thread,
} from "@graphvim/protocol";
import type { Engine } from "@graphvim/vim";
import {
	action,
	type Component,
	createContext,
	createEffect,
	createMemo,
	createOptimistic,
	createSignal,
	onCleanup,
	useContext,
} from "solid-js";
import type { BlockProps, BlockViews } from "./blocks/types.ts";
import { sourceKey } from "./code/slice.ts";
import { fileRules } from "./files.ts";
import type { Host } from "./host.ts";
import { applyOutbox, applyReviews, mergeEntries } from "./outbox.ts";
import { visibleTabs } from "./state.ts";
import {
	anchorKey,
	anchorRows,
	isCollapsed,
	placeThreads,
} from "./threads/logic.ts";
import {
	collectSuggestions,
	type Decision,
	decisionOf,
	placeSuggestions,
} from "./threads/suggestions.ts";

// A comment editor: under the row whose stop key is `at`, or floating over
// the page when `at` is null.
export type EditorState = {
	at: string | null;
	// Drafts are kept per draft key, so reopening an editor restores them.
	draft: string;
	title: string;
	placeholder: string;
	// The text it starts with when the draft has none.
	initial?: string;
	submit(body: string): Promise<void>;
};

// How long a version put back shows before the page's stream has it; then
// the page shows what the daemon has.
const CONFIRM_TIMEOUT = 10_000;

// The contract whose referenced types the inspector shows, and the type to
// bring into view.
type Inspected = { block: string; node: string; type?: string };

// The state every view shares: lookups into the snapshot, live threads, and
// the user's reviewed marks, folds and open threads. The block views come in
// from the caller, so the views can render nested blocks through this state
// without importing their own registry.
export function createReviewState(host: Host, views: BlockViews) {
	// The snapshot's parts, each read through a memo of its own: a new
	// snapshot that keeps a part's object (the host keeps unchanged ones)
	// re-runs nothing built from that part, so its views keep their elements.
	const docHunks = createMemo(() => host.snapshot().hunks);
	const docFiles = createMemo(() => host.snapshot().files);
	const docTabs = createMemo(() => host.snapshot().tabs);
	const docIssues = createMemo(() => host.snapshot().issues);
	const hunks = createMemo(
		() => new Map(docHunks().map((hunk) => [hunk.id, hunk])),
	);
	const files = createMemo(
		() => new Map(docFiles().map((file) => [file.path, file])),
	);
	// The writes this page made that the daemon has not answered yet; once
	// it has, its outbox holds them (see Host.outbox).
	const [local, setLocal] = createSignal<readonly OutboxEntry[]>([]);
	// The failed writes sent again or dismissed whose answer has not come:
	// one sent again shows as pending, one dismissed is gone, until the
	// daemon's outbox has it or, refused, the failed write is back.
	const [settling, setSettling] = createOptimistic<
		Readonly<Record<string, "retry" | "dismiss">>
	>({});
	const entries = createMemo(() =>
		mergeEntries(host.outbox?.()?.entries ?? [], local()).flatMap(
			(entry): OutboxEntry[] => {
				const to = entry.state === "failed" && settling()[entry.id];
				if (!to) return [entry];
				return to === "retry" ? [{ ...entry, state: "pending" }] : [];
			},
		),
	);
	// What the page shows: GitHub's live state with the writes not in it yet.
	const live = createMemo(() => applyOutbox(host.live(), entries()));
	// The PR's reviewers, from its status, with the viewer's reviews not in
	// it yet.
	const reviewers = createMemo(() =>
		applyReviews(
			host.snapshot().pr.status.reviewers,
			host.live()?.viewer,
			entries(),
		),
	);
	// Where threads can sit, from the hunks alone; the threads go there at
	// every change to them.
	const rows = createMemo(() => anchorRows(docHunks()));
	const anchored = createMemo(() =>
		placeThreads(live()?.threads ?? [], rows()),
	);

	const rules = host.files ?? fileRules([]);
	const [reviewed, setReviewed] = createSignal(
		host.storage.get("reviewed") ?? {},
	);
	const [folds, setFolds] = createSignal(host.storage.get("folds") ?? {});
	const [zooms, setZooms] = createSignal(host.storage.get("zooms") ?? {});
	const [decisions, setDecisions] = createSignal(
		host.storage.get("suggestions") ?? {},
	);
	const [edits, setEdits] = createSignal(host.storage.get("edits") ?? {});
	const [replies, setReplies] = createSignal(host.storage.get("replies") ?? {});
	// Another browser tab on the same PR marks hunks, folds and suggestions
	// too; its marks show here as it makes them.
	const unsubscribe = host.storage.onChange?.(() => {
		setReviewed(host.storage.get("reviewed") ?? {});
		setFolds(host.storage.get("folds") ?? {});
		setDecisions(host.storage.get("suggestions") ?? {});
		setEdits(host.storage.get("edits") ?? {});
		setReplies(host.storage.get("replies") ?? {});
	});
	if (unsubscribe) onCleanup(unsubscribe);
	const [toggled, setToggled] = createSignal<ReadonlySet<string>>(new Set());
	const [editor, setEditor] = createSignal<EditorState | null>(null);
	const [notes, setNotes] = createSignal<Readonly<Record<string, string>>>({});
	const [inspected, setInspected] = createSignal<Inspected | null>(null);
	const [pinned, setPinned] = createSignal(false);
	// The tab shown as it was before its last change (gb), if any.
	const [comparing, setComparing] = createSignal<string | null>(null);
	// The version of each tab put back last (undo, redo) that the daemon's
	// document does not show yet, with the tab's history when it was asked:
	// each until a later document shows it (one undone and redone may show
	// it still, with the undo yet to come), the daemon refuses or the wait
	// times out. A plain signal, not an action, so waiting on the document
	// holds up nothing.
	type Asked = { to: number; from: TabHistory | undefined };
	const [versions, setVersions] = createSignal<Readonly<Record<string, Asked>>>(
		{},
	);
	const unset = (tab: string, asked: Asked) =>
		setVersions((all) => {
			if (all[tab] !== asked) return all;
			const { [tab]: _, ...rest } = all;
			return rest;
		});
	createEffect(
		() => {
			const history = host.snapshot().history;
			return Object.entries(versions()).filter(
				([tab, asked]) =>
					history?.[tab] !== asked.from && history?.[tab]?.shown === asked.to,
			);
		},
		(shown) => {
			for (const [tab, asked] of shown) unset(tab, asked);
		},
	);
	// The editor that takes focus when it mounts, and the selection it gets:
	// one being opened, or one that had focus when an update re-rendered it.
	// Any other editor mounting (re-rendered by a new document) leaves focus
	// where it is.
	let focusing: { draft: string; selection?: [number, number] } | null = null;
	// Set by the surface; absent when views render without one (stories,
	// tests).
	let engine: Engine | undefined;
	const [tab, setTab] = createSignal(
		() => host.storage.get("tab") ?? host.snapshot().tabs[0]?.id ?? "",
	);
	const tabs = createMemo(() =>
		visibleTabs({ tabs: docTabs(), issues: docIssues() }),
	);
	// The suggested comments of every tab, and the rows of the diff they sit
	// under: a suggestion shows in every diff that has its lines.
	const suggestions = createMemo(() => collectSuggestions(tabs()));
	const placed = createMemo(() =>
		placeSuggestions(suggestions().values(), rows()),
	);
	// Each with the body the user gave it, if any.
	const edited = createMemo(() => {
		const bodies = new Map(Object.entries(edits()));
		return new Map(
			[...suggestions()].map(([id, item]) => {
				const body = bodies.get(id);
				return [id, body === undefined ? item : { ...item, body }];
			}),
		);
	});
	const putReply = (id: string, reply: SuggestionReply) => {
		// Built on what was stored, which holds another tab's replies too.
		const next = { ...host.storage.get("replies"), [id]: reply };
		setReplies(next);
		host.storage.set("replies", next);
	};
	// The tab shown: the chosen one, or the first when that one is gone or
	// hidden.
	const activeIndex = createMemo(() =>
		Math.max(
			0,
			tabs().findIndex((t) => t.id === tab()),
		),
	);

	const toggleIn = (set: ReadonlySet<string>, key: string, on: boolean) => {
		const next = new Set(set);
		if (on) next.add(key);
		else next.delete(key);
		return next;
	};

	return {
		host,
		// Indexing with a type parameter keeps the view and its block's type
		// together, so a block of any type renders without a cast.
		view: <T extends BlockType>(type: T): Component<BlockProps<T>> =>
			views[type],
		hunk: (id: string) => hunks().get(id),
		file: (path: string) => files().get(path),
		source: (side: string, path: string, lines: readonly number[]) =>
			host.snapshot().sources[sourceKey(side, path, lines)],
		threadsAt: (side: string, line: number, path: string): Thread[] =>
			anchored().byAnchor.get(anchorKey(side, line, path)) ?? [],
		orphans: () => anchored().orphans,
		thread: (id: string) => live()?.threads.find((t) => t.id === id),

		suggestions: () => [...edited().values()],
		suggestion: (id: string) => edited().get(id),
		suggestionsAt: (side: string, line: number, path: string) =>
			placed().get(anchorKey(side, line, path)) ?? [],
		decision: (id: string) => decisionOf(decisions(), id),
		decide(ids: readonly string[], decision: Decision) {
			// Built on what was stored, which holds another tab's decisions too.
			const next = {
				...host.storage.get("suggestions"),
				...Object.fromEntries(ids.map((id) => [id, decision])),
			};
			setDecisions(next);
			host.storage.set("suggestions", next);
			// Each shows as its new decision starts: denied, only its head.
			setToggled((all) => new Set([...all].filter((id) => !ids.includes(id))));
		},
		isEdited: (id: string) =>
			edited().get(id)?.body !== suggestions().get(id)?.body,
		edit(id: string, body: string) {
			// Built on what was stored, which holds another tab's edits too.
			const next = { ...host.storage.get("edits"), [id]: body };
			setEdits(next);
			host.storage.set("edits", next);
		},
		// The user's replies to a suggestion, oldest first.
		repliesTo: (id: string) =>
			Object.entries(replies())
				.filter(([, reply]) => reply.suggestion === id && reply.body)
				.sort(([, a], [, b]) => a.at.localeCompare(b.at))
				.map(([id, reply]) => ({ ...reply, id })),
		addReply: (suggestion: string, body: string) =>
			putReply(crypto.randomUUID(), {
				suggestion,
				body,
				at: new Date().toISOString(),
			}),
		// Rewrites one of them, or with no body deletes it.
		setReply(id: string, body: string) {
			const reply = replies()[id];
			if (reply) putReply(id, { ...reply, body });
		},

		live,
		reviewers,
		// The PR's writes to GitHub that failed: rolled back, with GitHub's
		// message, until dismissed or sent again.
		failed: () => entries().filter((entry) => entry.state === "failed"),
		// Writes not yet sent, a comment on the PR's conversation among them,
		// which the page shows nowhere else.
		sending: () =>
			entries().filter(
				(entry) => entry.state === "pending" || entry.state === "sending",
			).length,
		// Shows write at once, as live will be once GitHub has it, and sends
		// it with send, the host's mutation for it, given the write's id. The
		// page's own entry goes when send settles: once the daemon took it,
		// its outbox shows it; when refused, the caller says why.
		queue(write: OutboxWrite, send: (id: string) => Promise<void>) {
			const id = crypto.randomUUID();
			setLocal((all) => [
				...all,
				{
					...write,
					id,
					pr: host.snapshot().pr.key,
					state: "pending",
					at: new Date().toISOString(),
				},
			]);
			const drop = () => {
				setLocal((all) => all.filter((entry) => entry.id !== id));
			};
			return send(id).then(drop, (err: unknown) => {
				drop();
				throw err;
			});
		},

		// Sends a failed write again (retry) or drops it (dismiss) with send,
		// the host's mutation for it, showing the outcome at once; the daemon
		// answers with its outbox. Rejects with the daemon's message.
		settle: action(function* (
			id: string,
			to: "retry" | "dismiss",
			send: () => Promise<void>,
		) {
			setSettling((all) => ({ ...all, [id]: to }));
			yield send();
		}),

		// What the config file's rules make of a file: whether it starts
		// folded, and whether its hunks count as reviewed until marked.
		fileRule: (path: string) => rules.resolve(path),
		// The user's mark, else the file's rule.
		isReviewed: (hunk: Hunk) =>
			reviewed()[hunk.id] ?? rules.resolve(hunk.path).reviewed,
		setReviewed(hunk: Hunk, on: boolean) {
			// Built on what was stored, which holds another tab's marks too.
			const next = { ...host.storage.get("reviewed"), [hunk.id]: on };
			setReviewed(next);
			host.storage.set("reviewed", next);
		},

		isFolded: (key: string, initial: boolean) => folds()[key] ?? initial,
		setFolded(key: string, folded: boolean) {
			// Built on what was stored: a signal read before the next flush
			// still gives the old value, and zM sets many folds in one go.
			const next = { ...host.storage.get("folds"), [key]: folded };
			setFolds(next);
			host.storage.set("folds", next);
		},

		zoom: (graph: string) => zooms()[graph] ?? 1,
		setZoom(graph: string, zoom: number) {
			const next = { ...host.storage.get("zooms"), [graph]: zoom };
			setZooms(next);
			host.storage.set("zooms", next);
		},

		isCollapsed: (thread: Thread) => isCollapsed(thread, toggled()),
		// A denied suggestion starts collapsed, as a resolved thread does.
		isSuggestionCollapsed: (id: string) =>
			(decisionOf(decisions(), id) === "denied") !== toggled().has(id),
		toggleThread(id: string) {
			setToggled((all) => toggleIn(all, id, !all.has(id)));
		},

		editor,
		openEditor(state: EditorState) {
			focusing = { draft: state.draft };
			// An editor opened starts without the note it showed before.
			setNotes((all) => ({ ...all, [state.draft]: "" }));
			setEditor(state);
		},
		closeEditor: () => setEditor(null),
		// Asks the next editor of `draft` to mount to take focus.
		keepFocus(draft: string, selection: [number, number]) {
			const request = { draft, selection };
			focusing = request;
			// Only the re-render under way: an editor that comes back later (its
			// tab shown again) does not take focus.
			queueMicrotask(() => {
				if (focusing === request) focusing = null;
			});
		},
		// Whether an editor of `draft` mounting takes focus, and with what
		// selection; a request is taken once.
		takeFocus(draft: string) {
			const take = focusing?.draft === draft ? focusing : null;
			if (take) focusing = null;
			return take;
		},
		drafts: host.buffer?.drafts ?? new Map<string, string>(),
		// The placeholders of image uploads still running, per draft key.
		uploading: host.buffer?.uploading ?? new Map<string, Set<string>>(),
		// The note each draft's editor shows (a refusal, a file that is not
		// an image). Kept with the drafts, so an editor re-rendered meanwhile
		// shows it.
		note: (draft: string) => notes()[draft] ?? "",
		setNote(draft: string, text: string) {
			setNotes((all) => ({ ...all, [draft]: text }));
		},

		tabs,
		activeIndex,
		setTab(id: string) {
			setTab(id);
			host.storage.set("tab", id);
		},
		issues: (block: string) =>
			host
				.snapshot()
				.issues.filter(
					(issue) =>
						issue.tab === tabs()[activeIndex()]?.id && issue.block === block,
				),
		readOnly: () => !host.mutations,

		engine: () => engine,
		attach(next: Engine) {
			engine = next;
		},

		inspected,
		inspect: (target: Inspected) => setInspected(target),
		closeInspector: () => setInspected(null),
		pinned,
		setPinned,

		// A tab's history, showing the version put back last at once.
		history: (tab: string) => {
			const history = host.snapshot().history?.[tab];
			const asked = versions()[tab];
			return history && asked ? { ...history, shown: asked.to } : history;
		},
		// Puts version `to` of a tab back with send, the host's mutation for
		// it: shown at once, until the daemon's document shows it. Rejects
		// with the daemon's message.
		showVersion(tab: string, to: number, send: () => Promise<void>) {
			const asked = { to, from: host.snapshot().history?.[tab] };
			setVersions((all) => ({ ...all, [tab]: asked }));
			const timer = setTimeout(() => unset(tab, asked), CONFIRM_TIMEOUT);
			return send().catch((err: unknown) => {
				clearTimeout(timer);
				unset(tab, asked);
				throw err;
			});
		},
		comparing,
		setComparing,
	};
}

export type ReviewState = ReturnType<typeof createReviewState>;

export const ReviewContext = createContext<ReviewState>();

export const useReview = () => useContext(ReviewContext);
