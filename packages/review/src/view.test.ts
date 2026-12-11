import type { View, ViewInput } from "@graphvim/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewStorage, mergeView, VIEW_DELAY_MS } from "./view.ts";

const pr = (generation: string) => ({
	pr: {
		key: { owner: "acme", repo: "widgets", number: 7 },
		generation,
		owner: "acme",
		repo: "widgets",
		number: 7,
		url: "",
		title: "",
		bodyHTML: "",
		author: "kai",
		baseRefName: "main",
		headRefName: "kai/limits",
		headOid: "head",
		mergeBaseOid: "",
		additions: 0,
		deletions: 0,
		status: {
			state: "OPEN" as const,
			isDraft: false,
			reviewers: [],
			ci: "passed" as const,
			merge: "ready" as const,
		},
	},
});

// A daemon that answers each write when the test says so, merging it as the
// daemon does.
function daemon(generation = "g1") {
	let stored: View = { generation, rev: 0 };
	const writes: { input: ViewInput; keepalive: boolean }[] = [];
	const waiting: (() => void)[] = [];
	const send = vi.fn((input: ViewInput, keepalive: boolean) => {
		writes.push({ input, keepalive });
		return new Promise<View | undefined>((resolve) =>
			waiting.push(() => {
				const { generation: g, ...patch } = input;
				if (g !== stored.generation) return resolve(undefined);
				stored = mergeView({ ...stored, rev: stored.rev + 1 }, patch);
				resolve(stored);
			}),
		);
	});
	return {
		send,
		writes,
		view: () => stored,
		set: (view: View) => {
			stored = view;
		},
		answer: async () => {
			waiting.shift()?.();
			await Promise.resolve();
			await Promise.resolve();
		},
	};
}

const tick = async () => {
	for (let i = 0; i < 4; i++) await Promise.resolve();
};

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("view storage", () => {
	it("starts from the view the document came with", () => {
		const d = daemon();
		const { storage } = createViewStorage(
			{
				...pr("g1"),
				view: { generation: "g1", rev: 3, reviewed: { h1: true }, tab: "x" },
			},
			d.send,
		);
		expect(storage.get("reviewed")).toEqual({ h1: true });
		expect(storage.get("tab")).toBe("x");
		expect(storage.get("folds")).toBeUndefined();
	});

	it("changes at once and sends only the entries that changed, a mark without waiting", async () => {
		const d = daemon();
		const { storage } = createViewStorage(
			{
				...pr("g1"),
				view: { generation: "g1", rev: 1, reviewed: { h1: true } },
			},
			d.send,
		);
		storage.set("reviewed", { h1: true, h2: true });
		expect(storage.get("reviewed")).toEqual({ h1: true, h2: true });
		expect(d.writes).toEqual([
			{ input: { generation: "g1", reviewed: { h2: true } }, keepalive: false },
		]);
	});

	it("waits for the cursor and the tab to stop moving, then sends them in one write", async () => {
		const d = daemon();
		const { storage } = createViewStorage(pr("g1"), d.send);
		storage.set("cursors", { review: "a" });
		vi.advanceTimersByTime(VIEW_DELAY_MS - 1);
		storage.set("cursors", { review: "b" });
		storage.set("tab", "review");
		vi.advanceTimersByTime(VIEW_DELAY_MS - 1);
		expect(d.writes).toEqual([]);
		expect(storage.get("cursors")).toEqual({ review: "b" });
		vi.advanceTimersByTime(1);
		expect(d.writes.map((w) => w.input)).toEqual([
			{ generation: "g1", cursors: { review: "b" }, tab: "review" },
		]);
	});

	it("sends one write at a time, in order, with what changed meanwhile after it", async () => {
		const d = daemon();
		const { storage } = createViewStorage(pr("g1"), d.send);
		storage.set("reviewed", { h1: true });
		storage.set("reviewed", { h1: false });
		storage.set("folds", { f: true });
		expect(d.writes).toHaveLength(1);
		expect(storage.get("reviewed")).toEqual({ h1: false });
		await d.answer();
		expect(d.writes.map((w) => w.input)).toEqual([
			{ generation: "g1", reviewed: { h1: true } },
			{ generation: "g1", reviewed: { h1: false }, folds: { f: true } },
		]);
		// The first answer does not take back what waits.
		expect(storage.get("reviewed")).toEqual({ h1: false });
		await d.answer();
		expect(d.view()).toMatchObject({ rev: 2, reviewed: { h1: false } });
		expect(storage.get("reviewed")).toEqual({ h1: false });
	});

	it("shows another page's writes, keeping its own on top, and the newest view whichever way it came", async () => {
		const d = daemon();
		const view = createViewStorage(pr("g1"), d.send);
		const changed = vi.fn();
		view.storage.onChange?.(changed);
		view.storage.set("reviewed", { h1: true });
		// Another page's write, before this page's is answered.
		view.receive({ generation: "g1", rev: 1, reviewed: { h2: true } });
		expect(changed).toHaveBeenCalledTimes(1);
		expect(view.storage.get("reviewed")).toEqual({ h2: true, h1: true });
		// An older view, as a document read before it, changes nothing.
		view.receive({ generation: "g1", rev: 1, reviewed: {} });
		view.follow({ ...pr("g1"), view: { generation: "g1", rev: 0 } });
		expect(changed).toHaveBeenCalledTimes(1);
		d.set({ generation: "g1", rev: 1, reviewed: { h2: true } });
		await d.answer();
		expect(view.storage.get("reviewed")).toEqual({ h2: true, h1: true });
		// The page's own answer shows what it showed: no change to tell.
		expect(changed).toHaveBeenCalledTimes(1);
	});

	it("shows a newer view that came before the answer to its own write", async () => {
		const d = daemon();
		const view = createViewStorage(pr("g1"), d.send);
		view.storage.set("reviewed", { h1: true });
		// Another page unmarks it after this page's write reached the daemon.
		view.receive({ generation: "g1", rev: 2, reviewed: { h1: false } });
		await d.answer();
		expect(view.storage.get("reviewed")).toEqual({ h1: false });
	});

	it("tries a write that did not get through again, with what changed since on top", async () => {
		const d = daemon();
		let failing = true;
		const send = vi.fn((input: ViewInput, keepalive: boolean) =>
			failing ? Promise.reject(new Error("offline")) : d.send(input, keepalive),
		);
		const { storage } = createViewStorage(pr("g1"), send);
		storage.set("reviewed", { h1: true });
		await tick();
		// Tried again after a second, doubling.
		await vi.advanceTimersByTimeAsync(999);
		expect(send).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(send).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1999);
		expect(send).toHaveBeenCalledTimes(2);
		// A new mark tries at once, with the one that failed.
		failing = false;
		storage.set("reviewed", { h1: true, h2: true });
		expect(storage.get("reviewed")).toEqual({ h1: true, h2: true });
		expect(send).toHaveBeenLastCalledWith(
			{ generation: "g1", reviewed: { h1: true, h2: true } },
			false,
		);
		await d.answer();
		expect(d.view()).toMatchObject({
			rev: 1,
			reviewed: { h1: true, h2: true },
		});
		await vi.advanceTimersByTimeAsync(60_000);
		expect(send).toHaveBeenCalledTimes(3);
	});

	it("takes back a write that was refused", async () => {
		const { storage, receive } = createViewStorage(
			pr("g1"),
			async () => undefined,
		);
		receive({ generation: "g1", rev: 1, folds: { f: true } });
		storage.set("folds", { f: false });
		expect(storage.get("folds")).toEqual({ f: false });
		await tick();
		expect(storage.get("folds")).toEqual({ f: true });
	});

	it("sends what waits at once, alongside a write in flight, when the page goes away", () => {
		const d = daemon();
		const { storage, flush } = createViewStorage(pr("g1"), d.send);
		storage.set("reviewed", { h1: true });
		storage.set("cursors", { review: "h1:head" });
		flush(true);
		expect(d.writes).toEqual([
			{ input: { generation: "g1", reviewed: { h1: true } }, keepalive: false },
			{
				input: { generation: "g1", cursors: { review: "h1:head" } },
				keepalive: true,
			},
		]);
		flush(true);
		expect(d.writes).toHaveLength(2);
	});

	it("drops what was written for an old generation and takes the new one's view", async () => {
		const d = daemon();
		const view = createViewStorage(
			{
				...pr("g1"),
				view: { generation: "g1", rev: 2, reviewed: { h1: true } },
			},
			d.send,
		);
		const changed = vi.fn();
		view.storage.onChange?.(changed);
		view.storage.set("reviewed", { h1: true, h2: true });
		view.storage.set("tab", "notes");
		// Another page on the new generation wrote before this page's document
		// of it arrived; the document was read before that write.
		view.receive({ generation: "g2", rev: 1, reviewed: { h1: true } });
		expect(view.storage.get("reviewed")).toEqual({ h1: true, h2: true });
		view.follow({ ...pr("g2"), view: { generation: "g2", rev: 0 } });
		expect(changed).toHaveBeenCalledTimes(1);
		expect(view.storage.get("reviewed")).toEqual({ h1: true });
		expect(view.storage.get("tab")).toBeUndefined();
		// The old generation's write is refused, and nothing of it comes back.
		d.set({ generation: "g2", rev: 1 });
		await d.answer();
		vi.advanceTimersByTime(VIEW_DELAY_MS);
		expect(d.writes).toHaveLength(1);
		expect(view.storage.get("reviewed")).toEqual({ h1: true });
		// New writes are for the new generation.
		view.storage.set("reviewed", { h1: false });
		expect(d.writes[1]?.input).toEqual({
			generation: "g2",
			reviewed: { h1: false },
		});
	});
});
