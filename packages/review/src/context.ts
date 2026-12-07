import type { BlockType, Hunk, Thread } from "@graphvim/protocol";
import type { Engine } from "@graphvim/vim";
import {
	type Component,
	createContext,
	createMemo,
	createSignal,
	onCleanup,
	useContext,
} from "solid-js";
import type { BlockProps, BlockViews } from "./blocks/types.ts";
import { sourceKey } from "./code/slice.ts";
import { fileRules } from "./files.ts";
import type { Host } from "./host.ts";
import { visibleTabs } from "./state.ts";
import { anchorKey, anchorThreads, isCollapsed } from "./threads/logic.ts";

// A comment editor: under the row whose stop key is `at`, or floating over
// the page when `at` is null.
export type EditorState = {
	at: string | null;
	// Drafts are kept per draft key, so reopening an editor restores them.
	draft: string;
	title: string;
	placeholder: string;
	submit(body: string): Promise<void>;
};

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
	const anchored = createMemo(() =>
		anchorThreads(host.live()?.threads ?? [], docHunks()),
	);

	const rules = host.files ?? fileRules([]);
	const [reviewed, setReviewed] = createSignal(
		host.storage.get("reviewed") ?? {},
	);
	const [folds, setFolds] = createSignal(host.storage.get("folds") ?? {});
	const [zooms, setZooms] = createSignal(host.storage.get("zooms") ?? {});
	// Another browser tab on the same PR marks hunks and folds too; its marks
	// show here as it makes them.
	const unsubscribe = host.storage.onChange?.(() => {
		setReviewed(host.storage.get("reviewed") ?? {});
		setFolds(host.storage.get("folds") ?? {});
	});
	if (unsubscribe) onCleanup(unsubscribe);
	const [toggled, setToggled] = createSignal<ReadonlySet<string>>(new Set());
	const [editor, setEditor] = createSignal<EditorState | null>(null);
	const [posting, setPosting] = createSignal<ReadonlySet<string>>(new Set());
	const [notes, setNotes] = createSignal<Readonly<Record<string, string>>>({});
	const [inspected, setInspected] = createSignal<Inspected | null>(null);
	const [pinned, setPinned] = createSignal(false);
	// The tab shown as it was before its last change (gb), if any.
	const [comparing, setComparing] = createSignal<string | null>(null);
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
		thread: (id: string) => host.live()?.threads.find((t) => t.id === id),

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
		toggleThread(id: string) {
			setToggled(toggleIn(toggled(), id, !toggled().has(id)));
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
		drafts: new Map<string, string>(),
		// The placeholders of image uploads still running, per draft key.
		uploading: new Map<string, Set<string>>(),
		// The draft keys whose comment is being posted, and the note each
		// draft's editor shows (a refusal, a file that is not an image). Kept
		// with the drafts, so an editor re-rendered meanwhile shows them.
		isPosting: (draft: string) => posting().has(draft),
		setPosting(draft: string, on: boolean) {
			setPosting((set) => toggleIn(set, draft, on));
		},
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

		history: (tab: string) => host.snapshot().history?.[tab],
		comparing,
		setComparing,
	};
}

export type ReviewState = ReturnType<typeof createReviewState>;

export const ReviewContext = createContext<ReviewState>();

export const useReview = () => useContext(ReviewContext);
