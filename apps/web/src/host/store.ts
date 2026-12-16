import type {
	Checkout,
	DocEvent,
	Inbox,
	InboxPR,
	Live,
	Outbox,
	PrKey,
	Snapshot,
	SnapshotPr,
	Status,
	View,
} from "@graphvim/protocol";
import { createSignal, runWithOwner } from "solid-js";
import * as api from "../api/client.ts";
import { applyDoc, keepSame } from "./snapshot.ts";

// The app's one copy of what the daemon told it, which every view reads, so
// what one view learns of a PR the others show at once:
//
// - meta: what the inbox and a PR's page both show of a PR (its title, state,
//   reviewers, checks), whichever told it last;
// - the inbox: the daemon's sections, each row shown with the PR's meta, and
//   left out once the PR is no longer open;
// - a PR's detail: its document, live GitHub state, checkout and outbox, for
//   its page, the document's PR shown with the PR's meta.
//
// Values are kept as written, so a read right after a write sees it; each
// key's readers are told through a signal at the next flush.

// The id of a PR: its key as the daemon stores it, in any letter case.
export const prId = (key: PrKey) =>
	`${key.owner}/${key.repo}#${key.number}`.toLowerCase();

const keyed = <T>() => {
	const values = new Map<string, T>();
	const clocks = new Map<string, ReturnType<typeof createSignal<number>>>();
	const clock = (id: string) => {
		let c = clocks.get(id);
		if (!c) {
			// Owned by no computation: the first to read it may be one, and
			// the key outlives it.
			c = runWithOwner(null, () => createSignal(0));
			clocks.set(id, c);
		}
		return c;
	};
	return {
		values,
		get: (id: string) => {
			clock(id)[0]();
			return values.get(id);
		},
		set: (id: string, value: T | undefined) => {
			if (value === undefined) values.delete(id);
			else values.set(id, value);
			clock(id)[1]((n) => n + 1);
		},
	};
};

const same = (a: unknown, b: unknown) =>
	a === b || JSON.stringify(a) === JSON.stringify(b);

// ------------------------------------------------------------ meta

// What the inbox and a PR's page both show of a PR. The diff (refs, line
// counts) stays the document's: it is the diff the page shows.
export type PrMeta = Pick<
	InboxPR,
	| "owner"
	| "repo"
	| "number"
	| "title"
	| "url"
	| "isDraft"
	| "reviewers"
	| "ci"
	| "merge"
	| "blocked"
> &
	Pick<Status, "state" | "closedAt" | "mergedAt">;

// An inbox row is an open PR.
const rowMeta = (row: InboxPR): PrMeta => ({
	owner: row.owner,
	repo: row.repo,
	number: row.number,
	title: row.title,
	url: row.url,
	isDraft: row.isDraft,
	reviewers: row.reviewers,
	ci: row.ci,
	merge: row.merge,
	blocked: row.blocked,
	state: "OPEN",
});

const prMeta = (pr: SnapshotPr): PrMeta => ({
	owner: pr.owner,
	repo: pr.repo,
	number: pr.number,
	title: pr.title,
	url: pr.url,
	isDraft: pr.status.isDraft,
	reviewers: pr.status.reviewers,
	ci: pr.status.ci,
	merge: pr.status.merge,
	blocked: pr.status.blocked ?? null,
	state: pr.status.state,
	closedAt: pr.status.closedAt,
	mergedAt: pr.status.mergedAt,
});

const metas = keyed<PrMeta>();
export const meta = (key: PrKey) => metas.get(prId(key));

const setMeta = (id: string, next: PrMeta) => {
	if (same(metas.values.get(id), next)) return;
	metas.set(id, next);
	if (listed.has(id)) tellInbox();
};

// The row with its PR's meta.
const shownRow = (row: InboxPR, m: PrMeta | undefined): InboxPR => {
	if (!m) return row;
	const next = {
		...row,
		owner: m.owner,
		repo: m.repo,
		title: m.title,
		url: m.url,
		isDraft: m.isDraft,
		reviewers: m.reviewers,
		ci: m.ci,
		merge: m.merge,
		blocked: m.blocked,
	};
	return same(next, row) ? row : next;
};

// The document's PR with its meta.
const shownPr = (pr: SnapshotPr, m: PrMeta | undefined): SnapshotPr =>
	m
		? {
				...pr,
				owner: m.owner,
				repo: m.repo,
				title: m.title,
				url: m.url,
				status: {
					...pr.status,
					state: m.state,
					isDraft: m.isDraft,
					closedAt: m.closedAt,
					mergedAt: m.mergedAt,
					reviewers: m.reviewers,
					ci: m.ci,
					merge: m.merge,
					blocked: m.blocked ?? undefined,
				},
			}
		: pr;

// ------------------------------------------------------------ inbox

// The newest inbox this browser was given, kept across loads, shown until
// the daemon's comes. Its version is of another page, maybe another daemon
// run, so it is never compared, and its rows tell no meta: the daemon's
// inbox and the PRs' pages are newer.
const LAST_KEY = "graphvim:inbox-last";
const stored = (() => {
	try {
		const inbox: Inbox | null = JSON.parse(
			localStorage.getItem(LAST_KEY) ?? "null",
		);
		return inbox ?? undefined;
	} catch {
		return undefined;
	}
})();
let daemon: Inbox | undefined;
const [inboxClock, setInboxClock] = createSignal(0);
const rows = (inbox: Inbox) => [
	...inbox.groups.flatMap((group) => group.prs),
	...inbox.snoozed,
];
// The ids of the PRs the inbox lists, whose meta changes it.
let listed = new Set((stored ? rows(stored) : []).map((row) => prId(row.key)));
const inboxListeners = new Set<() => void>();
const tellInbox = () => {
	setInboxClock((n) => n + 1);
	for (const listener of inboxListeners) listener();
};

// Takes an inbox from the daemon, from its stream or a write's answer, which
// arrive in any order: only one at least as new as the last is kept. Says
// whether it was.
export const takeInbox = (next: Inbox) => {
	if (daemon && next.version < daemon.version) return false;
	daemon = next;
	try {
		localStorage.setItem(LAST_KEY, JSON.stringify(next));
	} catch {}
	listed = new Set(rows(next).map((row) => prId(row.key)));
	for (const row of rows(next)) {
		const id = prId(row.key);
		const m = rowMeta(row);
		if (!same(metas.values.get(id), m)) metas.set(id, m);
	}
	tellInbox();
	return true;
};

// The inbox to show: the daemon's (else the stored one), each row with its
// PR's meta, and without the PRs that are no longer open.
export const inbox = (): Inbox | undefined => {
	inboxClock();
	const raw = daemon ?? stored;
	if (!raw) return undefined;
	const show = (prs: InboxPR[]) =>
		prs.flatMap((row) => {
			const m = meta(row.key);
			return m && m.state !== "OPEN" ? [] : [shownRow(row, m)];
		});
	return {
		...raw,
		groups: raw.groups.map((group) => ({ ...group, prs: show(group.prs) })),
		snoozed: show(raw.snoozed),
	};
};

// Calls back after every change to the inbox shown. Returns the function
// that stops it.
export const onInbox = (listener: () => void) => {
	inboxListeners.add(listener);
	return () => inboxListeners.delete(listener);
};

// ------------------------------------------------------------ detail

const docs = keyed<Snapshot>();
const lives = keyed<Live>();
const checkouts = keyed<Checkout>();
const outboxes = keyed<Outbox>();

// The PR's document as the page shows it, its PR with the PR's meta.
const shown = new Map<
	string,
	{ doc: Snapshot; meta?: PrMeta; out: Snapshot }
>();
export const doc = (key: PrKey): Snapshot | undefined => {
	const id = prId(key);
	const d = docs.get(id);
	const m = metas.get(id);
	if (!d) return undefined;
	const last = shown.get(id);
	if (last && last.doc === d && last.meta === m) return last.out;
	const next = { ...d, pr: shownPr(d.pr, m) };
	const out = last ? keepSame(last.out, next) : next;
	shown.set(id, { doc: d, meta: m, out });
	return out;
};
export const live = (key: PrKey) => lives.get(prId(key));
export const setLive = (key: PrKey, next: Live) => lives.set(prId(key), next);
export const checkout = (key: PrKey) => checkouts.get(prId(key));
export const setCheckout = (key: PrKey, next: Checkout) =>
	checkouts.set(prId(key), next);
export const outbox = (key: PrKey) => outboxes.get(prId(key));
// The newest outbox by seq, whichever way it came.
export const takeOutbox = (key: PrKey, next: Outbox) => {
	const id = prId(key);
	const current = outboxes.values.get(id);
	if (!current || current.seq <= next.seq) outboxes.set(id, next);
};

// How many PRs' details are kept that no page holds: the newest.
const KEEP = 8;
const holds = new Map<string, number>();
// The ids by last use, oldest first.
const used: string[] = [];
const use = (id: string) => {
	const i = used.indexOf(id);
	if (i >= 0) used.splice(i, 1);
	used.push(id);
	const loose = used.filter((u) => !holds.get(u));
	for (const old of loose.slice(0, -KEEP)) {
		used.splice(used.indexOf(old), 1);
		for (const store of [docs, lives, checkouts, outboxes])
			store.set(old, undefined);
		shown.delete(old);
		changes.delete(old);
	}
};

// Keeps the PR's detail while its page is open. Returns the release.
export const hold = (key: PrKey) => {
	const id = prId(key);
	holds.set(id, (holds.get(id) ?? 0) + 1);
	use(id);
	return () => {
		holds.set(id, (holds.get(id) ?? 1) - 1);
		use(id);
	};
};

// Counts every change to each PR's document, so a document read is kept
// only if nothing came after the request for it: an older answer never
// replaces a newer state.
const changes = new Map<string, number>();
const changed = (id: string) => {
	const n = (changes.get(id) ?? 0) + 1;
	changes.set(id, n);
	return n;
};

// Keeps the document of the PR id, which it was asked for under.
const putDoc = (id: string, next: Snapshot) => {
	const current = docs.values.get(id);
	docs.set(id, current ? keepSame(current, next) : next);
	setMeta(id, prMeta(next.pr));
	use(id);
};

// Keeps the document a page was made with when the store has none.
export const seedDoc = (key: PrKey, d: Snapshot) => {
	const id = prId(key);
	if (!docs.values.has(id)) putDoc(id, d);
};

// A `doc` event replaces the PR, tabs, sources, issues and staleness of the
// document; nothing for a PR with none.
export const applyDocEvent = (key: PrKey, event: DocEvent) => {
	const id = prId(key);
	const current = docs.values.get(id);
	changed(id);
	if (current) putDoc(id, applyDoc(current, event));
};

// The view the page leaves, for its next visit.
export const leaveView = (key: PrKey, view: View) => {
	const id = prId(key);
	const current = docs.values.get(id);
	if (current) docs.values.set(id, { ...current, view });
};

// Reads the PR's document from the daemon. Resolves true once it is the
// one kept, false when a change came after the request, so it was dropped;
// rejects with the daemon's error, unless dropped.
export const readDoc = (key: PrKey, signal?: AbortSignal) => {
	const id = prId(key);
	const at = changed(id);
	return api.doc(key, signal).then(
		(next) => {
			if (changes.get(id) !== at) return false;
			putDoc(id, next);
			return true;
		},
		(err: unknown) => {
			if (changes.get(id) !== at) return false;
			throw err;
		},
	);
};

// The reads of documents a page waits on, so a page opened while the inbox
// warms its PR waits for that read instead of making one.
const reading = new Map<
	string,
	{ read: Promise<unknown>; signal?: AbortSignal }
>();

// Has the PR's document read unless it is kept or being read. Resolves once
// it is kept; rejects with the read's error.
export const ensureDoc = (key: PrKey, signal?: AbortSignal) => {
	const id = prId(key);
	if (docs.values.has(id)) return Promise.resolve();
	const running = reading.get(id);
	if (running && !running.signal?.aborted) return running.read;
	const read = readDoc(key, signal).finally(() => {
		if (reading.get(id)?.read === read) reading.delete(id);
	});
	reading.set(id, { read, signal });
	return read;
};

// The title of a PR with no meta yet, from the stack of a PR whose document
// is kept, so a PR opened from its stack shows its title at once.
export const stackTitle = (key: PrKey) => {
	for (const d of docs.values.values()) {
		if (
			d.pr.key.owner.toLowerCase() !== key.owner.toLowerCase() ||
			d.pr.key.repo.toLowerCase() !== key.repo.toLowerCase()
		)
			continue;
		const entry = d.pr.stack?.entries.find((e) => e.number === key.number);
		if (entry) return entry.title;
	}
	return undefined;
};

// Forgets everything, as a new app would start: for tests.
export const clear = () => {
	daemon = undefined;
	listed = new Set();
	for (const store of [metas, docs, lives, checkouts, outboxes])
		for (const id of [...store.values.keys()]) store.set(id, undefined);
	shown.clear();
	holds.clear();
	used.length = 0;
	changes.clear();
	reading.clear();
	tellInbox();
};
