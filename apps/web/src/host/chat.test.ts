import type { ChatEvent } from "@graphvim/protocol";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: unknown[][] = [];
vi.mock("../api/client.ts", () => ({
	agents: async () => ({ harnesses: ["claude", "codex", "cursor"] }),
	chatEventsUrl: () => "/chat/events",
	sendTurn: async (...args: unknown[]) => void calls.push(["send", ...args]),
	warmChat: async (...args: unknown[]) => void calls.push(["warm", ...args]),
	unqueueTurn: async (...args: unknown[]) =>
		void calls.push(["unqueue", ...args]),
	sendTurnNow: async (...args: unknown[]) => void calls.push(["now", ...args]),
	interrupt: async (...args: unknown[]) =>
		void calls.push(["interrupt", ...args]),
	setAgent: async (...args: unknown[]) => void calls.push(["agent", ...args]),
	pin: async (...args: unknown[]) => void calls.push(["tab", ...args]),
}));
const { createLiveChatHost } = await import("./chat.ts");

class FakeSource extends EventTarget {
	static all: FakeSource[] = [];
	closed = false;
	constructor(readonly url: string) {
		super();
		FakeSource.all.push(this);
	}
	send(event: ChatEvent) {
		this.dispatchEvent(
			new MessageEvent("chat", { data: JSON.stringify(event) }),
		);
	}
	close() {
		this.closed = true;
	}
}

beforeEach(() => vi.stubGlobal("EventSource", FakeSource));
afterEach(() => {
	vi.unstubAllGlobals();
	FakeSource.all = [];
	calls.length = 0;
});

const pr = { owner: "acme", repo: "api", number: 128 };

describe("createLiveChatHost", () => {
	it("folds the stream's events, once each, and sends to the daemon", async () => {
		const { host, connect } = createLiveChatHost(pr);
		const close = connect();
		const source = FakeSource.all[0];
		expect(source?.url).toBe("/chat/events");
		source?.dispatchEvent(new Event("open"));
		flush();
		expect(host.connection()).toBe("live");
		const started: ChatEvent = {
			seq: 1,
			at: "2026-12-07T10:00:00Z",
			type: "turn.started",
			turn: "t1",
			text: "does send() retry?",
		};
		source?.send(started);
		// A reconnect sends an event again from its Last-Event-ID.
		source?.send(started);
		flush();
		expect(host.view().turns.map((t) => t.text)).toEqual([
			"does send() retry?",
		]);
		await Promise.resolve();
		flush();
		expect(host.harnesses()).toEqual(["claude", "codex", "cursor"]);

		await host.send({
			id: "t2",
			text: "and on 429?",
			context: { tab: "review" },
		});
		await host.unqueue("t2");
		await host.sendNow("t3");
		await host.setAgent("codex", "");
		await host.setAgent("codex", "astra", "high");
		await host.interrupt();
		await host.warm();
		await host.pin({ id: "chat-t1", title: "Retry", blocks: [] });
		expect(calls).toEqual([
			[
				"send",
				pr,
				{ id: "t2", text: "and on 429?", context: { tab: "review" } },
			],
			["unqueue", pr, "t2"],
			["now", pr, "t3"],
			["agent", pr, { harness: "codex", model: "" }],
			["agent", pr, { harness: "codex", model: "astra", reasoning: "high" }],
			["interrupt", pr],
			["warm", pr],
			["tab", pr, "chat-t1", { title: "Retry", blocks: [] }],
		]);
		source?.dispatchEvent(new Event("error"));
		flush();
		expect(host.connection()).toBe("offline");
		close();
		expect(source?.closed).toBe(true);
	});
});
