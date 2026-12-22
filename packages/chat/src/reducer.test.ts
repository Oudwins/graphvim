import type { ChatEvent } from "@graphvim/protocol";
import { describe, expect, it } from "vitest";
import { busy, emptyChat, newest, reduce } from "./reducer.ts";

let seq = 0;
const ev = (e: Omit<ChatEvent, "seq" | "at">): ChatEvent => ({
	seq: ++seq,
	at: "2026-12-07T10:00:00Z",
	...e,
});
const fold = (events: ChatEvent[]) => events.reduce(reduce, emptyChat);

describe("reduce", () => {
	it("folds a turn: message, streamed text, a tool, its end", () => {
		const events = [
			ev({
				type: "chat.updated",
				chat: { harness: "claude", status: "running" },
			}),
			ev({
				type: "turn.started",
				turn: "t1",
				text: "does send() retry?",
				context: { tab: "review" },
			}),
			ev({ type: "item.started", turn: "t1", item: { id: "a", kind: "text" } }),
			ev({ type: "item.delta", turn: "t1", itemId: "a", text: "It re" }),
			ev({ type: "item.delta", turn: "t1", itemId: "a", text: "tries." }),
			ev({
				type: "item.started",
				turn: "t1",
				item: {
					id: "c1",
					kind: "tool",
					title: "Read retry.go",
					status: "in_progress",
				},
			}),
		];
		const mid = fold(events);
		const turn = mid.turns[0];
		expect(turn?.status).toBe("running");
		expect(turn?.items.map((i) => [i.id, i.text ?? i.title])).toEqual([
			["a", "It retries."],
			["c1", "Read retry.go"],
		]);
		expect([...(turn?.streaming ?? [])]).toEqual(["a"]);
		expect(busy(mid)).toBe(true);

		const done = [
			ev({
				type: "item.completed",
				turn: "t1",
				item: {
					id: "c1",
					kind: "tool",
					title: "Read retry.go",
					status: "completed",
				},
			}),
			ev({
				type: "item.completed",
				turn: "t1",
				item: { id: "a", kind: "text", text: "It retries." },
			}),
			ev({ type: "turn.ended", turn: "t1", status: "completed" }),
		].reduce(reduce, mid);
		expect(done.turns[0]?.status).toBe("completed");
		expect(done.turns[0]?.items[1]?.status).toBe("completed");
		expect(done.turns[0]?.streaming.size).toBe(0);
		expect(busy(done)).toBe(false);
		expect(done.chat.harness).toBe("claude");
	});

	it("times work from the first activity and skips canceled queued turns", () => {
		const view = fold([
			ev({ type: "turn.started", turn: "t1", text: "review" }),
			ev({ type: "turn.queued", turn: "t2", text: "queued" }),
			{
				...ev({
					type: "item.started",
					turn: "t1",
					item: { id: "a", kind: "tool" },
				}),
				at: "2026-12-07T10:00:24Z",
			},
			{
				...ev({ type: "turn.ended", turn: "t2", status: "interrupted" }),
				at: "2026-12-07T10:01:00Z",
			},
			{ ...ev({ type: "turn.ended", turn: "t1" }), at: "2026-12-07T10:01:24Z" },
		]);
		expect(view.turns[0].duration).toBe(60);
		expect(view.turns[1].duration).toBeUndefined();
	});

	it("keeps queued turns last, whichever of them runs first", () => {
		const queued = fold([
			ev({ type: "turn.started", turn: "t1", text: "one" }),
			ev({ type: "turn.queued", turn: "t2", text: "two" }),
			ev({ type: "turn.queued", turn: "t3", text: "three" }),
		]);
		const statuses = (view: typeof queued) =>
			view.turns.map((turn) => `${turn.id} ${turn.status}`);
		expect(statuses(queued)).toEqual(["t1 waiting", "t2 queued", "t3 queued"]);
		expect(queued.turns[1]?.sent).toBe(Date.parse("2026-12-07T10:00:00Z"));

		const now = [
			ev({ type: "turn.ended", turn: "t1", status: "interrupted" }),
			ev({ type: "turn.started", turn: "t3", text: "three" }),
		].reduce(reduce, queued);
		expect(statuses(now)).toEqual([
			"t1 interrupted",
			"t3 waiting",
			"t2 queued",
		]);

		const removed = [
			ev({ type: "turn.removed", turn: "t2" }),
			ev({ type: "turn.ended", turn: "t3", status: "completed" }),
		].reduce(reduce, now);
		expect(removed.turns[2]?.status).toBe("removed");
		expect(busy(removed)).toBe(false);
	});

	it("ignores an event it has folded already", () => {
		const start = ev({ type: "turn.started", turn: "t1", text: "hi" });
		const once = fold([start]);
		expect(reduce(once, start)).toBe(once);
	});

	it("shows a completed item with no start, as a replay sends it", () => {
		const view = fold([
			ev({ type: "turn.started", turn: "t1", text: "hi" }),
			ev({
				type: "item.completed",
				turn: "t1",
				item: { id: "a", kind: "text", text: "Hello." },
			}),
			ev({
				type: "turn.ended",
				turn: "t1",
				status: "failed",
				error: "the agent exited",
			}),
		]);
		expect(view.turns[0]?.items[0]?.text).toBe("Hello.");
		expect(view.turns[0]?.error).toBe("the agent exited");
	});

	it("finds the newest answer's citations and blocks", () => {
		const view = fold([
			ev({ type: "turn.started", turn: "t1", text: "one" }),
			ev({
				type: "item.completed",
				turn: "t1",
				item: {
					id: "c",
					kind: "cite",
					refs: [{ path: "a.go", side: "RIGHT", lines: [3, 3] }],
				},
			}),
			ev({ type: "turn.ended", turn: "t1", status: "completed" }),
			ev({ type: "turn.started", turn: "t2", text: "two" }),
		]);
		expect(newest(view)?.cites).toEqual([
			{ path: "a.go", side: "RIGHT", lines: [3, 3] },
		]);
		expect(newest(view)?.turn.id).toBe("t1");
	});
});
