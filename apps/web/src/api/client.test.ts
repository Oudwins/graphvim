import type { ValidationError } from "@graphvim/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as api from "./client.ts";

const pr = { owner: "o", repo: "r", number: 7 };

const respond = (status: number, body: string, type = "text/plain") =>
	vi.fn((_url: string, _init?: RequestInit) =>
		Promise.resolve(
			new Response(status === 204 ? null : body, {
				status,
				headers: { "Content-Type": type },
			}),
		),
	);

const stub = (fn: ReturnType<typeof respond>) => {
	vi.stubGlobal("fetch", fn);
	return fn;
};

afterEach(() => vi.unstubAllGlobals());

describe("api reads", () => {
	it("returns the server's JSON as is", async () => {
		const inbox = { viewer: { login: "rin" }, groups: [], snoozed: [] };
		const fetch = stub(respond(200, JSON.stringify(inbox), "application/json"));
		expect(await api.inbox()).toEqual(inbox);
		expect(fetch.mock.calls[0]?.[0]).toBe("/api/inbox");
		await api.inbox(true);
		expect(fetch.mock.calls[1]?.[0]).toBe("/api/inbox?fresh=1");
	});

	it("rejects with the server's message and status", async () => {
		stub(respond(404, "unknown pull request\n"));
		const err = await api.doc(pr).catch((e) => e);
		expect(err).toBeInstanceOf(api.ApiError);
		expect(err.status).toBe(404);
		expect(err.message).toBe("unknown pull request");
	});

	it("falls back to the status text on an empty body", async () => {
		vi.stubGlobal("fetch", () =>
			Promise.resolve(
				new Response("", { status: 502, statusText: "Bad Gateway" }),
			),
		);
		await expect(api.health()).rejects.toThrow("Bad Gateway");
	});

	it("carries validation issues", async () => {
		const body: ValidationError = {
			issues: [{ path: "blocks[0]", message: "bad block", block: "b" }],
		};
		stub(respond(422, JSON.stringify(body), "application/json"));
		const err = await api.doc(pr).catch((e) => e);
		expect(err.validation).toEqual(body);
		expect(err.message).toBe("bad block");
	});
});

describe("api writes", () => {
	const sent = (fetch: ReturnType<typeof respond>) => {
		const [url, init] = fetch.mock.calls[0] ?? [];
		return {
			url,
			method: init?.method,
			type: new Headers(init?.headers).get("Content-Type"),
			body: init?.body,
		};
	};

	it("posts JSON to each route", async () => {
		const cases = [
			[
				() =>
					api.addThread(pr, {
						id: "w1",
						commitOid: "c",
						path: "a.ts",
						line: 2,
						side: "RIGHT",
						body: "b",
					}),
				"POST",
				"/api/pr/o/r/7/threads",
			],
			[
				() => api.addReply(pr, "T1", { id: "w1", commitOid: "c", body: "b" }),
				"POST",
				"/api/pr/o/r/7/threads/T1/replies",
			],
			[
				() => api.resolveThread(pr, "T1", { id: "w1", resolved: true }),
				"POST",
				"/api/pr/o/r/7/threads/T1/resolve",
			],
			[
				() => api.deleteComment(pr, "C1", { id: "w1" }),
				"DELETE",
				"/api/pr/o/r/7/comments/C1",
			],
			[
				() => api.addComment(pr, { id: "w1", body: "b" }),
				"POST",
				"/api/pr/o/r/7/comments",
			],
			[
				() =>
					api.submitReview(pr, {
						id: "w1",
						commitOid: "c",
						event: "APPROVE",
						body: "",
					}),
				"POST",
				"/api/pr/o/r/7/review",
			],
			[() => api.dismissWrite(pr, "w1"), "DELETE", "/api/pr/o/r/7/outbox/w1"],
			[() => api.retryWrite(pr, "w1"), "POST", "/api/pr/o/r/7/outbox/w1/retry"],
		] as const;
		const outbox = { seq: 3, entries: [] };
		for (const [call, method, url] of cases) {
			const fetch = stub(
				respond(202, JSON.stringify(outbox), "application/json"),
			);
			expect(await call()).toEqual(outbox);
			const req = sent(fetch);
			expect(req).toMatchObject({ url, method, type: "application/json" });
			expect(typeof req.body).toBe("string");
		}
	});

	it("snooze and wake answer with the daemon's inbox", async () => {
		const cases = [
			[
				() => api.snooze(pr, { kind: "time", until: "2026-12-04T09:00:00Z" }),
				"PUT",
			],
			[() => api.wake(pr), "DELETE"],
		] as const;
		for (const [call, method] of cases) {
			const fetch = stub(respond(200, '{"snoozed":[]}', "application/json"));
			expect(await call()).toEqual({ snoozed: [] });
			expect(sent(fetch)).toMatchObject({
				url: "/api/pr/o/r/7/snooze",
				method,
				type: "application/json",
			});
		}
	});

	it("close and reopen POST to their routes and answer with the inbox", async () => {
		for (const [call, url] of [
			[() => api.close(pr), "/api/pr/o/r/7/close"],
			[() => api.reopen(pr), "/api/pr/o/r/7/reopen"],
		] as const) {
			const fetch = stub(respond(200, '{"snoozed":[]}', "application/json"));
			expect(await call()).toEqual({ snoozed: [] });
			expect(sent(fetch)).toMatchObject({
				url,
				method: "POST",
				type: "application/json",
			});
		}
	});

	it("escapes every value it puts in a route", async () => {
		const odd = { owner: "o/x", repo: "r?y", number: "7#" };
		const cases = [
			[
				() =>
					api.addReply(odd, "T/1?a#b", { id: "w1", commitOid: "c", body: "b" }),
				"/api/pr/o%2Fx/r%3Fy/7%23/threads/T%2F1%3Fa%23b/replies",
			],
			[
				() => api.resolveThread(odd, "../T", { id: "w1", resolved: true }),
				"/api/pr/o%2Fx/r%3Fy/7%23/threads/..%2FT/resolve",
			],
			[
				() => api.deleteComment(odd, "C 1", { id: "w1" }),
				"/api/pr/o%2Fx/r%3Fy/7%23/comments/C%201",
			],
		] as const;
		for (const [call, url] of cases) {
			const fetch = stub(respond(202, "{}", "application/json"));
			await call();
			expect(sent(fetch).url).toBe(url);
		}
		expect(api.eventsUrl(odd)).toBe("/api/pr/o%2Fx/r%3Fy/7%23/events");
	});

	it("rejects a failed write with the server's message", async () => {
		stub(respond(502, "GraphQL: not allowed"));
		await expect(api.addComment(pr, { id: "w1", body: "b" })).rejects.toThrow(
			"GraphQL: not allowed",
		);
	});

	it("uploads an attachment raw and returns its URL", async () => {
		const fetch = stub(
			respond(
				200,
				JSON.stringify({ id: 1, url: "https://github.com/u/1.png" }),
				"application/json",
			),
		);
		const file = new File(["png"], "my shot.png", { type: "image/png" });
		expect(await api.attach(pr, file)).toBe("https://github.com/u/1.png");
		expect(sent(fetch)).toMatchObject({
			url: "/api/pr/o/r/7/attachments?name=my%20shot.png",
			method: "POST",
			type: "image/png",
			body: file,
		});
	});
});
