import { createInlineEngines } from "@graphvim/engines/live";
import type {
	Checkout,
	Comment,
	Live,
	Snapshot,
	Thread,
	View,
} from "@graphvim/protocol";
import {
	type ConnectionState,
	createViewStorage,
	type Host,
	mergeView,
} from "@graphvim/review";
import type { Keymap } from "@graphvim/vim";
import { createSignal } from "solid-js";
import { live as fixtureLive } from "./live.ts";
import { snapshot as fixtureSnapshot } from "./snapshot.ts";

export type FixtureOptions = {
	snapshot?: Snapshot;
	// null: no live state (an exported file, or before the first event).
	live?: Live | null;
	connection?: ConnectionState;
	// No mutations, so the page is read-only.
	readOnly?: boolean;
	// Mutations fail with this message, to show the editor's error.
	fail?: string;
	// The config file's keys (see keys.ts).
	keys?: Keymap;
	// The daemon's checkout of the PR; absent: the daemon has not said.
	checkout?: Checkout;
};

const engines = createInlineEngines();

// The story's UI state on a daemon in the browser, kept as the app's daemon
// keeps a PR's (apps/web/src/host/storage.ts, which Storybook may not
// import, wires the same createViewStorage to it): localStorage under the
// story id is its disk, so a reload reads the view back; a write is merged
// as the daemon merges it, one rev on, and goes to the story's other pages
// (other browser tabs) through a BroadcastChannel, as the daemon's `view`
// events do. What waits is sent as the page goes away, as the app does.
function storyStorage(snapshot: Snapshot) {
	const key = `graphvim-story:${new URLSearchParams(location.search).get("id")}`;
	const { generation } = snapshot.pr;
	const read = () => {
		const stored: View | null = JSON.parse(localStorage.getItem(key) ?? "null");
		return stored?.generation === generation ? stored : undefined;
	};
	const channel = new BroadcastChannel(key);
	const view = createViewStorage(
		{ pr: snapshot.pr, view: read() },
		async ({ generation: written, ...patch }) => {
			if (written !== generation) return undefined;
			const stored = read() ?? { generation, rev: 0 };
			const next = mergeView({ ...stored, rev: stored.rev + 1 }, patch);
			localStorage.setItem(key, JSON.stringify(next));
			channel.postMessage(next);
			return next;
		},
	);
	channel.onmessage = (ev) => view.receive(ev.data);
	window.addEventListener("pagehide", () => view.flush(true));
	return view.storage;
}

// An in-memory host: inline engines, local storage, and mutations that
// change the in-memory `Live` so stories are interactive.
export function createFixtureHost(options: FixtureOptions = {}): Host {
	const [snapshot, setSnapshot] = createSignal(
		options.snapshot ?? fixtureSnapshot,
	);
	// The e2e script dispatches this to deliver the document again, as the
	// server does on a `doc` event; the surface re-renders the tab.
	window.addEventListener("graphvim-story:doc", () =>
		setSnapshot(structuredClone(snapshot())),
	);
	const [live, setLive] = createSignal(
		options.live === null ? undefined : (options.live ?? fixtureLive),
	);
	const [connection] = createSignal<ConnectionState>(
		options.connection ?? (options.live === null ? "offline" : "live"),
	);
	let ids = 0;
	const failures = new Set<(message: string) => void>();

	const viewer = () => live()?.viewer ?? "you";
	const comment = async (body: string): Promise<Comment> => ({
		id: `new-${++ids}`,
		bodyHTML: await engines.markdown({ text: body }),
		createdAt: new Date().toISOString(),
		url: "",
		state: "PENDING",
		author: { login: viewer() },
	});
	// Waits a little like a server would, then changes the threads.
	const change = async (update: (threads: Thread[]) => Thread[]) => {
		await new Promise((resolve) => setTimeout(resolve, 150));
		if (options.fail) throw new Error(options.fail);
		const current = live();
		if (current) setLive({ ...current, threads: update(current.threads) });
	};
	const onThread = (id: string, update: (thread: Thread) => Thread) =>
		change((threads) =>
			threads.map((thread) => (thread.id === id ? update(thread) : thread)),
		);

	return {
		snapshot,
		live,
		checkout: () => options.checkout,
		connection,
		engines,
		storage: storyStorage(options.snapshot ?? fixtureSnapshot),
		onFailure: (listener) => {
			failures.add(listener);
			return () => failures.delete(listener);
		},
		download: () => {
			for (const fn of failures) fn("download is not wired in Storybook");
		},
		// The story has no inbox: the root element says the page went there.
		home: () => {
			document.documentElement.dataset.home = "";
		},
		keys: options.keys,
		mutations: options.readOnly
			? undefined
			: {
					addThread: async (input) => {
						const first = await comment(input.body);
						await change((threads) => [
							...threads,
							{
								id: `thread-${++ids}`,
								isResolved: false,
								isOutdated: false,
								path: input.path,
								diffSide: input.side,
								line: input.line,
								startLine: input.startLine,
								originalLine: input.line,
								originalStartLine: input.startLine,
								comments: { nodes: [first] },
							},
						]);
					},
					addReply: async (id, input) => {
						const reply = await comment(input.body);
						await onThread(id, (thread) => ({
							...thread,
							comments: { nodes: [...thread.comments.nodes, reply] },
						}));
					},
					resolveThread: (id, input) =>
						onThread(id, (thread) => ({
							...thread,
							isResolved: input.resolved,
						})),
					deleteComment: (id) =>
						change((threads) =>
							threads
								.map((thread) => ({
									...thread,
									comments: {
										nodes: thread.comments.nodes.filter((c) => c.id !== id),
									},
								}))
								.filter((thread) => thread.comments.nodes.length > 0),
						),
					addComment: async () => {
						await change((threads) => threads);
					},
					submitReview: async (input) => {
						await change((threads) =>
							threads.map((thread) => ({
								...thread,
								comments: {
									nodes: thread.comments.nodes.map((c) => ({
										...c,
										state: "SUBMITTED",
									})),
								},
							})),
						);
						const current = live();
						const state: Record<typeof input.event, Live["viewerReview"]> = {
							APPROVE: "APPROVED",
							REQUEST_CHANGES: "CHANGES_REQUESTED",
							COMMENT: "COMMENTED",
						};
						if (current)
							setLive({ ...current, viewerReview: state[input.event] });
					},
					attach: (file) =>
						new Promise((resolve, reject) => {
							const reader = new FileReader();
							reader.onload = () =>
								resolve(`![${file.name}](${String(reader.result)})`);
							reader.onerror = () => reject(reader.error);
							reader.readAsDataURL(file);
						}),
					// Puts the version back in memory, as the daemon does on disk.
					showVersion: async (tab, version) => {
						const current = snapshot();
						const history = current.history?.[tab];
						if (!history) throw new Error(`tab ${tab} has no history`);
						const target = history.versions[version]?.tab;
						const tabs = !target
							? current.tabs.filter((t) => t.id !== tab)
							: current.tabs.some((t) => t.id === tab)
								? current.tabs.map((t) => (t.id === tab ? target : t))
								: [...current.tabs, target];
						setSnapshot({
							...current,
							tabs,
							history: {
								...current.history,
								[tab]: { ...history, shown: version },
							},
						});
					},
				},
	};
}
