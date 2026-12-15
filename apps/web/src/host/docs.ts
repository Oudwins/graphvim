import type { Snapshot } from "@graphvim/protocol";
import * as api from "../api/client.ts";

type PrRef = Parameters<typeof api.doc>[0];

// How many warmed documents are kept: the newest ones the inbox's cursor
// rested on.
const KEEP = 4;

// The documents the inbox warmed, each until its page opens with it, so the
// page shows at once. The page's stream reads the document again as it
// opens, so one that grew old meanwhile is caught up.
const warmed = new Map<string, { doc?: Snapshot; read: Promise<Snapshot> }>();

const id = (pr: PrRef) => `${pr.owner}/${pr.repo}#${pr.number}`.toLowerCase();

// Has the daemon build the PR's document and keeps it for its page. signal
// cancels it, while it is being read.
export const warm = (pr: PrRef, signal: AbortSignal) => {
	const key = id(pr);
	if (warmed.has(key)) return;
	const entry: { doc?: Snapshot; read: Promise<Snapshot> } = {
		read: api.doc(pr, signal),
	};
	warmed.set(key, entry);
	for (const old of [...warmed.keys()].slice(0, -KEEP)) warmed.delete(old);
	entry.read.then(
		(doc) => {
			entry.doc = doc;
		},
		() => {
			if (warmed.get(key) === entry) warmed.delete(key);
		},
	);
};

// The PR's document for its page: the warmed one, at once when it is in,
// else read now.
export const take = (pr: PrRef) => {
	const key = id(pr);
	const entry = warmed.get(key);
	warmed.delete(key);
	return entry ?? { read: api.doc(pr) };
};
