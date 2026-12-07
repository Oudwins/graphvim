import type { Activity, Person } from "@graphvim/protocol";
import { describe, expect, it } from "vitest";
import { pr, viewer } from "./test/fixtures.ts";
import {
	activityText,
	ago,
	fitReviewers,
	full,
	hiddenReviewersTip,
	MERGE,
	mergeTip,
	REVIEW,
	reviewerShort,
	reviewerTip,
	short,
	wakes,
	wokeSignTip,
	wokeTip,
	wokeWhy,
} from "./text.ts";

const kai: Person = { login: "kai", name: "Kai Lindqvist" };

describe("people", () => {
	it("show the login on a row, me for the viewer, the name with no login", () => {
		expect(short(kai, viewer)).toBe("kai");
		expect(short(viewer, viewer)).toBe("me");
		expect(short({ login: "", name: "Sam Ortiz" }, viewer)).toBe("Sam Ortiz");
		expect(short({ login: "" }, viewer)).toBe("someone");
	});

	it("read Name (login) in a tooltip, the login alone with no name", () => {
		expect(full(kai)).toBe("Kai Lindqvist (kai)");
		expect(full({ login: "noor" })).toBe("noor");
		expect(full({ login: "", name: "Sam Ortiz" })).toBe("Sam Ortiz");
		expect(full({ login: "" })).toBe("someone");
	});
});

describe("activity", () => {
	const by = (kind: Activity["kind"], who = kai) =>
		activityText({ kind, by: who, at: "2026-12-03T12:00:00Z" }, (p) =>
			short(p, viewer),
		);

	it("says what was done, for each kind", () => {
		expect(by("approved")).toBe("kai approved");
		expect(by("changes_requested")).toBe("kai requested changes");
		expect(by("commented")).toBe("kai commented");
		expect(by("reviewed")).toBe("kai reviewed");
		expect(by("committed")).toBe("kai pushed a commit");
		expect(by("committed", { login: "", name: "Sam Ortiz" })).toBe(
			"Sam Ortiz pushed a commit",
		);
		expect(by("commented", { login: "" })).toBe("someone commented");
	});

	it("says why a PR woke, short on the row and in full on hover", () => {
		const byActivity = {
			reason: "activity" as const,
			at: "2026-12-03T12:00:00Z",
			activity: {
				kind: "commented" as const,
				by: kai,
				at: "2026-12-03T12:00:00Z",
			},
		};
		expect(wokeWhy(byActivity, viewer)).toBe("kai commented");
		expect(wokeSignTip(byActivity)).toBe(
			"Back from snooze: Kai Lindqvist (kai) commented",
		);
		expect(wokeTip(byActivity, Date.now())).toBe(
			"Snoozed until new activity; Kai Lindqvist (kai) commented",
		);
		const byTime = {
			reason: "time" as const,
			at: new Date(2026, 11, 3, 9).toISOString(),
		};
		expect(wokeWhy(byTime, viewer)).toBe("snooze ended");
		expect(wokeSignTip(byTime)).toBe("Back from snooze: the time was up");
		expect(wokeTip(byTime, new Date(2026, 11, 3, 14).getTime())).toBe(
			"Snoozed until today 09:00; the time was up",
		);
	});
});

describe("merge", () => {
	it("has a distinct mark for every state", () => {
		const marks = Object.values(MERGE).map((m) => m.mark);
		expect(new Set(marks).size).toBe(marks.length);
	});

	it("names the base branch, and why a PR is blocked", () => {
		const tip = (rest: Parameters<typeof pr>[2]) =>
			mergeTip(pr("api", 1, rest));
		expect(tip({ merge: "ready" })).toBe("Ready to merge");
		expect(tip({ merge: "behind", baseRefName: "release/3.2" })).toBe(
			"Behind release/3.2: update the branch first",
		);
		expect(tip({ merge: "conflicts", baseRefName: "develop" })).toBe(
			"Merge conflicts with develop",
		);
		expect(tip({ merge: "draft" })).toBe("Draft: not ready for review");
		expect(tip({ merge: "unknown" })).toBe(
			"GitHub has not worked out yet whether this can be merged",
		);
		const blocked = (
			reason:
				| "changes_requested"
				| "checks_failing"
				| "approval_required"
				| "checks_running"
				| "other",
			by = [kai],
		) => tip({ merge: "blocked", blocked: { reason, by } });
		expect(blocked("changes_requested")).toBe(
			"Blocked: changes requested by Kai Lindqvist (kai)",
		);
		expect(blocked("changes_requested", [kai, { login: "noor" }])).toBe(
			"Blocked: changes requested by Kai Lindqvist (kai), noor",
		);
		expect(blocked("changes_requested", [])).toBe("Blocked: changes requested");
		expect(blocked("checks_failing")).toBe("Blocked: checks failing");
		expect(blocked("approval_required")).toBe(
			"Blocked: an approving review is required",
		);
		expect(blocked("checks_running")).toBe("Blocked: checks running");
		expect(blocked("other")).toBe(
			"Blocked: a rule on the base branch is not met yet",
		);
	});
});

describe("reviewers", () => {
	it("show their state's mark, a team by its slug and its name on hover", () => {
		const r = (state: keyof typeof REVIEW) => ({
			kind: "user" as const,
			...kai,
			state,
		});
		expect(reviewerTip(r("approved"))).toBe("Kai Lindqvist (kai) approved");
		expect(reviewerTip(r("changes_requested"))).toBe(
			"Kai Lindqvist (kai) requested changes",
		);
		expect(reviewerTip(r("commented"))).toBe("Kai Lindqvist (kai) commented");
		expect(reviewerTip(r("requested"))).toBe(
			"Kai Lindqvist (kai): review requested",
		);
		expect(Object.values(REVIEW).map((s) => s.mark)).toEqual([
			"+",
			"!",
			"~",
			"?",
		]);
		const team = {
			kind: "team" as const,
			login: "acme/frontend",
			name: "Frontend",
			state: "requested" as const,
		};
		expect(reviewerShort(team, viewer)).toBe("frontend");
		expect(reviewerTip(team)).toBe(
			"Frontend (acme/frontend): review requested",
		);
		expect(reviewerShort({ ...r("requested"), ...viewer }, viewer)).toBe("me");
	});

	it("show as many as fit whole, then +N for the rest, in the daemon's order", () => {
		const r = (login: string, state: keyof typeof REVIEW = "approved") => ({
			kind: "user" as const,
			login,
			name: login.toUpperCase(),
			state,
		});
		// "+kai ~mira" is 10 characters.
		const two = [r("kai"), r("mira", "commented")];
		const fit = (all: ReturnType<typeof r>[], width: number) => {
			const { shown, hidden } = fitReviewers(all, viewer, width);
			return [shown.map((x) => x.login), hidden.map((x) => x.login)];
		};
		expect(fit(two, 10)).toEqual([["kai", "mira"], []]);
		expect(fit(two, 9)).toEqual([["kai"], ["mira"]]);
		// "+kai +2" needs 7; with less, only "+3".
		const three = [...two, r("ola", "requested")];
		expect(fit(three, 7)).toEqual([["kai"], ["mira", "ola"]]);
		expect(fit(three, 6)).toEqual([[], ["kai", "mira", "ola"]]);
		// Ten or more hidden take a wider "+N": "+ab +10" needs 7.
		const many = ["ab", ...Array.from({ length: 10 }, (_, i) => `p${i}`)].map(
			(login) => r(login),
		);
		expect(fit(many, 6)).toEqual([[], many.map((x) => x.login)]);
		expect(fit(many, 7)).toEqual([["ab"], many.slice(1).map((x) => x.login)]);
		// The viewer counts as "me".
		expect(fit([r("rin"), r("kai")], 8)).toEqual([["rin", "kai"], []]);
		expect(fit([], 0)).toEqual([[], []]);
		expect(
			hiddenReviewersTip([r("mira", "commented"), r("ola", "requested")]),
		).toBe("MIRA (mira) commented\nOLA (ola): review requested");
	});
});

describe("time", () => {
	const now = Date.parse("2026-12-03T14:20:00Z");
	const at = (minutes: number) => new Date(now - minutes * 6e4).toISOString();

	it("says how long ago, short", () => {
		expect(ago(at(0), now)).toBe("now");
		expect(ago(at(0.5), now)).toBe("now");
		expect(ago(at(1), now)).toBe("1m");
		expect(ago(at(59), now)).toBe("59m");
		expect(ago(at(60), now)).toBe("1h");
		expect(ago(at(150), now)).toBe("3h");
		expect(ago(at(23 * 60), now)).toBe("23h");
		expect(ago(at(24 * 60), now)).toBe("1d");
		expect(ago(at(3 * 24 * 60 + 600), now)).toBe("3d");
	});

	it("says when a snoozed PR wakes", () => {
		const until = new Date(2026, 11, 4, 9).toISOString();
		expect(
			wakes(pr("api", 1, { snooze: { kind: "time", until, at: until } })),
		).toBe("Fri 09:00");
		expect(
			wakes(pr("api", 1, { snooze: { kind: "activity", at: until } })),
		).toBe("on act");
	});
});
