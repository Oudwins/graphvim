import type { Inbox, InboxPR } from "@graphvim/protocol";
import { render } from "@solidjs/web";
import {
	createMemoryHistory,
	createRouter,
	RouterProvider,
} from "@tanstack/solid-router";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import * as store from "../host/store.ts";
import { routeTree } from "../routeTree.gen";

// A PR of a renamed repository: its key is the name it was first opened
// under, owner and repo GitHub's current spelling.
const renamed: InboxPR = {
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
const answer: Inbox = {
	version: 1,
	viewer: { login: "rin" },
	groups: [
		{ id: "attention", name: "Needs your attention", prs: [renamed] },
		{ id: "requested", name: "Review requested", prs: [] },
		{ id: "author", name: "Waiting on author", prs: [] },
		{ id: "approved", name: "Approved", prs: [] },
	],
	snoozed: [],
	fetchedAt: "2026-12-03T14:00:00Z",
	truncated: false,
	revalidating: false,
};

const api = vi.hoisted(() => ({
	// The config file opens a PR with l alone.
	config: vi.fn(async () => ({
		path: "/home/rin/.config/graphvim/config.json",
		config: { keys: { inbox: { "inbox.activate": ["l"] } } },
	})),
	inbox: vi.fn(async (_fresh?: boolean) => answer),
	inboxEventsUrl: "/api/inbox/events",
	snooze: vi.fn(async () => answer),
	wake: vi.fn(async () => answer),
	close: vi.fn(async () => answer),
	reopen: vi.fn(async () => answer),
	// A daemon that never answers the document: the PR's frame shows anyway.
	doc: vi.fn((_pr: unknown, _signal?: AbortSignal) => new Promise(() => {})),
	warm: vi.fn(async () => {}),
}));
// The chat has its own stream and tests (packages/chat, host/chat.ts).
vi.mock("../host/chat.ts", () => ({
	createLiveChatHost: () => ({ host: {}, connect: () => () => {} }),
}));
vi.mock("@graphvim/chat", () => ({ Chat: () => null, CHAT_BINDINGS: [] }));
vi.mock("../api/client.ts", () => api);
vi.mock("@graphvim/review", () => ({
	configureFiles: () => ({ forRepo: () => undefined }),
	Review: () => <div data-review />,
	REVIEW_BINDINGS: [],
}));
// The PR's page past its frame needs only the snapshot's PR here.
vi.mock("../host/live.ts", () => ({
	createLiveHost: (initial: { pr: unknown }) => ({
		host: { snapshot: () => initial },
		connect: () => {},
	}),
}));

// The inbox's stream: each one opened sends the daemon's inbox.
const streams: string[] = [];
class InboxStream extends EventTarget {
	static readonly CLOSED = 2;
	readyState = 1;
	constructor(url: string) {
		super();
		streams.push(url);
		queueMicrotask(() =>
			this.dispatchEvent(
				new MessageEvent("inbox", { data: JSON.stringify(answer) }),
			),
		);
	}
	close() {
		this.readyState = InboxStream.CLOSED;
	}
}

beforeAll(() => {
	Object.defineProperty(HTMLElement.prototype, "getClientRects", {
		value: () => [{}],
	});
	HTMLElement.prototype.scrollIntoView = () => {};
	vi.stubGlobal("EventSource", InboxStream);
});

let dispose: (() => void) | undefined;
afterEach(() => {
	store.clear();
	dispose?.();
	document.body.innerHTML = "";
	sessionStorage.clear();
});

const open = async () => {
	const router = createRouter({
		routeTree,
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	const root = document.createElement("div");
	document.body.append(root);
	dispose = render(() => <RouterProvider router={router} />, root);
	await vi.waitFor(() =>
		expect(root.querySelector("[data-cursor]")).not.toBeNull(),
	);
	return { router, root };
};
const press = (key: string) =>
	window.dispatchEvent(new KeyboardEvent("keydown", { key }));

it("shows the daemon's inbox and opens a PR by its key in the same tab, with the config file's key", async () => {
	const { router, root } = await open();
	expect(streams).toEqual(["/api/inbox/events"]);
	expect(api.inbox).not.toHaveBeenCalled();
	expect(root.querySelector("[data-cursor]")?.textContent).toContain(
		"Add retry budget",
	);
	expect(
		root.querySelector("[data-cursor] [data-tip='Acme/api#12']"),
	).not.toBeNull();
	press("Enter");
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(router.state.location.pathname).toBe("/");
	press("l");
	await vi.waitFor(() =>
		expect(router.state.location.pathname).toBe("/pr/acme/old-api/12"),
	);
	await vi.waitFor(() =>
		expect(root.querySelector("[data-pr-frame]")?.textContent).toContain(
			"Add retry budget",
		),
	);
	expect(root.querySelector("[data-pr-frame]")?.textContent).toContain(
		"Acme/api#12",
	);
	expect(api.doc.mock.calls.at(-1)?.[0]).toEqual({
		owner: "acme",
		repo: "old-api",
		number: 12,
	});
});

it("snoozes and wakes a PR under its key, and keeps the view in the session", async () => {
	const { createInboxHost } = await import("../host/inbox.ts");
	const host = createInboxHost(() => {});
	await host.snooze(renamed, { kind: "activity" });
	expect(api.snooze).toHaveBeenCalledWith(renamed.key, { kind: "activity" });
	await host.wake(renamed);
	expect(api.wake).toHaveBeenCalledWith(renamed.key);
	await host.refresh();
	expect(api.inbox).toHaveBeenLastCalledWith(true);
	expect(createInboxHost(() => {}).last()).toEqual(answer);
	host.view.set({
		cursor: { key: "sec:author", index: 2 },
		folds: { snoozed: false },
		filter: "x",
	});
	expect(createInboxHost(() => {}).view.get()).toEqual({
		cursor: { key: "sec:author", index: 2 },
		folds: { snoozed: false },
		filter: "x",
	});
});

// Every text the root showed while it opens a PR with l.
const opening = async () => {
	const { root } = await open();
	const shown: string[] = [];
	const observer = new MutationObserver(() => shown.push(root.textContent));
	observer.observe(root, {
		subtree: true,
		childList: true,
		characterData: true,
	});
	press("l");
	return { root, shown, stop: () => observer.disconnect() };
};

it("opens a stored PR with no loading state", async () => {
	// The daemon answers a stored PR from its store in some milliseconds.
	api.doc.mockImplementationOnce(
		() =>
			new Promise((resolve) =>
				setTimeout(
					() =>
						resolve({
							pr: {
								title: "Add retry budget",
								owner: "Acme",
								repo: "api",
								number: 12,
							},
						}),
					30,
				),
			),
	);
	const { root, shown, stop } = await opening();
	await vi.waitFor(() =>
		expect(root.querySelector("[data-review]")).not.toBeNull(),
	);
	await new Promise((resolve) => setTimeout(resolve, 400));
	stop();
	expect(shown.some((text) => text.includes("Acme/api#12"))).toBe(true);
	expect(shown.some((text) => text.includes("Loading…"))).toBe(false);
	expect(root.textContent).not.toContain("Loading…");
});

it("says Loading… only when the document takes longer", async () => {
	const { root, stop } = await opening();
	await vi.waitFor(() =>
		expect(root.querySelector("[data-pr-frame]")).not.toBeNull(),
	);
	expect(root.textContent).not.toContain("Loading…");
	await vi.waitFor(() => expect(root.textContent).toContain("Loading…"));
	stop();
});
