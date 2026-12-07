import { describe, expect, it } from "vitest";
import { matches } from "./filter.ts";
import { sections } from "./host.ts";
import { inbox, pr, viewer } from "./test/fixtures.ts";

const prs = [
	pr("api", 412, { title: "Add retry budget", author: viewer, ci: "failed" }),
	pr("web", 1185, {
		title: "Fix focus ring",
		author: { login: "ola" },
		doc: "stale",
		merge: "conflicts",
		new: true,
	}),
	pr("mobile", 240, {
		title: "Offline queue",
		isDraft: true,
		merge: "draft",
		woke: { reason: "time", at: "2026-12-03T09:00:00Z" },
	}),
	pr("docs", 58, { title: "Rate limits", ci: "none", merge: "behind" }),
];
const found = (filter: string) =>
	prs
		.filter((p) => matches(p, filter, viewer))
		.map((p) => `${p.repo}#${p.number}`);

describe("the filter", () => {
	it("matches any word in the repository, number, title or author", () => {
		expect(found("retry")).toEqual(["api#412"]);
		expect(found("1185")).toEqual(["web#1185"]);
		expect(found("acme/mobile")).toEqual(["mobile#240"]);
		expect(found("OLA")).toEqual(["web#1185"]);
		expect(found("")).toHaveLength(4);
	});

	it("needs every word to match", () => {
		expect(found("fix ring")).toEqual(["web#1185"]);
		expect(found("fix queue")).toEqual([]);
	});

	it("reads repo:, @ and author: (me for the viewer)", () => {
		expect(found("repo:web")).toEqual(["web#1185"]);
		expect(found("repo:acme/do")).toEqual(["docs#58"]);
		expect(found("@ola")).toEqual(["web#1185"]);
		expect(found("author:ol")).toEqual(["web#1185"]);
		expect(found("by:ola")).toEqual(["web#1185"]);
		expect(found("@me")).toEqual(["api#412"]);
	});

	it("reads is:draft, is:new and is:woke", () => {
		expect(found("is:draft")).toEqual(["mobile#240"]);
		expect(found("is:new")).toEqual(["web#1185"]);
		expect(found("is:woke")).toEqual(["mobile#240"]);
		expect(found("is:other")).toEqual([]);
	});

	it("reads ci:, doc: and merge: by any prefix of the state", () => {
		expect(found("ci:failed")).toEqual(["api#412"]);
		expect(found("ci:fail")).toEqual(["api#412"]);
		expect(found("ci:failing")).toEqual(["api#412"]);
		expect(found("ci:none")).toEqual(["docs#58"]);
		expect(found("doc:stale")).toEqual(["web#1185"]);
		expect(found("doc:none")).toEqual(["api#412", "mobile#240", "docs#58"]);
		expect(found("merge:conflicts")).toEqual(["web#1185"]);
		expect(found("merge:behind")).toEqual(["docs#58"]);
		expect(found("merge:draft repo:mobile")).toEqual(["mobile#240"]);
	});
});

describe("the sections", () => {
	it("are the four groups then Snoozed, filtered, in the daemon's order", () => {
		const data = inbox(
			{ attention: [prs[0], prs[1]].flatMap((p) => (p ? [p] : [])) },
			{ snoozed: [pr("docs", 61), pr("infra", 74)] },
		);
		const all = sections(data, "", viewer);
		expect(all.map((s) => s.id)).toEqual([
			"attention",
			"requested",
			"author",
			"approved",
			"snoozed",
		]);
		expect(all[0]?.prs.map((p) => p.number)).toEqual([412, 1185]);
		expect(all[4]?.prs.map((p) => p.number)).toEqual([61, 74]);
		const some = sections(data, "infra", viewer);
		expect(some.map((s) => s.prs.length)).toEqual([0, 0, 0, 0, 1]);
	});
});
