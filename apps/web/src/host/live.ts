import type { Outbox, Snapshot } from "@graphvim/protocol";
import type { ConnectionState, Host } from "@graphvim/review";
import { createSignal } from "solid-js";
import * as api from "../api/client.ts";
import type { Config } from "../config.ts";
import { type ExportStatus, exportReview } from "../export/download.ts";
import { liveEngines } from "./engines.ts";
import { connectEvents } from "./events.ts";
import { approve } from "./inbox.ts";
import { imageMarkdown } from "./markdown.ts";
import { keepSame } from "./snapshot.ts";
import { createPrStorage } from "./storage.ts";
import * as store from "./store.ts";

// The view state the document comes with is the storage's (see
// createPrStorage), which keeps it current; the snapshot holds the rest.
const withoutView = ({ view: _, ...snapshot }: Snapshot) => snapshot;

// What each PR's page keeps while the app is open (see Host.buffer).
const buffers = new Map<string, NonNullable<Host["buffer"]>>();
const bufferOf = (id: string) => {
	const buffer = buffers.get(id) ?? {
		scrolls: new Map(),
		drafts: new Map(),
		uploading: new Map(),
	};
	buffers.set(id, buffer);
	return buffer;
};

// The host for one PR against the daemon: the PR's detail and meta in the
// store (see store.ts), which the document fetched by the route started and
// the events stream keeps current. Every route is built from the PR's key,
// the coordinates the daemon stores it under, not from GitHub's spelling,
// which differs from it once the repository was renamed or transferred. The stream does not replay what was
// written before it opened, so every open refetches the document, and the
// page says "live" only once that document is in. `connect` opens the stream
// (it writes the connection state, so not while a component is being
// created) and returns the function that closes it.
export function createLiveHost(
	initial: Snapshot,
	onExport: ExportStatus,
	home: () => void,
	openPr: (number: number) => void,
	config?: Config,
	// Where the store keeps the PR: the key the route read it under.
	stored = initial.pr.key,
) {
	const pr = initial.pr.key;
	store.seedDoc(stored, initial);
	// The store's document, without its view, the same object while the
	// store's is, so views keep their elements; the last one once the store
	// let it go, which it does not while the page holds it.
	let kept: Snapshot | undefined;
	let last = withoutView(initial);
	const snapshot = () => {
		const next = store.doc(stored);
		if (next && next !== kept) {
			kept = next;
			last = keepSame(last, withoutView(next));
		}
		return last;
	};
	const keepOutbox = (next: Outbox) => store.takeOutbox(stored, next);
	const [connection, setConnection] =
		createSignal<ConnectionState>("connecting");
	const failures = new Set<Parameters<NonNullable<Host["onFailure"]>>[0]>();
	// Returns what each listener gave to take its message down.
	const fail = (message: string) =>
		[...failures].map((listener) => listener(message));
	const view = createPrStorage(initial, fail);

	// Counts this page's refetches and its close, so only the answer to its
	// last refetch while open moves the page; the store keeps a document
	// only if nothing came after the request for it (see store.readDoc).
	let asked = 0;
	let fetching = false;
	// Whether a stream is open, so a fetched document makes the page live.
	let open = false;
	// A failed fetch while the stream is open is tried again after 1 s,
	// doubling up to 30 s, until one succeeds or the stream closes. Only the
	// first failure of a run is reported.
	let retry: ReturnType<typeof setTimeout> | undefined;
	let failed = 0;
	// Takes down the reload failures reported, once a reload succeeds.
	const withdraw: ReturnType<typeof fail> = [];
	const stopRetry = () => {
		clearTimeout(retry);
		retry = undefined;
	};
	// Closes the stream; set while it is followed.
	let disconnect: (() => void) | undefined;
	const refetch = () => {
		stopRetry();
		const at = ++asked;
		fetching = true;
		store.readDoc(stored).then(
			(kept) => {
				if (at !== asked || !kept) return;
				fetching = false;
				failed = 0;
				for (const take of withdraw.splice(0)) take?.();
				const next = store.doc(stored);
				if (next) view.follow(next);
				if (open) setConnection("live");
			},
			(err: Error) => {
				if (at !== asked) return;
				fetching = false;
				// The document route builds a PR the daemon has no files for, so
				// a 404 means GitHub says the pull request or its repository does
				// not exist (or gh cannot see it): the stream would fail forever,
				// so the page stops and says so, with no reload failure left up.
				if (err instanceof api.ApiError && err.status === 404) {
					for (const take of withdraw.splice(0)) take?.();
					disconnect?.();
					setConnection("gone");
					return;
				}
				if (!failed)
					withdraw.push(
						...fail(`could not reload the document: ${err.message}`),
					);
				failed++;
				if (!open) return;
				setConnection("offline");
				retry = setTimeout(refetch, Math.min(1000 * 2 ** (failed - 1), 30_000));
			},
		);
	};

	const connect = () => {
		const close = connectEvents(api.eventsUrl(pr), {
			snapshot: (next) => store.setLive(stored, next),
			outbox: keepOutbox,
			doc: (event) => {
				// A doc event never brings another generation: a PR built again
				// from nothing is a base event, and the document refetched.
				store.applyDocEvent(stored, event);
				// The refetch in flight was asked before this event and is now
				// dropped; asked again, it still brings the files and hunks it
				// was for, with this event in them.
				if (fetching) refetch();
			},
			base: refetch,
			view: view.receive,
			failure: fail,
			checkout: (next) => store.setCheckout(stored, next),
			connection: (state) => {
				open = false;
				stopRetry();
				setConnection(state);
			},
			opened: () => {
				open = true;
				failed = 0;
				refetch();
			},
			// The stream is refused too while the daemon has no files for the
			// PR; the document, which builds them again, tells that or a
			// passing error from a PR GitHub says does not exist.
			closed: refetch,
		});
		const unlisten = view.listen();
		const release = store.hold(stored);
		disconnect = () => {
			disconnect = undefined;
			asked++;
			fetching = false;
			stopRetry();
			close();
			unlisten();
			store.leaveView(stored, view.current());
			release();
		};
		return disconnect;
	};

	const host: Host = {
		snapshot,
		live: () => store.live(stored),
		checkout: () => store.checkout(stored),
		outbox: () => store.outbox(stored),
		connection,
		engines: liveEngines(),
		storage: view.storage,
		buffer: bufferOf(store.prId(stored)),
		onFailure: (listener) => {
			failures.add(listener);
			return () => failures.delete(listener);
		},
		mutations: {
			// Each resolves once its answer is the outbox shown.
			addThread: (input) => api.addThread(pr, input).then(keepOutbox),
			addReply: (thread, input) =>
				api.addReply(pr, thread, input).then(keepOutbox),
			resolveThread: (thread, input) =>
				api.resolveThread(pr, thread, input).then(keepOutbox),
			deleteComment: (comment, input) =>
				api.deleteComment(pr, comment, input).then(keepOutbox),
			addComment: (input) => api.addComment(pr, input).then(keepOutbox),
			// An approval leaves the inbox's group at once (see approve).
			submitReview: (input) => {
				const sent = api.submitReview(pr, input).then(keepOutbox);
				if (input.event === "APPROVE") approve(pr, sent);
				return sent;
			},
			merge: (input) => api.merge(pr, input).then(keepOutbox),
			close: (input) => api.closePr(pr, input).then(keepOutbox),
			dismiss: (id) => api.dismissWrite(pr, id).then(keepOutbox),
			retry: (id) => api.retryWrite(pr, id).then(keepOutbox),
			attach: async (file) => {
				// The daemon only takes images.
				if (!file.type.startsWith("image/"))
					throw new Error(`${file.name}: only images can be attached`);
				return imageMarkdown(file.name, await api.attach(pr, file));
			},
			showVersion: (tab, version) => api.showVersion(pr, tab, { version }),
		},
		download: () => {
			exportReview(host, liveEngines(), onExport);
		},
		home,
		openPr,
		keys: config?.keys,
		files: config?.files.forRepo(pr),
	};
	return { host, connect };
}
