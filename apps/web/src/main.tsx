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

// Each page comes back as it was left, like a vim buffer, and scrolls itself
// there: the router, which scrolls to the top after any navigation, does not.
const router = createRouter({ routeTree, scrollRestoration: () => false });

declare module "@tanstack/solid-router" {
	interface Register {
		router: typeof router;
	}
}

const root = document.getElementById("app");
if (root) {
	render(() => <RouterProvider router={router} />, root);
	// The engines' worker starts once the page is drawn, so a PR's page finds
	// it, and its highlighter, ready.
	setTimeout(liveEngines);
}
