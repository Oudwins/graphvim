import { GRAPH_BINDINGS } from "@graphvim/graph";
import { INBOX_BINDINGS } from "@graphvim/inbox";
import { REVIEW_BINDINGS } from "@graphvim/review";
import { configureKeys, defaultBindings } from "@graphvim/vim";
import * as api from "./api/client.ts";

// Every group of keys the config file can set, each the list of bindings
// its package runs by default.
export const DEFAULT_KEYS = {
	vim: defaultBindings(),
	review: REVIEW_BINDINGS,
	graph: GRAPH_BINDINGS,
	inbox: INBOX_BINDINGS,
};

// The groups that run together on one page: a PR's, and the inbox.
export const PAGES = [["vim", "review", "graph"], ["inbox"]];

// The keys every page runs, from the config file as the daemon read it when
// the app started (a reload reads it again).
export const keys = api.config().then(
	(answer) => configureKeys(DEFAULT_KEYS, PAGES, answer),
	(err: unknown) =>
		configureKeys(DEFAULT_KEYS, PAGES, {
			path: "/api/config",
			error: err instanceof Error ? err.message : String(err),
		}),
);
