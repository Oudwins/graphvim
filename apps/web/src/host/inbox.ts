import type { InboxHost, View } from "@graphvim/inbox";
import type { Inbox, InboxPR } from "@graphvim/protocol";
import type { Keymap } from "@graphvim/vim";
import * as api from "../api/client.ts";

const VIEW_KEY = "graphvim:inbox";
const MAX_DELAY = 30_000;

// The newest inbox the daemon gave, kept while the app runs, so coming back
// from a PR's page shows the list at once while the stream opens again.
let last: Inbox | undefined;
// Who follows the inbox: each newer inbox goes to all of them.
const followers = new Set<(inbox: Inbox) => void>();

// The stream's pushes and the writes' answers arrive in any order: only one
// at least as new as the last is kept and given to the followers.
const take = (next: Inbox) => {
	if (last && next.version < last.version) return;
	last = next;
	for (const follower of followers) follower(next);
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
	// A failed or cancelled warm-up is the page's to find out when opened.
	warm: (pr, signal) => {
		api.warm(pr.key, signal).catch(() => {});
	},
	last: () => last,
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
