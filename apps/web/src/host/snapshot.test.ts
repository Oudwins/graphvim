import type { DocEvent } from "@graphvim/protocol";
import { describe, expect, it } from "vitest";
import { snapshot } from "../test/fixtures.ts";
import { applyDoc } from "./snapshot.ts";

describe("applyDoc", () => {
	it("replaces the PR, tabs, sources, issues and stale and keeps the rest", () => {
		const event: DocEvent = {
			pr: { ...snapshot.pr, headOid: "new-head" },
			tabs: [
				{
					id: "notes",
					title: "Notes",
					blocks: [{ id: "p", type: "prose", markdown: "hi" }],
				},
			],
			sources: { "head:a.ts:1": ["new"] },
			issues: [{ tab: "notes", block: "p", path: "", message: "m" }],
			stale: true,
		};
		const next = applyDoc(snapshot, event);
		expect(next.tabs).toBe(event.tabs);
		expect(next.sources).toBe(event.sources);
		expect(next.issues).toBe(event.issues);
		expect(next.stale).toBe(true);
		expect(next.pr).toBe(event.pr);
		expect(next.files).toBe(snapshot.files);
		expect(next.hunks).toBe(snapshot.hunks);
		expect(snapshot.tabs[0]?.id).toBe("review");
	});

	// The daemon sends the whole document again when only the PR changed (a
	// description's signed image URLs change at every poll): the tabs are
	// not built again.
	it("keeps the current tabs, sources and issues when the event's are equal", () => {
		const event: DocEvent = structuredClone({
			pr: { ...snapshot.pr, bodyHTML: "<img src=signed-2>" },
			tabs: snapshot.tabs,
			sources: snapshot.sources,
			issues: snapshot.issues,
			stale: snapshot.stale,
		});
		const next = applyDoc(snapshot, event);
		expect(next.pr).toBe(event.pr);
		expect(next.tabs).toBe(snapshot.tabs);
		expect(next.sources).toBe(snapshot.sources);
		expect(next.issues).toBe(snapshot.issues);
	});
});
