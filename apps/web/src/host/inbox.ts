import { hasApproval, type InboxHost, type View } from "@graphvim/inbox";
import type { Inbox, InboxPR, PrKey } from "@graphvim/protocol";
import type { Keymap } from "@graphvim/vim";
import { createSignal } from "solid-js";
import * as api from "../api/client.ts";
import * as docs from "./docs.ts";

const VIEW_KEY = "graphvim:inbox";
const MAX_DELAY = 30_000;

// The newest inbox the daemon gave, kept while the app runs, so coming back
// from a PR's page shows the list at once while the stream opens again.
let last: Inbox | undefined;
// The newest inbox this browser was given, kept across loads, so a new page
// shows the list at once too until the daemon's comes. Its version is of
// another page, maybe another daemon run, so it is never compared.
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
// Who follows the inbox: each newer inbox goes to all of them.
const followers = new Set<(inbox: Inbox) => void>();

// The stream's pushes and the writes' answers arrive in any order: only one
// at least as new as the last is kept and given to the followers.
const take = (next: Inbox) => {
	if (last && next.version < last.version) return;
	last = next;
	try {
		localStorage.setItem(LAST_KEY, JSON.stringify(next));
	} catch {}
	// An approval the inbox shows is no longer the page's to show.
	setApproving((keys) => keys.filter((key) => !hasApproval(next, key)));
	for (const follower of followers) follower(next);
};

// How long an approval waits for the daemon's inbox to show it once the
// daemon took the review; the daemon reads GitHub again as soon as it sent
// it, so only a review GitHub refused, or a read that failed, waits so long.
const CONFIRM_TIMEOUT = 60_000;

// The PRs approved on their page whose approval the inbox does not show yet.
// Each stays until the inbox shows it (see take), the daemon refuses the
// review or the wait times out, so the PR leaves its group at once and
// comes back only when the approval did not happen. A plain signal, not an
// action: an action would hold every other write of the page until the
// inbox, which the PR's page does not follow, showed the approval.
const [approving, setApproving] = createSignal<readonly PrKey[]>([]);
export const approve = (pr: PrKey, sent: Promise<unknown>) => {
	setApproving((keys) => [...keys, pr]);
	const drop = () => setApproving((keys) => keys.filter((key) => key !== pr));
	const timer = setTimeout(drop, CONFIRM_TIMEOUT);
	sent.catch(() => {
		clearTimeout(timer);
		drop();
	});
};

// The inbox's host: the daemon's inbox stream and routes, and the view kept
// in this browser tab's session, so the cursor, folds and filter are back
// after a PR's page. `open` is where a PR's page opens; `keys` are the
// config file's.
export const createInboxHost = (
	open: (pr: InboxPR) => void,
	keys?: Keymap,
): InboxHost => ({
	// EventSource retries a dropped stream by itself; one the daemon answered
	// with an error opens again with backoff. Browsers allow six connections
	// per host, so a hidden page lets its stream go and opens a new one when
	// shown, whose first event is the daemon's inbox then.
	follow: (on) => {
		followers.add(on.inbox);
		let source: EventSource | undefined;
		let retry: ReturnType<typeof setTimeout> | undefined;
		let delay = 1000;
		const connect = () => {
			clearTimeout(retry);
			const s = new EventSource(api.inboxEventsUrl);
			source = s;
			s.addEventListener("open", () => {
				delay = 1000;
			});
			s.addEventListener("inbox", (e) => {
				if (e instanceof MessageEvent) take(JSON.parse(e.data));
			});
			s.addEventListener("failure", (e) => {
				if (e instanceof MessageEvent) on.failure(JSON.parse(e.data));
			});
			s.addEventListener("error", () => {
				if (s.readyState !== EventSource.CLOSED) return;
				source = undefined;
				retry = setTimeout(connect, delay);
				delay = Math.min(delay * 2, MAX_DELAY);
			});
		};
		const disconnect = () => {
			clearTimeout(retry);
			source?.close();
			source = undefined;
		};
		const visibility = () => {
			if (document.hidden) disconnect();
			else if (!source) connect();
		};
		document.addEventListener("visibilitychange", visibility);
		if (!document.hidden) connect();
		return () => {
			followers.delete(on.inbox);
			document.removeEventListener("visibilitychange", visibility);
			disconnect();
		};
	},
	refresh: async () => take(await api.inbox(true)),
	snooze: async (pr, input) => take(await api.snooze(pr.key, input)),
	wake: async (pr) => take(await api.wake(pr.key)),
	close: async (pr) => take(await api.close(pr.key)),
	reopen: async (pr) => take(await api.reopen(pr.key)),
	open,
	// The document is kept for the page (see docs.ts); a failed or
	// cancelled warm-up is the page's to find out when opened.
	warm: (pr, signal) => docs.warm(pr.key, signal),
	last: () => last ?? stored,
	approving,
	keys,
	view: {
		get: () => {
			try {
				const view: View | null = JSON.parse(
					sessionStorage.getItem(VIEW_KEY) ?? "null",
				);
				return view ?? undefined;
			} catch {
				return undefined;
			}
		},
		set: (view) => {
			try {
				sessionStorage.setItem(VIEW_KEY, JSON.stringify(view));
			} catch {}
		},
	},
});
