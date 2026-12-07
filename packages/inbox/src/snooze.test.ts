import { describe, expect, it } from "vitest";
import {
	describe as describeChoice,
	OPTIONS,
	parseDuration,
	parseWhen,
	pick,
	rejection,
	snoozeInput,
} from "./snooze.ts";

// Thursday 3 December 2026, 14:20, local time.
const now = new Date(2026, 11, 3, 14, 20);
const local = (day: number, hours: number, minutes = 0) =>
	new Date(2026, 11, day, hours, minutes);
const until = (text: string) => {
	const choice = parseWhen(text, now);
	return choice && "until" in choice ? choice.until : choice;
};

describe("parseWhen", () => {
	it("reads the named choices", () => {
		expect(until("today")).toEqual(local(3, 17));
		expect(until("later")).toEqual(local(3, 17));
		expect(until("tomorrow")).toEqual(local(4, 9));
		expect(until("tom")).toEqual(local(4, 9));
		// Next Monday, 09:00.
		expect(until("week")).toEqual(local(7, 9));
		expect(until("next week")).toEqual(local(7, 9));
	});

	it("takes later today as three hours from now once it is 16:00", () => {
		const late = new Date(2026, 11, 3, 16, 5);
		const choice = parseWhen("today", late);
		expect(choice).toEqual({ until: new Date(2026, 11, 3, 19, 5) });
	});

	it("reads until new activity in several words", () => {
		for (const text of [
			"a",
			"act",
			"activity",
			"new activity",
			"until activity",
			" Activity ",
		])
			expect(parseWhen(text, now)).toEqual({ activity: true });
	});

	it("reads amounts of time", () => {
		expect(until("45m")).toEqual(local(3, 15, 5));
		expect(until("10 min")).toEqual(local(3, 14, 30));
		expect(until("2h")).toEqual(local(3, 16, 20));
		expect(until("3d")).toEqual(local(6, 14, 20));
		expect(until("1w")).toEqual(local(10, 14, 20));
		expect(parseWhen("0d", now)).toBeNull();
	});

	it("takes every duration as exactly that long from now, as ms does", () => {
		expect(until("2 days")).toEqual(new Date(+now + 2 * 864e5));
		expect(until("1 week")).toEqual(new Date(+now + 7 * 864e5));
		expect(until("2.5h")).toEqual(local(3, 16, 50));
		expect(until("90m")).toEqual(local(3, 15, 50));
		expect(until("2 hours")).toEqual(local(3, 16, 20));
		expect(until("1.5 days")).toEqual(local(5, 2, 20));
		expect(until("0.5w")).toEqual(new Date(+now + 3.5 * 864e5));
		expect(until("3600s")).toEqual(local(3, 15, 20));
		expect(until("1y")).toEqual(new Date(+now + 365.25 * 864e5));
		expect(until("2.5H")).toEqual(local(3, 16, 50));
	});

	it("refuses zero, negative and sub-minute durations", () => {
		for (const text of ["0m", "-2h", "-1d", "30s", "59 secs", "100", "0.5m"])
			expect(parseWhen(text, now)).toBeNull();
	});

	it("reads days of the week, with a time or at 09:00, never today", () => {
		expect(until("fri")).toEqual(local(4, 9));
		expect(until("friday")).toEqual(local(4, 9));
		expect(until("fri 14:00")).toEqual(local(4, 14));
		expect(until("mon 8")).toEqual(local(7, 8));
		expect(until("thu")).toEqual(local(10, 9));
		expect(parseWhen("fri 25:00", now)).toBeNull();
	});

	it("reads a time of day as today, or tomorrow once it has passed", () => {
		expect(until("16:30")).toEqual(local(3, 16, 30));
		expect(until("09:15")).toEqual(local(4, 9, 15));
		expect(parseWhen("24:00", now)).toBeNull();
		expect(parseWhen("12:60", now)).toBeNull();
	});

	it("refuses anything else", () => {
		for (const text of ["", "  ", "soon", "3x", "fri at 2", "tomorrow 9"])
			expect(parseWhen(text, now)).toBeNull();
	});

	it("parses every option", () => {
		for (const word of OPTIONS) expect(parseWhen(word, now)).not.toBeNull();
	});
});

// The examples in vercel/ms's README and tests.
describe("parseDuration", () => {
	const ms = parseDuration;

	it("reads ms's examples", () => {
		expect(ms("2 days")).toBe(172800000);
		expect(ms("1d")).toBe(86400000);
		expect(ms("10h")).toBe(36000000);
		expect(ms("2.5 hrs")).toBe(9000000);
		expect(ms("2h")).toBe(7200000);
		expect(ms("1m")).toBe(60000);
		expect(ms("5s")).toBe(5000);
		expect(ms("1y")).toBe(31557600000);
		expect(ms("100")).toBe(100);
		expect(ms("-3 days")).toBe(-259200000);
		expect(ms("-1h")).toBe(-3600000);
		expect(ms("-200")).toBe(-200);
	});

	it("reads every unit's spellings, in any case", () => {
		const cases: [string, number][] = [
			["53 milliseconds", 53],
			["1 millisecond", 1],
			["17 msecs", 17],
			["1 msec", 1],
			["100ms", 100],
			["1 sec", 1000],
			["2 secs", 2000],
			["1 second", 1000],
			["1 min", 60000],
			["2 mins", 120000],
			["1 minute", 60000],
			["1 hr", 3600000],
			["2 hrs", 7200000],
			["1 hour", 3600000],
			["1 day", 86400000],
			["1w", 604800000],
			["1 week", 604800000],
			["2 weeks", 1209600000],
			["1 yr", 31557600000],
			["2 yrs", 63115200000],
			["1 year", 31557600000],
			["1.5h", 5400000],
			[".5ms", 0.5],
			["1   s", 1000],
			["1.5H", 5400000],
			["1 HOURS", 3600000],
			["1.5 Days", 129600000],
		];
		for (const [text, value] of cases)
			expect([text, ms(text)]).toEqual([text, value]);
	});

	it("refuses what ms refuses", () => {
		for (const text of [
			"",
			"☃",
			"10-.5",
			"ms",
			"1.",
			"2 fortnights",
			"1hh",
			"h1",
			"1 d ays",
			"1".repeat(101),
		])
			expect([text, parseDuration(text)]).toEqual([text, undefined]);
	});
});

describe("rejection", () => {
	it("says why zero, negative and sub-minute durations are refused", () => {
		expect(rejection("0m")).toBe("0m is no time; snooze for 1m or more");
		expect(rejection("-2h")).toBe("-2h is in the past; snooze for 1m or more");
		expect(rejection("30s")).toBe(
			"30s is under a minute; snooze for 1m or more",
		);
		expect(rejection("5")).toBe(
			"5 is 5 milliseconds; add a unit, as in 5h or 5d",
		);
	});

	it("has nothing to say of a good duration or of what is not one", () => {
		for (const text of ["1m", "2.5h", "3d", "tomorrow", "soon"])
			expect(rejection(text)).toBeUndefined();
	});
});

describe("the snooze picker", () => {
	const lines = (arg: string) => pick(arg, now).map((option) => option.line);

	it("lists every option on an empty line, tomorrow first", () => {
		expect(lines("")).toEqual(OPTIONS);
		expect(lines("")[0]).toBe("tomorrow");
	});

	it("narrows the options with the palette's matcher as you type", () => {
		expect(lines("next")).toEqual(["next week"]);
		expect(lines("later")).toEqual(["later"]);
		expect(lines("lat tod")).toEqual(["later today"]);
		expect(lines("day")).toEqual([
			"later today",
			"monday",
			"tuesday",
			"wednesday",
			"thursday",
			"friday",
			"saturday",
			"sunday",
		]);
		expect(lines("new act")).toEqual(["until new activity"]);
		expect(lines("xyz")).toEqual([]);
	});

	it("puts a typed time first, less the options that mean the same", () => {
		expect(lines("2.5h")).toEqual(["2.5h"]);
		expect(pick("2.5h", now)[0]?.choice).toEqual({ until: local(3, 16, 50) });
		expect(lines("tom")).toEqual(["tom"]);
		expect(lines("fri")).toEqual(["fri", "fri 14:00"]);
		expect(lines("2h")).toEqual(["2h"]);
		expect(lines("2 hours")).toEqual(["2 hours"]);
	});

	it("lists nothing for a refused duration", () => {
		expect(lines("30s")).toEqual([]);
		expect(lines("-1h")).toEqual([]);
	});
});

describe("what a choice means", () => {
	it("says the exact time, relative to today", () => {
		const say = (text: string) => {
			const choice = parseWhen(text, now);
			return choice && describeChoice(choice, now);
		};
		expect(say("today")).toBe("until today 17:00");
		expect(say("tomorrow")).toBe("until tomorrow 09:00");
		expect(say("mon")).toBe("until Mon 09:00");
		expect(say("1w")).toBe("until Thu 10 Dec 14:20");
		expect(say("activity")).toBe("until new activity");
	});

	it("goes out as UTC, or as until activity with no time", () => {
		expect(snoozeInput({ until: local(4, 9) })).toEqual({
			kind: "time",
			until: local(4, 9).toISOString(),
		});
		expect(snoozeInput({ until: local(4, 9) }).until).toMatch(/Z$/);
		expect(snoozeInput({ activity: true })).toEqual({ kind: "activity" });
	});
});
