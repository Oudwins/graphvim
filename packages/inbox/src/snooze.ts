import type { SnoozeInput } from "@graphvim/protocol";
import { matchesQuery } from "@graphvim/ui";
import { DAYS, when } from "./text.ts";

// What `:snooze <when>` asks for: a moment in local time, or until there is
// new activity.
export type Choice = { until: Date } | { activity: true };

// The snooze picker's options, in its order: the first is what Enter picks
// on an empty line.
export const OPTIONS = [
	"tomorrow",
	"later today",
	"2h",
	"3d",
	"next week",
	"1w",
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday",
	"sunday",
	"fri 14:00",
	"until new activity",
];

const at = (now: Date, days: number, hours: number, minutes = 0) => {
	const d = new Date(now);
	d.setDate(d.getDate() + days);
	d.setHours(hours, minutes, 0, 0);
	return d;
};

// Later today: 17:00, or three hours from now once it is 16:00.
const laterToday = (now: Date) =>
	now.getHours() < 16 ? at(now, 0, 17) : new Date(+now + 3 * 36e5);
const nextMonday = (now: Date) => at(now, (8 - now.getDay()) % 7 || 7, 9);

// vercel/ms's format: a number (a decimal, or negative, too), spaces, and a
// unit in any case; no unit is milliseconds.
const DURATION =
	/^(-?(?:\d+)?\.?\d+) *(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)?$/i;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const UNITS = {
	ms: 1,
	s: SECOND,
	m: MINUTE,
	h: HOUR,
	d: DAY,
	w: 7 * DAY,
	y: 365.25 * DAY,
};

// A duration's milliseconds, as vercel/ms reads it; undefined for anything
// else.
export function parseDuration(text: string) {
	if (text.length > 100) return undefined;
	const m = DURATION.exec(text.trim());
	if (!m) return undefined;
	const word = (m[2] ?? "ms").toLowerCase();
	const unit =
		word.startsWith("ms") || word.startsWith("mil")
			? "ms"
			: ((["s", "m", "h", "d", "w", "y"] as const).find((u) =>
					word.startsWith(u),
				) ?? "ms");
	return Number(m[1]) * UNITS[unit];
}

// Why a duration is no snooze (zero, negative, under a minute), or
// undefined when it is one or the text is not a duration.
export function rejection(text: string) {
	const t = text.trim();
	const ms = parseDuration(t);
	if (ms === undefined || ms >= MINUTE) return undefined;
	if (ms === 0) return `${t} is no time; snooze for 1m or more`;
	if (ms < 0) return `${t} is in the past; snooze for 1m or more`;
	if (!/[a-z]/i.test(t))
		return `${t} is ${t} milliseconds; add a unit, as in ${t}h or ${t}d`;
	return `${t} is under a minute; snooze for 1m or more`;
}

// Reads "today", "later today", "tomorrow", "next week", a duration in
// vercel/ms's format ("2.5h", "90m", "2 days", "1w"), "fri", "fri 14:00",
// "16:30" and "activity" (also "a", "act", "new activity", "until
// activity", "until new activity"); null for anything else. A duration is
// exactly that long from now, as ms counts it (3d is 72 hours), and one
// under a minute is refused (see rejection). Tomorrow, next week and days of
// the week start at 09:00; a time of day already past today means tomorrow.
export function parseWhen(text: string, now: Date): Choice | null {
	const t = text.trim().toLowerCase();
	if (!t) return null;
	if (/^(a|act|activity|new activity|until (new )?activity)$/.test(t))
		return { activity: true };
	if (t === "today" || t === "later" || t === "later today")
		return { until: laterToday(now) };
	if (t === "tomorrow" || t === "tom") return { until: at(now, 1, 9) };
	if (t === "week" || t === "next week") return { until: nextMonday(now) };
	const d = parseDuration(t);
	if (d !== undefined) return d < MINUTE ? null : { until: new Date(+now + d) };
	let m = t.match(
		/^(sun|mon|tue|wed|thu|fri|sat)[a-z]*(?:\s+(\d{1,2})(?::(\d{2}))?)?$/,
	);
	if (m) {
		const day = DAYS.findIndex((d) => d.toLowerCase() === m?.[1]);
		const hours = m[2] ? Number(m[2]) : 9;
		const minutes = m[3] ? Number(m[3]) : 0;
		if (hours > 23 || minutes > 59) return null;
		return {
			until: at(now, (day - now.getDay() + 7) % 7 || 7, hours, minutes),
		};
	}
	m = t.match(/^(\d{1,2}):(\d{2})$/);
	if (m && Number(m[1]) < 24 && Number(m[2]) < 60) {
		const today = at(now, 0, Number(m[1]), Number(m[2]));
		return {
			until: today > now ? today : at(now, 1, Number(m[1]), Number(m[2])),
		};
	}
	return null;
}

export const describe = (choice: Choice, now: Date) =>
	"activity" in choice
		? "until new activity"
		: `until ${when(choice.until, now)}`;

// The request for a choice; the moment goes out in UTC.
export const snoozeInput = (choice: Choice): SnoozeInput =>
	"activity" in choice
		? { kind: "activity" }
		: { kind: "time", until: choice.until.toISOString() };

const same = (a: Choice, b: Choice) =>
	"until" in a ? "until" in b && +a.until === +b.until : "activity" in b;

// What the snooze picker lists for the text typed after `:snooze`: the
// text itself first when it reads as a time, then the options the palette's
// matcher finds in it, less those that mean the same as the text.
export function pick(arg: string, now: Date) {
	const typed = arg.trim();
	const own = parseWhen(typed, now);
	const listed = OPTIONS.flatMap((line) => {
		const choice = parseWhen(line, now);
		return choice && matchesQuery(typed, line) ? [{ line, choice }] : [];
	});
	if (!own) return listed;
	return [
		{ line: typed, choice: own },
		...listed.filter((option) => !same(option.choice, own)),
	];
}
