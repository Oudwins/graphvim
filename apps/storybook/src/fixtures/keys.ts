import { GRAPH_BINDINGS } from "@graphvim/graph";
import { INBOX_BINDINGS } from "@graphvim/inbox";
import { REVIEW_BINDINGS } from "@graphvim/review";
import { configureKeys, defaultBindings } from "@graphvim/vim";

// A config file's keys, checked as the app checks them (apps/web/src/keys.ts,
// which Storybook may not import), against the groups of one page.
const path = "/home/rin/.config/graphvim/config.json";
type Keys = Record<string, Record<string, unknown>>;

export const inboxKeys = (keys: Keys) =>
	configureKeys({ inbox: INBOX_BINDINGS }, [["inbox"]], {
		path,
		config: { keys },
	});

export const reviewKeys = (keys: Keys) =>
	configureKeys(
		{ vim: defaultBindings(), review: REVIEW_BINDINGS, graph: GRAPH_BINDINGS },
		[["vim", "review", "graph"]],
		{ path, config: { keys } },
	);
