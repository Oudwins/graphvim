import type { InboxPR } from "@graphvim/protocol";
import type { Host } from "@graphvim/review";
import { render } from "@solidjs/web";
import {
	createMemoryHistory,
	createRouter,
	RouterProvider,
} from "@tanstack/solid-router";
import { afterEach, expect, it, vi } from "vitest";
import * as store from "../host/store.ts";
import { routeTree } from "../routeTree.gen";
import { snapshot } from "./fixtures.ts";

// The inbox row the PR is opened from: its key is the name it was first
// opened under, owner and repo GitHub's current spelling.
const row: InboxPR = {
	key: { owner: "acme", repo: "old-api", number: 12 },
	owner: "Acme",
	repo: "api",
	number: 12,
	title: "Add retry budget",
	url: "https://github.com/Acme/api/pull/12",
	baseRefName: "main",
	isDraft: false,
	additions: 1,
	deletions: 1,
	author: { login: "kai" },
	reviewers: [],
	ci: "passed",
	merge: "ready",
	blocked: null,
	doc: "none",
	activity: null,
	updatedAt: "2026-12-03T12:00:00Z",
	new: true,
	group: "attention",
	snooze: null,
	woke: null,
	viewerCanClose: true,
	stack: null,
};

// A slow daemon: each `GET …/doc` answers only when the test says so.
const pending: (() => void)[] = [];
// The chat has its own stream and tests (packages/chat, host/chat.ts).
vi.mock("../host/chat.ts", () => ({
	createLiveChatHost: () => ({ host: {}, connect: () => () => {} }),
}));
vi.mock("@graphvim/chat", () => ({ Chat: () => null, CHAT_BINDINGS: [] }));
vi.mock("../api/client.ts", () => ({
	config: async () => ({ path: "/home/rin/.config/graphvim/config.json" }),
	eventsUrl: () => "/events",
	doc: () =>
		new Promise((resolve) =>
			pending.push(() =>
				resolve({
					...snapshot,
					pr: { ...snapshot.pr, title: "From the daemon" },
				}),
			),
		),
}));
vi.mock("../host/events.ts", () => ({ connectEvents: () => () => {} }));
vi.mock("../host/engines.ts", () => ({ liveEngines: () => ({}) }));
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
			<button type="button" onClick={() => props.host.home?.()}>
				gi
			</button>
		</>
	),
}));

let dispose: (() => void) | undefined;
afterEach(() => {
	dispose?.();
	store.clear();
	document.body.innerHTML = "";
	pending.length = 0;
});

const mount = (path: string) => {
	const router = createRouter({
		routeTree,
		history: createMemoryHistory({ initialEntries: [path] }),
	});
	const root = document.createElement("div");
	document.body.append(root);
	dispose = render(() => <RouterProvider router={router} />, root);
	return { router, root };
};

it("paints the PR's frame from its inbox row in the store before the document answers", async () => {
	store.takeInbox({
		version: 1,
		viewer: { login: "rin" },
		groups: [{ id: "attention", name: "Needs your attention", prs: [row] }],
		snoozed: [],
		fetchedAt: "2026-12-03T12:00:00Z",
		truncated: false,
		revalidating: false,
	});
	const { router, root } = mount("/");
	const start = performance.now();
	await router.navigate({
		to: "/pr/$owner/$repo/$number",
		params: { owner: "acme", repo: "old-api", number: "12" },
	});
	await vi.waitFor(() =>
		expect(root.querySelector("[data-pr-frame]")).not.toBeNull(),
	);
	expect(performance.now() - start).toBeLessThan(100);
	const frame = root.querySelector("[data-pr-frame]")?.textContent;
	expect(frame).toContain("Add retry budget");
	expect(frame).toContain("Acme/api#12");
	expect(pending).toHaveLength(1);
	expect(root.querySelector("[data-testid=title]")).toBeNull();

	pending[0]?.();
	await vi.waitFor(() =>
		expect(root.querySelector("[data-testid=title]")?.textContent).toBe(
			"From the daemon",
		),
	);
	expect(root.querySelector("[data-pr-frame]")).toBeNull();
});

it("paints a frame with the PR's name on a direct visit, with no inbox row", async () => {
	const { root } = mount("/pr/acme/api/9");
	await vi.waitFor(() =>
		expect(root.querySelector("[data-pr-frame]")?.textContent).toContain(
			"acme/api#9",
		),
	);
	expect(pending).toHaveLength(1);
});

it("goes back to the inbox through the router when the page asks (gi)", async () => {
	const { router, root } = mount("/pr/acme/api/9");
	await vi.waitFor(() => expect(pending).toHaveLength(1));
	pending[0]?.();
	await vi.waitFor(() =>
		expect(root.querySelector("[data-testid=title]")).not.toBeNull(),
	);
	root.querySelector<HTMLElement>("button")?.click();
	await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
});
