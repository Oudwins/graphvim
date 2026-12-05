import type { InboxHost, View } from "@graphvim/inbox";
import type { Inbox, InboxPR } from "@graphvim/protocol";
import type { Keymap } from "@graphvim/vim";
import * as api from "../api/client.ts";

const VIEW_KEY = "graphvim:inbox";

// The last inbox read, kept while the app runs, so coming back from a PR's
// page shows the list at once while it is read again.
let last: Inbox | undefined;

// The inbox's host: the daemon's inbox routes, and the view kept in this
// browser tab's session, so the cursor, folds and filter are back after a
// PR's page. `open` is where a PR's page opens; `keys` are the config
// file's.
export const createInboxHost = (
	open: (pr: InboxPR) => void,
	keys?: Keymap,
): InboxHost => ({
	read: async (fresh) => {
		last = await api.inbox(fresh);
		return last;
	},
	snooze: async (pr, input) => {
		last = await api.snooze(pr.key, input);
		return last;
	},
	wake: async (pr) => {
		last = await api.wake(pr.key);
		return last;
	},
	close: async (pr) => {
		last = await api.close(pr.key);
		return last;
	},
	reopen: async (pr) => {
		last = await api.reopen(pr.key);
		return last;
	},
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
