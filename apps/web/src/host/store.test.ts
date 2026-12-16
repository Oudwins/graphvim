import type { Inbox, InboxPR, Snapshot } from "@graphvim/protocol";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { snapshot } from "../test/fixtures.ts";

// Each `GET …/doc`, answered by the test when it likes.
const requests: {
	resolve: (next: Snapshot) => void;
	reject: (err: Error) => void;
}[] = [];
vi.mock("../api/client.ts", () => ({
	doc: () =>
		new Promise<Snapshot>((resolve, reject) =>
			requests.push({ resolve, reject }),
		),
}));

const store = await import("./store.ts");

const key = snapshot.pr.key;
// The fixture's PR as the inbox lists it, titled title.
const row = (title: string): InboxPR => ({
	key,
	owner: "o",
	repo: "r",
	number: 7,
	title,
	url: snapshot.pr.url,
	baseRefName: "main",
	isDraft: false,
	additions: 1,
	deletions: 1,
	author: { login: "a" },
	reviewers: [],
	ci: "passed",
	merge: "ready",
	blocked: null,
	doc: "none",
	activity: null,
	updatedAt: "2026-12-03T12:00:00Z",
	new: false,
	group: "requested",
	snooze: null,
	woke: null,
	viewerCanClose: true,
	stack: null,
});
const inbox = (version: number, ...prs: InboxPR[]): Inbox => ({
	version,
	viewer: { login: "rin" },
	groups: [{ id: "requested", name: "Review requested", prs }],
	snoozed: [],
	fetchedAt: "2026-12-03T14:00:00Z",
	truncated: false,
	revalidating: false,
});
const listed = () =>
	store.inbox()?.groups.flatMap((g) => g.prs.map((p) => p.title)) ?? [];
// The fixture's document, with its PR's title and status changed.
const doc = (title: string, status?: Partial<Snapshot["pr"]["status"]>) => ({
	...snapshot,
	pr: { ...snapshot.pr, title, status: { ...snapshot.pr.status, ...status } },
});
const answer = async (next: Snapshot) => {
	requests.shift()?.resolve(next);
	await new Promise((resolve) => setTimeout(resolve));
};

afterEach(() => {
	store.clear();
	requests.length = 0;
});

describe("the store", () => {
	it("leaves a PR its page found closed out of the inbox at once", async () => {
		store.takeInbox(inbox(1, row("Open in the inbox")));
		expect(listed()).toEqual(["Open in the inbox"]);
		const told = vi.fn();
		store.onInbox(told);
		store.readDoc(key);
		await answer(doc("Closed on GitHub", { state: "CLOSED" }));
		expect(told).toHaveBeenCalled();
		expect(listed()).toEqual([]);
		// The daemon's next inbox, which no longer lists it, agrees.
		store.takeInbox(inbox(2));
		expect(listed()).toEqual([]);
	});

	it("shows what one view learns of a PR in the other", async () => {
		store.takeInbox(inbox(1, row("First")));
		store.readDoc(key);
		await answer(
			doc("Retitled", {
				reviewers: [{ kind: "user", login: "kai", state: "approved" }],
			}),
		);
		expect(listed()).toEqual(["Retitled"]);
		expect(store.inbox()?.groups[0]?.prs[0]?.reviewers).toEqual([
			{ kind: "user", login: "kai", state: "approved" },
		]);
		// The inbox's newer read goes to the page.
		store.takeInbox(inbox(2, row("From the inbox")));
		expect(store.doc(key)?.pr.title).toBe("From the inbox");
		expect(store.doc(key)?.pr.status.reviewers).toEqual([]);
		// Its diff stays the document's.
		expect(store.doc(key)?.hunks).toBe(store.doc(key)?.hunks);
	});

	it("tells a page that reads the PR when either view changes it", async () => {
		store.readDoc(key);
		await answer(doc("Kept"));
		const titles: string[] = [];
		const { createRoot, createEffect } = await import("solid-js");
		const stop = createRoot((dispose) => {
			createEffect(
				() => store.doc(key)?.pr.title,
				(title) => {
					if (title) titles.push(title);
				},
			);
			return dispose;
		});
		flush();
		store.takeInbox(inbox(1, row("From the inbox")));
		flush();
		expect(titles).toEqual(["Kept", "From the inbox"]);
		stop();
	});

	it("keeps a document read only if nothing came after the request for it", async () => {
		const first = store.readDoc(key);
		const second = store.readDoc(key);
		requests[1]?.resolve(doc("second"));
		await expect(second).resolves.toBe(true);
		requests[0]?.resolve(doc("first"));
		await expect(first).resolves.toBe(false);
		expect(store.doc(key)?.pr.title).toBe("second");
		const late = store.readDoc(key);
		store.applyDocEvent(key, { ...doc("event"), view: undefined } as never);
		requests[2]?.reject(new Error("too late to matter"));
		await expect(late).resolves.toBe(false);
		expect(store.doc(key)?.pr.title).toBe("event");
	});

	it("reads a document once for a page opened while the inbox warms it", async () => {
		const warm = store.ensureDoc(key, new AbortController().signal);
		const page = store.ensureDoc(key);
		expect(requests).toHaveLength(1);
		await answer(doc("Warmed"));
		await Promise.all([warm, page]);
		await store.ensureDoc(key);
		expect(requests).toHaveLength(0);
		expect(store.doc(key)?.pr.title).toBe("Warmed");
	});

	it("keeps the details of a PR a page holds, and of the newest others", async () => {
		const prs = Array.from({ length: 10 }, (_, i) => ({
			...key,
			number: i + 1,
		}));
		const release = store.hold(prs[0] as typeof key);
		for (const pr of prs) store.seedDoc(pr, doc(`#${pr.number}`));
		expect(store.doc(prs[0] as typeof key)?.pr.title).toBe("#1");
		expect(store.doc(prs[1] as typeof key)).toBeUndefined();
		expect(store.doc(prs[9] as typeof key)?.pr.title).toBe("#10");
		release();
		// Meta outlives the detail.
		expect(store.meta(prs[1] as typeof key)?.title).toBe("#2");
	});
});
