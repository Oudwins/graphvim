import type { InboxPR } from "@graphvim/protocol";
import { render } from "@solidjs/web";
import { createRouter, RouterProvider } from "@tanstack/solid-router";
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
	// The inbox row a PR's page was opened from, for its frame until the
	// document is in.
	interface HistoryState {
		pr?: InboxPR;
	}
}

const root = document.getElementById("app");
if (root) render(() => <RouterProvider router={router} />, root);
