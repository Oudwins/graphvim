import type { View, ViewInput } from "@graphvim/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { snapshot } from "../test/fixtures.ts";

// Each PATCH …/view the host makes, answered by the test.
const writes: {
	pr: unknown;
	input: ViewInput;
	keepalive: boolean;
	resolve: (view: View) => void;
	reject: (err: Error) => void;
}[] = [];

vi.mock("../api/client.ts", () => ({
	ApiError: class extends Error {
		constructor(
			readonly status: number,
			message: string,
		) {
			super(message);
		}
	},
	patchView: (pr: unknown, input: ViewInput, keepalive = false) =>
		new Promise<View>((resolve, reject) =>
			writes.push({ pr, input, keepalive, resolve, reject }),
		),
}));

const { createPrStorage } = await import("./storage.ts");
const { ApiError } = await import("../api/client.ts");

const settle = async () => {
	for (let i = 0; i < 4; i++) await Promise.resolve();
};

const setup = () => {
	const shown = new Set<string>();
	const fail = vi.fn((message: string) => {
		shown.add(message);
		return [() => shown.delete(message)];
	});
	const view = createPrStorage(
		{ ...snapshot, view: { generation: "g1", rev: 1, reviewed: { h1: true } } },
		fail,
	);
	return { view, fail, shown };
};

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	writes.length = 0;
	vi.useRealTimers();
});

describe("the PR's view storage", () => {
	it("writes the PR's view on the daemon by its key and generation, and shows the answer", async () => {
		const { view } = setup();
		expect(view.storage.get("reviewed")).toEqual({ h1: true });
		view.storage.set("reviewed", { h1: true, h2: true });
		expect(
			writes.map(({ pr, input, keepalive }) => [pr, input, keepalive]),
		).toEqual([
			[
				{ owner: "o", repo: "r", number: 7 },
				{ generation: "g1", reviewed: { h2: true } },
				false,
			],
		]);
		writes[0]?.resolve({
			generation: "g1",
			rev: 3,
			reviewed: { h1: true, h2: true, h3: true },
		});
		await settle();
		expect(view.storage.get("reviewed")).toEqual({
			h1: true,
			h2: true,
			h3: true,
		});
	});

	it("sends a cursor move once it stops, and at once when the page goes away", async () => {
		const { view } = setup();
		const stop = view.listen();
		view.storage.set("cursors", { review: "h1:head" });
		view.storage.set("tab", "review");
		vi.advanceTimersByTime(100);
		expect(writes).toEqual([]);
		window.dispatchEvent(new Event("pagehide"));
		expect(writes.map(({ input, keepalive }) => [input, keepalive])).toEqual([
			[
				{ generation: "g1", cursors: { review: "h1:head" }, tab: "review" },
				true,
			],
		]);
		// What changed after, as the page stops listening.
		view.storage.set("tab", "notes");
		stop();
		expect(writes.at(-1)?.input).toEqual({ generation: "g1", tab: "notes" });
		expect(writes.at(-1)?.keepalive).toBe(true);
		window.dispatchEvent(new Event("pagehide"));
		expect(writes).toHaveLength(2);
	});

	it("drops a write for another generation, or for a PR that is gone, without a word", async () => {
		const { view, fail } = setup();
		view.storage.set("reviewed", { h1: false });
		writes[0]?.reject(new ApiError(409, "another generation"));
		await settle();
		expect(view.storage.get("reviewed")).toEqual({ h1: true });
		view.storage.set("folds", { f: true });
		writes[1]?.reject(new ApiError(404, "unknown pull request"));
		await settle();
		expect(view.storage.get("folds")).toBeUndefined();
		expect(fail).not.toHaveBeenCalled();
		vi.advanceTimersByTime(60_000);
		expect(writes).toHaveLength(2);
	});

	it("says why the daemon refused a write, and drops it", async () => {
		const { view, shown } = setup();
		view.storage.set("folds", { f: true });
		writes[0]?.reject(new ApiError(400, "bad body"));
		await settle();
		expect([...shown]).toEqual(["could not save the view: bad body"]);
		expect(view.storage.get("folds")).toBeUndefined();
	});

	it("tries a write that did not get through again, saying so once until one does", async () => {
		const { view, fail, shown } = setup();
		view.storage.set("reviewed", { h1: false });
		writes[0]?.reject(new TypeError("Failed to fetch"));
		await settle();
		expect(view.storage.get("reviewed")).toEqual({ h1: false });
		await vi.advanceTimersByTimeAsync(1000);
		writes[1]?.reject(new ApiError(502, "daemon busy"));
		await settle();
		expect(fail).toHaveBeenCalledTimes(1);
		expect([...shown]).toEqual(["could not save the view: Failed to fetch"]);
		await vi.advanceTimersByTimeAsync(2000);
		expect(writes[2]?.input).toEqual({
			generation: "g1",
			reviewed: { h1: false },
		});
		writes[2]?.resolve({ generation: "g1", rev: 2, reviewed: { h1: false } });
		await settle();
		expect([...shown]).toEqual([]);
	});
});
