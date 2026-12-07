import { CHAT_BINDINGS } from "@graphvim/chat";
import { GRAPH_BINDINGS } from "@graphvim/graph";
import { INBOX_BINDINGS } from "@graphvim/inbox";
import { REVIEW_BINDINGS } from "@graphvim/review";
import { defaultBindings } from "@graphvim/vim";

// Every group of keys the config file can set, each the list of bindings
// its package runs by default.
export const DEFAULT_KEYS = {
	vim: defaultBindings(),
	review: REVIEW_BINDINGS,
	graph: GRAPH_BINDINGS,
	chat: CHAT_BINDINGS,
	inbox: INBOX_BINDINGS,
};

// The groups that run together on one page: a PR's, and the inbox.
export const PAGES = [["vim", "review", "graph", "chat"], ["inbox"]];
