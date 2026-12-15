import type { Inbox, InboxPR, Reviewer } from "@graphvim/protocol";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
	inboxEventsUrl: "/api/inbox/events",
	inbox: vi.fn(),
	snooze: vi.fn(),
	wake: vi.fn(),
	close: vi.fn(),
	reopen: vi.fn(),
	doc: vi.fn(() => new Promise(() => {})),
}));
vi.mock("../api/client.ts", () => api);

// An EventSource the test opens, pushes to, fails and closes by hand.
class FakeSource extends EventTarget {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSED = 2;
	static all: FakeSource[] = [];
	readyState = FakeSource.CONNECTING;
	constructor(readonly url: string) {
		super();
		FakeSource.all.push(this);
	}
	push(name: string, data: unknown) {
		this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
	}
	// An error EventSource retries by itself (`closed` false) or gives up on.
	fail(closed: boolean) {
		this.readyState = closed ? FakeSource.CLOSED : FakeSource.CONNECTING;
		this.dispatchEvent(new Event("error"));
	}
	close() {
		this.readyState = FakeSource.CLOSED;
	}
}

const latest = () => FakeSource.all.at(-1);
let hidden = false;
const setHidden = (value: boolean) => {
	hidden = value;
	document.dispatchEvent(new Event("visibilitychange"));
};

// The daemon's inbox at version v, its title telling it apart.
const at = (version: number): Inbox => ({
	version,
	viewer: { login: "rin" },
	groups: [],
	snoozed: [],
	fetchedAt: `2026-12-03T14:00:0${version}Z`,
	truncated: false,
	revalidating: false,
});
const pr = { key: { owner: "acme", repo: "old-api", number: 12 } } as InboxPR;

// A fresh module each test: the host keeps the last inbox while the app runs.
const following = async () => {
	const { createInboxHost } = await import("./inbox.ts");
	const on = { inbox: vi.fn(), failure: vi.fn() };
	const made = createInboxHost(() => {});
	const stop = made.follow(on);
	stops.push(stop);
	return { host: made, on, stop };
};
// Every test stops following, so no page from an earlier test is left open.
const stops: (() => void)[] = [];
const versions = (fn: ReturnType<typeof vi.fn>) =>
	fn.mock.calls.map(([inbox]) => (inbox as Inbox).version);

beforeEach(() => {
	vi.resetModules();
	vi.useFakeTimers();
	vi.stubGlobal("EventSource", FakeSource);
	vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
});

afterEach(() => {
	for (const stop of stops.splice(0)) stop();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	FakeSource.all = [];
	hidden = false;
});

describe("the inbox host", () => {
	it("follows the daemon's stream, keeping only a newer inbox", async () => {
		const { host, on } = await following();
		expect(FakeSource.all.map((s) => s.url)).toEqual(["/api/inbox/events"]);
		latest()?.push("inbox", at(2));
		latest()?.push("inbox", at(1));
		latest()?.push("inbox", at(3));
		expect(versions(on.inbox)).toEqual([2, 3]);
		expect(host.last()?.version).toBe(3);
		latest()?.push("failure", "gh: not logged in");
		expect(on.failure).toHaveBeenCalledWith("gh: not logged in");
	});

	it("gives a write's answer to the followers, unless the stream sent a newer one", async () => {
		const { host, on } = await following();
		latest()?.push("inbox", at(5));
		api.snooze.mockResolvedValueOnce(at(6));
		await expect(
			host.snooze(pr, { kind: "activity" }),
		).resolves.toBeUndefined();
		expect(api.snooze).toHaveBeenCalledWith(pr.key, { kind: "activity" });
		latest()?.push("inbox", at(8));
		api.wake.mockResolvedValueOnce(at(7));
		await host.wake(pr);
		expect(api.wake).toHaveBeenCalledWith(pr.key);
		api.close.mockResolvedValueOnce(at(9));
		await host.close(pr);
		api.reopen.mockResolvedValueOnce(at(10));
		await host.reopen(pr);
		api.inbox.mockResolvedValueOnce(at(11));
		await host.refresh();
		expect(api.inbox).toHaveBeenCalledWith(true);
		expect(versions(on.inbox)).toEqual([5, 6, 8, 9, 10, 11]);
	});

	it("rejects a refused write with the daemon's message, giving nothing", async () => {
		const { host, on } = await following();
		api.snooze.mockRejectedValueOnce(new Error("not in the inbox"));
		await expect(host.snooze(pr, { kind: "activity" })).rejects.toThrow(
			"not in the inbox",
		);
		expect(on.inbox).not.toHaveBeenCalled();
	});

	it("lets the stream go while the page is hidden, and opens a new one when shown", async () => {
		const { on, stop } = await following();
		const first = latest();
		setHidden(true);
		expect(first?.readyState).toBe(FakeSource.CLOSED);
		setHidden(false);
		expect(FakeSource.all).toHaveLength(2);
		latest()?.push("inbox", at(1));
		expect(versions(on.inbox)).toEqual([1]);
		stop();
		expect(latest()?.readyState).toBe(FakeSource.CLOSED);
		setHidden(true);
		setHidden(false);
		expect(FakeSource.all).toHaveLength(2);
	});

	it("opens the stream again with backoff once the daemon closed it", async () => {
		await following();
		latest()?.fail(false);
		vi.advanceTimersByTime(60_000);
		expect(FakeSource.all).toHaveLength(1);
		latest()?.fail(true);
		vi.advanceTimersByTime(999);
		expect(FakeSource.all).toHaveLength(1);
		vi.advanceTimersByTime(1);
		expect(FakeSource.all).toHaveLength(2);
		latest()?.fail(true);
		vi.advanceTimersByTime(1999);
		expect(FakeSource.all).toHaveLength(2);
		vi.advanceTimersByTime(1);
		expect(FakeSource.all).toHaveLength(3);
	});

	describe("an approval", () => {
		const key = { owner: "acme", repo: "api", number: 1 };
		// The daemon's inbox at version v with the PR in "requested", the
		// viewer's mark in state.
		const withPr = (version: number, state: Reviewer["state"]): Inbox => ({
			...at(version),
			groups: [
				{
					id: "requested",
					name: "Review requested",
					prs: [
						{
							key,
							reviewers: [{ kind: "user", login: "rin", state }],
						} as InboxPR,
					],
				},
			],
		});
		const approval = async () => {
			const module = await import("./inbox.ts");
			const { host } = await following();
			return { approve: module.approve, approving: () => host.approving?.() };
		};

		it("stands until the daemon's inbox shows it", async () => {
			const { approve, approving } = await approval();
			latest()?.push("inbox", withPr(1, "requested"));
			const done = approve(key, Promise.resolve());
			flush();
			expect(approving()).toEqual([key]);
			await vi.advanceTimersByTimeAsync(10_000);
			latest()?.push("inbox", withPr(2, "requested"));
			await vi.advanceTimersByTimeAsync(0);
			flush();
			expect(approving()).toEqual([key]);
			latest()?.push("inbox", withPr(3, "approved"));
			await done;
			flush();
			expect(approving()).toEqual([]);
		});

		it("goes when the daemon refuses the review", async () => {
			const { approve, approving } = await approval();
			const done = approve(key, Promise.reject(new Error("refused")));
			flush();
			expect(approving()).toEqual([key]);
			await done;
			flush();
			expect(approving()).toEqual([]);
		});

		it("goes when the inbox never shows it", async () => {
			const { approve, approving } = await approval();
			latest()?.push("inbox", withPr(1, "requested"));
			const done = approve(key, Promise.resolve());
			await vi.advanceTimersByTimeAsync(59_000);
			flush();
			expect(approving()).toEqual([key]);
			await vi.advanceTimersByTimeAsync(1_000);
			await done;
			flush();
			expect(approving()).toEqual([]);
		});
	});
});
