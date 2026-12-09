import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectEvents } from "./events.ts";

// An EventSource the test opens, fails and closes by hand.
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
	open() {
		this.readyState = FakeSource.OPEN;
		this.dispatchEvent(new Event("open"));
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

let hidden = false;
const latest = () => FakeSource.all.at(-1);
const setHidden = (value: boolean) => {
	hidden = value;
	document.dispatchEvent(new Event("visibilitychange"));
};

const handlers = () => ({
	snapshot: vi.fn(),
	doc: vi.fn(),
	base: vi.fn(),
	view: vi.fn(),
	failure: vi.fn(),
	checkout: vi.fn(),
	outbox: vi.fn(),
	connection: vi.fn(),
	opened: vi.fn(),
	closed: vi.fn(),
});

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("EventSource", FakeSource);
	vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	FakeSource.all = [];
	hidden = false;
});

describe("connectEvents", () => {
	it("calls opened once for the first open", () => {
		const on = handlers();
		const stop = connectEvents("/events", on);
		expect(on.opened).not.toHaveBeenCalled();
		latest()?.open();
		expect(on.opened).toHaveBeenCalledTimes(1);
		stop();
	});

	it("opens nothing while hidden and calls opened when shown and open", () => {
		hidden = true;
		const on = handlers();
		const stop = connectEvents("/events", on);
		expect(FakeSource.all).toHaveLength(0);
		expect(on.connection).toHaveBeenLastCalledWith("offline");
		setHidden(false);
		expect(on.opened).not.toHaveBeenCalled();
		latest()?.open();
		expect(on.opened).toHaveBeenCalledTimes(1);
		stop();
	});

	it("calls opened when a retry succeeds after the first attempt failed", () => {
		const on = handlers();
		const stop = connectEvents("/events", on);
		latest()?.fail(true);
		expect(on.connection).toHaveBeenLastCalledWith("offline");
		vi.advanceTimersByTime(1000);
		expect(FakeSource.all).toHaveLength(2);
		latest()?.open();
		expect(on.opened).toHaveBeenCalledTimes(1);
		stop();
	});

	it("calls closed when the daemon answers with an error, not on a drop the browser retries", () => {
		const on = handlers();
		const stop = connectEvents("/events", on);
		latest()?.open();
		latest()?.fail(false);
		expect(on.closed).not.toHaveBeenCalled();
		latest()?.fail(true);
		expect(on.closed).toHaveBeenCalledTimes(1);
		stop();
	});

	it("calls opened again for each later open: after a drop and after a hidden period", () => {
		const on = handlers();
		const stop = connectEvents("/events", on);
		latest()?.open();
		latest()?.fail(false);
		latest()?.open();
		expect(on.opened).toHaveBeenCalledTimes(2);
		setHidden(true);
		expect(latest()?.readyState).toBe(FakeSource.CLOSED);
		setHidden(false);
		latest()?.open();
		expect(on.opened).toHaveBeenCalledTimes(3);
		stop();
	});

	it("hands each view event's data to view", () => {
		const on = handlers();
		const stop = connectEvents("/events", on);
		const view = { generation: "g1", rev: 2, reviewed: { h1: true } };
		latest()?.dispatchEvent(
			new MessageEvent("view", { data: JSON.stringify(view) }),
		);
		expect(on.view).toHaveBeenCalledWith(view);
		stop();
	});
});
