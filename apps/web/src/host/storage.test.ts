import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	createPrStorage,
	createStorage,
	parseState,
	storageKey,
} from "./storage.ts";

const key = { owner: "o", repo: "r", number: 7 };

describe("storage", () => {
	beforeEach(() => localStorage.clear());

	it("keys by the PR's key and generation", () => {
		expect(storageKey({ key, generation: "g1" })).toBe("graphvim:o/r#7@g1");
	});

	it("does not read the state of one generation of a PR under another", () => {
		createPrStorage({ key, generation: "g1" }).storage.set("reviewed", {
			h1: true,
		});
		const next = createPrStorage({ key, generation: "g2" }).storage;
		expect(next.get("reviewed")).toBeUndefined();
		next.set("reviewed", { h2: true });
		expect(next.get("reviewed")).toEqual({ h2: true });
	});

	it("follows the PR to a new generation, says so, and drops the old ones", () => {
		const other = { key: { ...key, number: 8 }, generation: "g1" };
		createPrStorage(other).storage.set("reviewed", { h1: true });
		const one = createPrStorage({ key, generation: "g1" });
		one.storage.set("reviewed", { h1: true, h2: true });
		const listener = vi.fn();
		one.storage.onChange?.(listener);
		one.follow({ key, generation: "g1" });
		expect(listener).not.toHaveBeenCalled();
		one.follow({ key, generation: "g2" });
		expect(listener).toHaveBeenCalledTimes(1);
		expect(one.storage.get("reviewed")).toBeUndefined();
		one.storage.set("reviewed", { h3: true });
		expect(localStorage.getItem("graphvim:o/r#7@g1")).toBeNull();
		expect(
			createPrStorage({ key, generation: "g2" }).storage.get("reviewed"),
		).toEqual({ h3: true });
		// Another PR's state, and its generation, are left alone.
		expect(createPrStorage(other).storage.get("reviewed")).toEqual({
			h1: true,
		});
	});

	it("keeps one generation's state in memory apart from another's without a backing store", () => {
		const one = createPrStorage({ key, generation: "g1" }, null);
		one.storage.set("reviewed", { h1: true });
		one.follow({ key, generation: "g2" });
		expect(one.storage.get("reviewed")).toBeUndefined();
	});

	it("tells a page on the new generation when another tab writes it", () => {
		const one = createPrStorage({ key, generation: "g1" });
		const listener = vi.fn();
		one.storage.onChange?.(listener);
		one.follow({ key, generation: "g2" });
		listener.mockClear();
		const event = (name: string) =>
			window.dispatchEvent(
				new StorageEvent("storage", { key: name, storageArea: localStorage }),
			);
		event("graphvim:o/r#7@g1");
		expect(listener).not.toHaveBeenCalled();
		event("graphvim:o/r#7@g2");
		expect(listener).toHaveBeenCalledTimes(1);
	});

	it("keeps the state of a PR as one JSON object", () => {
		const storage = createStorage("k");
		storage.set("reviewed", { a: true, b: true });
		storage.set("tab", "notes");
		storage.set("zooms", { g: 1.5 });
		expect(JSON.parse(localStorage.getItem("k") ?? "")).toEqual({
			reviewed: { a: true, b: true },
			tab: "notes",
			zooms: { g: 1.5 },
		});
		const again = createStorage("k");
		expect(again.get("reviewed")).toEqual({ a: true, b: true });
		expect(again.get("tab")).toBe("notes");
		expect(again.get("folds")).toBeUndefined();
	});

	it("reads unreadable state as empty", () => {
		expect(parseState(null)).toEqual({});
		expect(parseState("{nope")).toEqual({});
		expect(parseState("[1]")).toEqual({});
		expect(parseState("3")).toEqual({});
		localStorage.setItem("bad", "{nope");
		expect(createStorage("bad").get("tab")).toBeUndefined();
	});

	it("lives in memory without a backing store", () => {
		const storage = createStorage("m", null);
		storage.set("tab", "x");
		expect(storage.get("tab")).toBe("x");
		expect(localStorage.getItem("m")).toBeNull();
	});

	it("writes only its own name over what another tab stored since", () => {
		const one = createStorage("k");
		const two = createStorage("k");
		one.set("reviewed", { h1: true });
		two.set("tab", "notes");
		expect(two.get("reviewed")).toEqual({ h1: true });
		two.set("reviewed", { h1: true, h2: true });
		one.set("folds", { f: true });
		expect(JSON.parse(localStorage.getItem("k") ?? "")).toEqual({
			reviewed: { h1: true, h2: true },
			tab: "notes",
			folds: { f: true },
		});
	});

	it("keeps the state in memory once the backing store refuses a write", () => {
		const backing: globalThis.Storage = {
			length: 0,
			clear: () => {},
			key: () => null,
			removeItem: () => {},
			getItem: () => JSON.stringify({ tab: "stored" }),
			setItem: () => {
				throw new Error("full");
			},
		};
		const storage = createStorage("k", backing);
		storage.set("reviewed", { h1: true });
		expect(storage.get("reviewed")).toEqual({ h1: true });
		expect(storage.get("tab")).toBe("stored");
	});

	it("calls back when another tab changes its key", () => {
		const storage = createStorage("k");
		const listener = vi.fn();
		const stop = storage.onChange?.(listener);
		const event = (key: string | null, storageArea = localStorage) =>
			window.dispatchEvent(new StorageEvent("storage", { key, storageArea }));
		event("other");
		event("k", sessionStorage);
		expect(listener).not.toHaveBeenCalled();
		event("k");
		event(null);
		expect(listener).toHaveBeenCalledTimes(2);
		stop?.();
		event("k");
		expect(listener).toHaveBeenCalledTimes(2);
	});
});
