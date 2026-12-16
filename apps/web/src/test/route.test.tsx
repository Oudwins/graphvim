import type { Host } from "@graphvim/review";
import { render } from "@solidjs/web";
import {
	createMemoryHistory,
	createRouter,
	RouterProvider,
} from "@tanstack/solid-router";
import { afterEach, expect, it, vi } from "vitest";
import type { ExportStatus } from "../export/download.ts";
import * as store from "../host/store.ts";
import { routeTree } from "../routeTree.gen";
import { snapshot } from "./fixtures.ts";

// Each `GET …/doc` answers with the next version of the document, with
// GitHub's spelling of the repository `spelling` when a test sets it.
let version = 0;
let spelling: { owner: string; repo: string } | undefined;
const streams: unknown[] = [];
// The chat has its own stream and tests (packages/chat, host/chat.ts).
vi.mock("../host/chat.ts", () => ({
	createLiveChatHost: () => ({ host: {}, connect: () => () => {} }),
}));
vi.mock("@graphvim/chat", () => ({ Chat: () => null, CHAT_BINDINGS: [] }));
vi.mock("../api/client.ts", () => ({
	config: async () => ({ path: "/home/rin/.config/graphvim/config.json" }),
	prs: async () => [],
	inboxEventsUrl: "/api/inbox/events",
	eventsUrl: (pr: unknown) => {
		streams.push(pr);
		return "/events";
	},
	doc: async () => {
		version++;
		return {
			...snapshot,
			pr: { ...snapshot.pr, ...spelling, title: `v${version}` },
		};
	},
}));
// A stream opens only when the test says, so whatever the page shows until
// then came from the route.
let opened = () => {};
vi.mock("../host/events.ts", () => ({
	connectEvents: (_url: string, on: { opened(): void }) => {
		opened = on.opened;
		return () => {};
	},
}));
// The inbox's stream, between the visits, sends nothing.
vi.stubGlobal(
	"EventSource",
	class extends EventTarget {
		close() {}
	},
);
vi.mock("../host/engines.ts", () => ({ liveEngines: () => ({}) }));
// An export reports through the status it was given, when the test likes.
let exportStatus: ExportStatus = () => {};
vi.mock("../export/download.ts", () => ({
	exportReview: (_host: Host, _engines: unknown, status: ExportStatus) => {
		exportStatus = status;
	},
}));
vi.mock("@graphvim/review", () => ({
	configureFiles: () => ({ forRepo: () => undefined }),
	createViewStorage: () => ({
		storage: { get: () => undefined, set: () => {} },
		receive: () => {},
		follow: () => {},
		flush: () => {},
		current: () => ({ generation: "g1", rev: 0 }),
	}),
	REVIEW_BINDINGS: [],
	Review: (props: { host: Host }) => (
		<>
			<h1 data-testid="title">{props.host.snapshot().pr.title}</h1>
			<button type="button" onClick={() => props.host.download?.()}>
				Download
			</button>
		</>
	),
}));

let dispose: (() => void) | undefined;
afterEach(() => {
	dispose?.();
	store.clear();
});

const title = () => document.querySelector("[data-testid=title]")?.textContent;

it("shows the document the store keeps at once on a visit again, and the daemon's once its stream opens", async () => {
	const router = createRouter({
		routeTree,
		history: createMemoryHistory({ initialEntries: ["/pr/o/r/7"] }),
	});
	const root = document.createElement("div");
	document.body.append(root);
	dispose = render(() => <RouterProvider router={router} />, root);
	await vi.waitFor(() => expect(title()).toBe("v1"));

	await router.navigate({ to: "/" });
	await vi.waitFor(() => expect(title()).toBeUndefined());
	await router.navigate({
		to: "/pr/$owner/$repo/$number",
		params: { owner: "o", repo: "r", number: "7" },
	});
	await vi.waitFor(() => expect(title()).toBe("v1"));
	expect(version).toBe(1);
	opened();
	await vi.waitFor(() => expect(title()).toBe("v2"));

	// Following a link to the page being shown reloads nothing whose result
	// the page would never read.
	await router.navigate({
		to: "/pr/$owner/$repo/$number",
		params: { owner: "o", repo: "r", number: "7" },
	});
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(version).toBe(2);
	expect(title()).toBe("v2");
});

it("follows a PR opened under a repository's old name by its key, and shows GitHub's name", async () => {
	spelling = { owner: "NewCo", repo: "gadgets" };
	streams.length = 0;
	const router = createRouter({
		routeTree,
		history: createMemoryHistory({ initialEntries: ["/pr/o/r/7"] }),
	});
	const root = document.createElement("div");
	document.body.append(root);
	dispose = render(() => <RouterProvider router={router} />, root);
	await vi.waitFor(() => expect(streams).toHaveLength(1));
	expect(streams[0]).toEqual({ owner: "o", repo: "r", number: 7 });
	expect(document.title).toContain("NewCo/gadgets#7");
	spelling = undefined;
});

it("closes the export's message with its button or Escape, and a clean save's by itself", async () => {
	const router = createRouter({
		routeTree,
		history: createMemoryHistory({ initialEntries: ["/pr/o/r/7"] }),
	});
	const root = document.createElement("div");
	document.body.append(root);
	dispose = render(() => <RouterProvider router={router} />, root);
	await vi.waitFor(() => expect(title()).toBeDefined());
	document.querySelector<HTMLElement>("button")?.click();
	const shown = () => document.querySelector("output")?.textContent ?? null;
	const settle = () => new Promise((resolve) => setTimeout(resolve));

	exportStatus("Export failed: 500");
	await settle();
	expect(shown()).toBe("Export failed: 500");
	document.querySelector<HTMLElement>("button[aria-label=Close]")?.click();
	await settle();
	expect(shown()).toBeNull();

	exportStatus('Saved, but "Review" did not finish rendering in 30 s');
	await settle();
	expect(shown()).not.toBeNull();
	window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
	await settle();
	expect(shown()).toBeNull();

	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	try {
		exportStatus("Saved o-r-7.html", true);
		await vi.advanceTimersByTimeAsync(1000);
		expect(shown()).toBe("Saved o-r-7.html");
		await vi.advanceTimersByTimeAsync(5000);
		expect(shown()).toBeNull();
	} finally {
		vi.useRealTimers();
	}
});
