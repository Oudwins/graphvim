import type { Snapshot } from "@graphvim/protocol";
import {
	type Engines,
	type Host,
	Review,
	type UiState,
} from "@graphvim/review";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { expect, it } from "vitest";
import { prerender } from "./prerender.tsx";

const snapshot: Snapshot = {
	pr: {
		key: { owner: "o", repo: "r", number: 7 },
		generation: "g1",
		owner: "o",
		repo: "r",
		number: 7,
		url: "https://github.com/o/r/pull/7",
		title: "A PR",
		bodyHTML: "",
		author: "a",
		baseRefName: "main",
		headRefName: "f",
		headOid: "head",
		mergeBaseOid: "base",
		diffHash: "hash",
		additions: 0,
		deletions: 0,
		status: {
			state: "OPEN",
			isDraft: false,
			reviewers: [],
			ci: "passed",
			merge: "ready",
		},
	},
	files: [],
	hunks: [],
	tabs: [
		{
			id: "one",
			title: "One",
			blocks: [{ id: "p", type: "prose", markdown: "first" }],
		},
		{
			id: "two",
			title: "Two",
			blocks: [{ id: "p", type: "prose", markdown: "second" }],
		},
	],
	sources: {},
	issues: [],
	stale: false,
};

const engines = (markdown: Engines["markdown"]): Engines => ({
	markdown,
	highlight: async () => [],
	layout: () => Promise.reject(new Error("unused")),
	signature: async () => [],
});

const settle = async () => {
	for (let i = 0; i < 5; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		flush();
	}
};

const press = async (...keys: string[]) => {
	for (const key of keys) {
		const [mod, name] = key.length > 1 ? key.split("-") : [];
		window.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: name ?? key,
				metaKey: mod === "Meta",
				bubbles: true,
				cancelable: true,
			}),
		);
		flush();
	}
	await settle();
};

it("leaves the keys to the page while it renders a tab off-screen", async () => {
	const values: Partial<UiState> = {};
	const host: Host = {
		snapshot: () => snapshot,
		live: () => undefined,
		connection: () => "live",
		engines: engines(async ({ text }) => `<p>${text}</p>`),
		storage: {
			get: (key) => values[key],
			set: (key, value) => {
				values[key] = value;
			},
		},
	};
	const root = document.createElement("div");
	document.body.append(root);
	const dispose = render(() => <Review host={host} />, root);
	await settle();

	// The first tab's markdown is held, so it stays rendered off-screen.
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const done = prerender(
		host,
		engines(({ text }) => held.then(() => text)),
		() => {},
	);
	await settle();
	const offscreen = document.querySelector('body > [aria-hidden="true"]');
	if (!offscreen) throw new Error("nothing rendered off-screen");
	expect(offscreen.textContent).toContain("first");

	await press("g", "t");
	expect(values.tab).toBe("two");
	expect(
		root.querySelector(".gv-tab:not([hidden]) .gv-prose")?.textContent,
	).toBe("second");
	expect(offscreen.textContent).toContain("first");
	expect(offscreen.textContent).not.toContain("second");

	await press(":");
	expect(root.querySelector(".gv-prompt")).not.toBeNull();
	expect(document.querySelectorAll(".gv-prompt")).toHaveLength(1);
	// The line has focus, so its Escape goes there.
	document.activeElement?.dispatchEvent(
		new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
	);
	await press("Meta-k");
	expect(root.querySelector(".gv-palette")).not.toBeNull();
	expect(offscreen.querySelector(".gv-palette")).toBeNull();

	release();
	const { late } = await done;
	expect(late).toEqual([]);
	// The off-screen render keeps its state to itself.
	expect(localStorage.length).toBe(0);
	dispose();
	root.remove();
});
