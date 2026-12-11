import { type EngineTable, key } from "@graphvim/engines";
import type { Snapshot } from "@graphvim/protocol";
import type { Engines } from "@graphvim/review";
import { afterEach, describe, expect, it, vi } from "vitest";
import { countingEngines, prerender, settled } from "./prerender.tsx";

const emptyTable = (): EngineTable => ({
	markdown: {},
	highlight: {},
	layout: {},
	signature: {},
});

describe("countingEngines", () => {
	it("counts calls until they settle, failed ones included", async () => {
		let finish = (_: string) => {};
		const counter = countingEngines(
			{
				markdown: () =>
					new Promise((resolve) => {
						finish = resolve;
					}),
				highlight: () => Promise.reject(new Error("no")),
				layout: () => Promise.reject(new Error("no")),
				signature: () => Promise.resolve([]),
			},
			emptyTable(),
		);
		const md = counter.engines.markdown({ text: "x" });
		const hl = counter.engines.highlight({ path: "a", text: "b" });
		expect(counter.pending()).toBe(2);
		await hl.catch(() => {});
		await new Promise((resolve) => setTimeout(resolve));
		expect(counter.pending()).toBe(1);
		finish("<p>x</p>");
		expect(await md).toBe("<p>x</p>");
		expect(await settled(counter, 1000)).toBe(true);
		expect(counter.pending()).toBe(0);
	});

	it("keeps only the answers it was asked for", async () => {
		const table = emptyTable();
		const counter = countingEngines(
			{
				markdown: async ({ text }) => `<p>${text}</p>`,
				highlight: () => Promise.reject(new Error("no")),
				layout: () => Promise.reject(new Error("no")),
				signature: async () => [],
			},
			table,
		);
		await counter.engines.markdown({ text: "x" });
		await counter.engines.highlight({ path: "a", text: "b" }).catch(() => {});
		await settled(counter, 1000);
		expect(table).toEqual({
			markdown: { [key("markdown", { text: "x" })]: "<p>x</p>" },
			highlight: {},
			layout: {},
			signature: {},
		});
	});

	it("gives up after the timeout and says so", async () => {
		const counter = countingEngines(
			{
				markdown: () => new Promise(() => {}),
				highlight: () => Promise.reject(new Error("no")),
				layout: () => Promise.reject(new Error("no")),
				signature: async () => [],
			},
			emptyTable(),
		);
		counter.engines.markdown({ text: "x" });
		expect(await settled(counter, 50)).toBe(false);
	});
});

describe("prerender", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("reports a tab late only for its own calls", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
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
					id: "slow",
					title: "Slow",
					blocks: [{ id: "a", type: "prose", markdown: "slow" }],
				},
				{
					id: "fast",
					title: "Fast",
					blocks: [{ id: "b", type: "prose", markdown: "fast" }],
				},
			],
			sources: {},
			issues: [],
			stale: false,
		};
		const engines: Engines = {
			// The first tab's call never answers.
			markdown: ({ text }) =>
				text === "slow" ? new Promise(() => {}) : Promise.resolve(text),
			highlight: async () => [],
			layout: () => Promise.reject(new Error("no")),
			signature: async () => [],
		};
		const done = prerender(
			{
				snapshot: () => snapshot,
				live: () => undefined,
				connection: () => "offline",
				engines,
				storage: { get: () => undefined, set: () => {} },
			},
			engines,
			() => {},
		);
		// Past the first tab's limit, then past the second's.
		await vi.advanceTimersByTimeAsync(30_000);
		await vi.advanceTimersByTimeAsync(30_000);
		const { late, table } = await done;
		expect(late).toEqual(["Slow"]);
		expect(Object.values(table.markdown)).toEqual(["fast"]);
	});
});
