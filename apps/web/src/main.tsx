import type { InboxPR } from "@graphvim/protocol";
import { render } from "@solidjs/web";
import { createRouter, RouterProvider } from "@tanstack/solid-router";
import { liveEngines } from "./host/engines.ts";
import { routeTree } from "./routeTree.gen";
import "@graphvim/ui/theme.css";
import "@graphvim/graph/graph.css";
import "@graphvim/inbox/inbox.css";
import "@graphvim/review/review.css";
import "@graphvim/chat/chat.css";
import "./base.css";
import "./styles.css";

const router = createRouter({ routeTree });

declare module "@tanstack/solid-router" {
	interface Register {
		router: typeof router;
	}
	// What is known of the PR a page was opened for (its inbox row, or its
	// entry in the stack of the PR before), for its frame until the document
	// is in.
	interface HistoryState {
		pr?: Pick<InboxPR, "owner" | "repo" | "number" | "title">;
	}
}

const root = document.getElementById("app");
if (root) {
	render(() => <RouterProvider router={router} />, root);
	// The engines' worker starts once the page is drawn, so a PR's page finds
	// it, and its highlighter, ready.
	setTimeout(liveEngines);
}
