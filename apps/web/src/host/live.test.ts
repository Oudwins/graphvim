import type { DocEvent, Snapshot } from "@graphvim/protocol";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { snapshot } from "../test/fixtures.ts";

// Each `GET …/doc` the host makes, answered by the test when it likes.
const requests: {
	resolve: (next: Snapshot) => void;
	reject: (err: Error) => void;
}[] = [];
let handlers: Parameters<typeof import("./events.ts").connectEvents>[1];
const closed = vi.fn();
// The PR each API call was made for.
const asked: [string, unknown][] = [];
// The body of each view write.
const views: unknown[] = [];

vi.mock("../api/client.ts", () => ({
	ApiError: class extends Error {
		constructor(
			readonly status: number,
			message: string,
		) {
			super(message);
		}
	},
	eventsUrl: (pr: unknown) => {
		asked.push(["events", pr]);
		return "/events";
	},
	doc: (pr: unknown) => {
		asked.push(["doc", pr]);
		return new Promise<Snapshot>((resolve, reject) =>
			requests.push({ resolve, reject }),
		);
	},
	addComment: async (pr: unknown) => {
		asked.push(["addComment", pr]);
		return { seq: 1, entries: [] };
	},
	patchView: (pr: unknown, input: unknown) => {
		asked.push(["patchView", pr]);
		views.push(input);
		return new Promise(() => {});
	},
}));
vi.mock("./events.ts", () => ({
	connectEvents: (_url: string, on: typeof handlers) => {
		handlers = on;
		return closed;
	},
}));
vi.mock("./engines.ts", () => ({ liveEngines: () => ({}) }));
vi.mock("../export/download.ts", () => ({ exportReview: () => {} }));

const { createLiveHost } = await import("./live.ts");
const store = await import("./store.ts");
const { ApiError } = await import("../api/client.ts");

const titled = (title: string) => ({
	...snapshot,
	pr: { ...snapshot.pr, title },
});
const docEvent = (title: string): DocEvent => {
	const { pr, tabs, sources, issues, stale } = titled(title);
	return { pr, tabs, sources, issues, stale };
};
const settle = async () => {
	await new Promise((resolve) => setTimeout(resolve));
	flush();
};

const opened: (() => void)[] = [];
const setup = () => {
	const { host, connect } = createLiveHost(
		snapshot,
		() => {},
		() => {},
		() => {},
	);
	const failures: string[] = [];
	// The messages not taken down again.
	const shown = new Set<string>();
	host.onFailure?.((message) => {
		failures.push(message);
		shown.add(message);
		return () => shown.delete(message);
	});
	const close = connect();
	opened.push(close);
	const title = () => host.snapshot().pr.title;
	return { host, close, title, failures, shown };
};

afterEach(() => {
	for (const close of opened.splice(0)) close();
	store.clear();
	requests.length = 0;
	asked.length = 0;
	views.length = 0;
	vi.useRealTimers();
});

describe("the live host's PR", () => {
	it("addresses the PR by its key, not by GitHub's spelling of a renamed repository", async () => {
		const renamed = {
			...snapshot,
			pr: { ...snapshot.pr, owner: "NewCo", repo: "gadgets" },
		};
		const { host, connect } = createLiveHost(
			renamed,
			() => {},
			() => {},
			() => {},
		);
		opened.push(connect());
		await host.mutations?.addComment({ id: "w1", body: "x" });
		handlers.opened();
		const key = { owner: "o", repo: "r", number: 7 };
		expect(asked).toEqual([
			["events", key],
			["addComment", key],
			["doc", key],
		]);
		host.storage.set("reviewed", { h1: true });
		expect(asked.at(-1)).toEqual(["patchView", key]);
		expect(views).toEqual([{ generation: "g1", reviewed: { h1: true } }]);
	});

	it("keeps the view state the document came with in its storage, and follows the view events", () => {
		const { host, connect } = createLiveHost(
			{
				...snapshot,
				view: { generation: "g1", rev: 1, reviewed: { h1: true } },
			},
			() => {},
			() => {},
			() => {},
		);
		opened.push(connect());
		expect(host.snapshot().view).toBeUndefined();
		expect(host.storage.get("reviewed")).toEqual({ h1: true });
		const changed = vi.fn();
		host.storage.onChange?.(changed);
		handlers.view({ generation: "g1", rev: 2, reviewed: { h1: false } });
		expect(changed).toHaveBeenCalledTimes(1);
		expect(host.storage.get("reviewed")).toEqual({ h1: false });
	});

	it("keeps the checkout status the stream gives, the newest", () => {
		const { host } = setup();
		expect(host.checkout?.()).toBeUndefined();
		handlers.checkout({ state: "cloning", head: "abc" });
		handlers.checkout({ state: "ready", head: "abc" });
		flush();
		expect(host.checkout?.()).toEqual({ state: "ready", head: "abc" });
	});

	it("reads no marks saved for the PR before it was built again from nothing", async () => {
		const { host } = setup();
		host.storage.set("reviewed", { h1: true });
		const changed = vi.fn();
		host.storage.onChange?.(changed);
		handlers.base({ diff: "new" });
		requests[0]?.resolve({
			...snapshot,
			pr: { ...snapshot.pr, generation: "g2" },
		});
		await settle();
		expect(changed).toHaveBeenCalledTimes(1);
		expect(host.storage.get("reviewed")).toBeUndefined();
	});
});

describe("the live host's refetch", () => {
	it("applies a fetched document", async () => {
		const { title } = setup();
		handlers.base({ diff: "new" });
		requests[0]?.resolve(titled("fetched"));
		await settle();
		expect(title()).toBe("fetched");
	});

	it("keeps the current parts a fetched document has unchanged", async () => {
		const { host, title } = setup();
		handlers.base({ diff: "new" });
		requests[0]?.resolve(structuredClone(titled("fetched")));
		await settle();
		expect(title()).toBe("fetched");
		expect(host.snapshot().tabs).toBe(snapshot.tabs);
		expect(host.snapshot().hunks).toBe(snapshot.hunks);
	});

	it("does not let a refetch asked before a doc event overwrite it, and asks again", async () => {
		const { title } = setup();
		handlers.base({ diff: "new" });
		handlers.doc(docEvent("from the event"));
		flush();
		expect(title()).toBe("from the event");
		expect(requests).toHaveLength(2);
		requests[0]?.resolve(titled("fetched before the event"));
		await settle();
		expect(title()).toBe("from the event");
		requests[1]?.resolve(titled("fetched after the event"));
		await settle();
		expect(title()).toBe("fetched after the event");
	});

	it("keeps the newer of two overlapping refetches when they land out of order", async () => {
		const { title, failures } = setup();
		handlers.base({ diff: "new" });
		handlers.opened();
		requests[1]?.resolve(titled("second"));
		await settle();
		requests[0]?.resolve(titled("first"));
		await settle();
		expect(title()).toBe("second");
		handlers.base({ diff: "changed" });
		handlers.base({ diff: "changed" });
		requests[2]?.reject(new Error("older request failed"));
		requests[3]?.resolve(titled("third"));
		await settle();
		expect(title()).toBe("third");
		expect(failures).toEqual([]);
	});

	it("does not ask again for a doc event when no refetch is in flight", () => {
		const { title } = setup();
		handlers.doc(docEvent("from the event"));
		flush();
		expect(title()).toBe("from the event");
		expect(requests).toHaveLength(0);
	});

	it("reports nothing once closed, the store keeping the last answer", async () => {
		const { host, title, close, failures } = setup();
		handlers.base({ diff: "new" });
		handlers.base({ diff: "new" });
		close();
		expect(closed).toHaveBeenCalled();
		requests[0]?.resolve(titled("dropped: asked before the second"));
		requests[1]?.reject(new Error("late failure"));
		await settle();
		expect(title()).toBe(snapshot.pr.title);
		expect(failures).toEqual([]);
		expect(host.connection()).toBe("connecting");
	});
});

describe("the live host on a stream open", () => {
	it("picks up a write made between the route's fetch and the first open", async () => {
		const { title } = setup();
		handlers.connection("connecting");
		handlers.opened();
		expect(requests).toHaveLength(1);
		requests[0]?.resolve(titled("written before the open"));
		await settle();
		expect(title()).toBe("written before the open");
	});

	it("refetches on every open, so a host built from an old document catches up", async () => {
		const { title } = setup();
		handlers.opened();
		requests[0]?.resolve(titled("first open"));
		await settle();
		handlers.connection("offline");
		handlers.connection("connecting");
		handlers.opened();
		requests[1]?.resolve(titled("after the drop"));
		await settle();
		expect(title()).toBe("after the drop");
	});

	it("says live only once the document fetched for the open is in", async () => {
		const { host } = setup();
		handlers.connection("connecting");
		handlers.opened();
		flush();
		expect(host.connection()).toBe("connecting");
		handlers.doc(docEvent("during the open"));
		requests[0]?.resolve(titled("dropped"));
		await settle();
		expect(host.connection()).toBe("connecting");
		requests[1]?.resolve(titled("current"));
		await settle();
		expect(host.connection()).toBe("live");
	});

	it("says offline when the document for the open cannot be fetched", async () => {
		const { host, failures } = setup();
		handlers.opened();
		requests[0]?.reject(new Error("gone"));
		await settle();
		expect(host.connection()).toBe("offline");
		expect(failures).toEqual(["could not reload the document: gone"]);
	});

	it("does not say live when a fetch lands after the stream dropped", async () => {
		const { host } = setup();
		handlers.base({ diff: "new" });
		handlers.connection("offline");
		requests[0]?.resolve(titled("fetched"));
		await settle();
		expect(host.connection()).toBe("offline");
	});
});

describe("the live host after a failed fetch", () => {
	// Lets the fetch's answer reach the host without real time passing.
	const answered = async () => {
		await vi.advanceTimersByTimeAsync(0);
		flush();
	};

	it("tries again after 1 s, then 2 s, and is live once a fetch succeeds", async () => {
		vi.useFakeTimers();
		const { host, title, failures } = setup();
		handlers.opened();
		requests[0]?.reject(new Error("gone"));
		await answered();
		expect(host.connection()).toBe("offline");
		await vi.advanceTimersByTimeAsync(999);
		expect(requests).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(requests).toHaveLength(2);
		requests[1]?.reject(new Error("still gone"));
		await answered();
		await vi.advanceTimersByTimeAsync(1999);
		expect(requests).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(requests).toHaveLength(3);
		requests[2]?.resolve(titled("healed"));
		await answered();
		expect(title()).toBe("healed");
		expect(host.connection()).toBe("live");
		expect(failures).toEqual(["could not reload the document: gone"]);
	});

	it("takes the reload failure down once a reload succeeds, and only that one", async () => {
		vi.useFakeTimers();
		const { shown } = setup();
		handlers.opened();
		handlers.failure("review refused");
		requests[0]?.reject(new Error("bad gateway"));
		await answered();
		expect([...shown]).toEqual([
			"review refused",
			"could not reload the document: bad gateway",
		]);
		await vi.advanceTimersByTimeAsync(1000);
		requests[1]?.resolve(titled("healed"));
		await answered();
		expect([...shown]).toEqual(["review refused"]);
	});

	it("takes the reload failure down when a later try finds the PR gone", async () => {
		vi.useFakeTimers();
		const { host, shown } = setup();
		handlers.opened();
		requests[0]?.reject(new Error("bad gateway"));
		await answered();
		expect([...shown]).toEqual(["could not reload the document: bad gateway"]);
		await vi.advanceTimersByTimeAsync(1000);
		requests[1]?.reject(new ApiError(404, "no such pull request"));
		await answered();
		expect(host.connection()).toBe("gone");
		expect([...shown]).toEqual([]);
	});

	it("waits at most 30 s between tries", async () => {
		vi.useFakeTimers();
		setup();
		handlers.opened();
		for (const wait of [1, 2, 4, 8, 16, 30, 30]) {
			requests.at(-1)?.reject(new Error("gone"));
			await answered();
			const asked = requests.length;
			await vi.advanceTimersByTimeAsync(wait * 1000 - 1);
			expect(requests).toHaveLength(asked);
			await vi.advanceTimersByTimeAsync(1);
			expect(requests).toHaveLength(asked + 1);
		}
	});

	it("stops trying when the stream drops or the host closes", async () => {
		vi.useFakeTimers();
		setup();
		handlers.opened();
		requests[0]?.reject(new Error("gone"));
		await answered();
		handlers.connection("connecting");
		await vi.advanceTimersByTimeAsync(60_000);
		expect(requests).toHaveLength(1);

		const { close } = setup();
		handlers.opened();
		requests[1]?.reject(new Error("gone"));
		await answered();
		close();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(requests).toHaveLength(2);
	});

	it("does not try again when the stream is not open", async () => {
		vi.useFakeTimers();
		setup();
		handlers.base({ diff: "new" });
		requests[0]?.reject(new Error("gone"));
		await answered();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(requests).toHaveLength(1);
	});
});

describe("the live host when the daemon answers the stream with an error", () => {
	it("stops following a PR whose document the daemon no longer has", async () => {
		vi.useFakeTimers();
		const { host, failures } = setup();
		closed.mockClear();
		handlers.connection("offline");
		handlers.closed();
		requests[0]?.reject(new ApiError(404, "unknown pull request"));
		await vi.advanceTimersByTimeAsync(0);
		flush();
		expect(host.connection()).toBe("gone");
		expect(closed).toHaveBeenCalled();
		expect(failures).toEqual([]);
	});

	it("keeps following when the document still loads, and reports a failure once", async () => {
		const { host, title, failures } = setup();
		closed.mockClear();
		handlers.closed();
		requests[0]?.resolve(titled("still there"));
		await settle();
		expect(title()).toBe("still there");
		for (const at of [1, 2]) {
			handlers.closed();
			requests[at]?.reject(new Error("bad gateway"));
			await settle();
		}
		expect(host.connection()).toBe("connecting");
		expect(closed).not.toHaveBeenCalled();
		expect(failures).toEqual(["could not reload the document: bad gateway"]);
	});
});
