import type { Snapshot, View, ViewInput } from "@graphvim/protocol";
import type { Storage, UiState } from "./host.ts";

// A change to the view state: the entries of each map that changed, and the
// tab. The daemon merges it in the same way (doc.Store.PatchView).
type Patch = Partial<UiState>;

// Sends a patch to wherever the view is kept (the daemon). Resolves with the
// view written, or undefined when the write was refused and is not to be
// tried again; a rejection is tried again later. keepalive: the page is
// going away, and the write must outlive it.
export type SendView = (
	input: ViewInput,
	keepalive: boolean,
) => Promise<View | undefined>;

// The tab, cursors and zooms change with every move, so they wait this long
// for the moves to stop before they are sent; marks, folds, decisions, edits
// and replies go at once.
export const VIEW_DELAY_MS = 300;
const delayed = new Set<keyof UiState>(["tab", "cursors", "zooms"]);
const RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;

export const mergeView = <T extends Patch>(into: T, patch: Patch): T => ({
	...into,
	...(patch.reviewed && { reviewed: { ...into.reviewed, ...patch.reviewed } }),
	...(patch.folds && { folds: { ...into.folds, ...patch.folds } }),
	...(patch.tab ? { tab: patch.tab } : {}),
	...(patch.cursors && { cursors: { ...into.cursors, ...patch.cursors } }),
	...(patch.zooms && { zooms: { ...into.zooms, ...patch.zooms } }),
	...(patch.suggestions && {
		suggestions: { ...into.suggestions, ...patch.suggestions },
	}),
	...(patch.edits && { edits: { ...into.edits, ...patch.edits } }),
	...(patch.replies && { replies: { ...into.replies, ...patch.replies } }),
});

// The entries of `after` that are not `before`'s. The page never removes an
// entry: each is a choice the user made.
const entries = <V>(
	before: Record<string, V> | undefined,
	after: Record<string, V> | undefined,
) => {
	const out = Object.entries(after ?? {}).filter(([k, v]) => before?.[k] !== v);
	return out.length ? Object.fromEntries(out) : undefined;
};

const changes = (before: Patch, after: Patch): Patch => ({
	reviewed: entries(before.reviewed, after.reviewed),
	folds: entries(before.folds, after.folds),
	tab: after.tab !== before.tab ? after.tab : undefined,
	cursors: entries(before.cursors, after.cursors),
	zooms: entries(before.zooms, after.zooms),
	suggestions: entries(before.suggestions, after.suggestions),
	edits: entries(before.edits, after.edits),
	replies: entries(before.replies, after.replies),
});

const isEmpty = (patch: Patch) =>
	Object.values(patch).every((value) => value === undefined);

// The view state of one PR, kept by `send`'s end and changed here at once.
// What is shown is the newest view of the PR's generation the page has (the
// one the document came with, `receive`d events, the answers to its writes;
// the highest rev wins whichever way it came), with the writes not yet
// answered on top. A write goes once the one before it is answered, so they
// are applied in order; `flush(true)` sends what waits at once, for a page
// going away. `follow` is given each document the page loads: one of another
// generation brings the view of that generation, and what was written for
// the old one is dropped, since it names the old generation's hunks.
// `current` is the view shown.
export function createViewStorage(
	initial: Pick<Snapshot, "pr" | "view">,
	send: SendView,
) {
	const none = (generation: string): View => ({ generation, rev: 0 });
	let base = initial.view ?? none(initial.pr.generation);
	// The newest view seen of another generation, which a document the page
	// loads next may be of.
	let ahead: View | undefined;
	let pending: Patch = {};
	const inflight = new Set<Patch>();
	let busy = false;
	let state: Patch = mergeView({}, base);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let delay = RETRY_MS;
	const listeners = new Set<() => void>();

	const recompute = () => {
		const before = JSON.stringify(state);
		state = [base, ...inflight, pending].reduce<Patch>(mergeView, {});
		if (JSON.stringify(state) !== before)
			for (const listener of listeners) listener();
	};

	const receive = (view: View) => {
		if (view.generation !== base.generation) {
			if (view.generation !== ahead?.generation || view.rev > ahead.rev)
				ahead = view;
			return;
		}
		if (view.rev <= base.rev) return;
		base = view;
		recompute();
	};

	const flush = (keepalive = false) => {
		clearTimeout(timer);
		timer = undefined;
		if (isEmpty(pending) || (busy && !keepalive)) return;
		const patch = pending;
		pending = {};
		inflight.add(patch);
		if (!keepalive) busy = true;
		const { generation } = base;
		// Whether the page still follows the generation written to.
		const done = () => {
			inflight.delete(patch);
			if (!keepalive) busy = false;
			return generation === base.generation;
		};
		send({ generation, ...patch }, keepalive).then(
			(view) => {
				if (!done()) return flush();
				delay = RETRY_MS;
				if (view) receive(view);
				// The patch left inflight even when the answer is older than
				// a view received meanwhile.
				recompute();
				if (!isEmpty(pending)) flush();
			},
			() => {
				if (!done()) return flush();
				// What changed since stays newer than the write that failed.
				pending = mergeView(patch, pending);
				clearTimeout(timer);
				timer = setTimeout(flush, delay);
				delay = Math.min(delay * 2, MAX_RETRY_MS);
			},
		);
	};

	const storage: Storage = {
		get: (name) => state[name],
		set: (name, value) => {
			const next = { ...state, [name]: value };
			pending = mergeView(pending, changes(state, next));
			state = next;
			if (!delayed.has(name)) return flush();
			clearTimeout(timer);
			timer = setTimeout(flush, VIEW_DELAY_MS);
		},
		onChange: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};

	const follow = (next: Pick<Snapshot, "pr" | "view">) => {
		const view = next.view ?? none(next.pr.generation);
		if (view.generation === base.generation) return receive(view);
		base =
			ahead?.generation === view.generation && ahead.rev > view.rev
				? ahead
				: view;
		ahead = undefined;
		pending = {};
		inflight.clear();
		clearTimeout(timer);
		timer = undefined;
		recompute();
	};

	// The view shown, under the newest rev received: what the page leaves
	// for its next visit, which the daemon's newer view replaces.
	const current = (): View => ({
		...state,
		generation: base.generation,
		rev: base.rev,
	});

	return { storage, receive, follow, flush, current };
}

// View state that lives as long as the page: an exported file's, or one
// rendered off-screen.
export const memoryStorage = (): Storage => {
	let state: Patch = {};
	return {
		get: (name) => state[name],
		set: (name, value) => {
			state = { ...state, [name]: value };
		},
	};
};
