import type {
	Activity,
	Blocked,
	InboxGroup,
	InboxPR,
	Person,
	Reviewer,
	Woke,
} from "@graphvim/protocol";

// Every word the inbox shows about a state, and the mark it shows for it:
// one table per column, read by the rows, their tooltips, the legend and the
// key list alike, so a state looks and reads the same everywhere.

export type SectionId = InboxGroup["id"] | "snoozed";

export const SECTION_IDS: readonly SectionId[] = [
	"attention",
	"requested",
	"author",
	"approved",
	"snoozed",
];

export const SECTIONS: Record<SectionId, { name: string; rule: string }> = {
	attention: {
		name: "Needs your attention",
		rule: "Your PRs that nobody has been asked to review yet, or that reviewers have commented on, approved or requested changes on.",
	},
	requested: {
		name: "Review requested",
		rule: "PRs by others where you are a requested reviewer.",
	},
	author: {
		name: "Waiting on author",
		rule: "PRs by others where your latest review is a comment or requested changes, and you have not approved.",
	},
	approved: {
		name: "Approved",
		rule: "PRs by others that you have approved and that are still open.",
	},
	snoozed: {
		name: "Snoozed",
		rule: "PRs you snoozed. Each comes back at its time, or on new activity if you chose that.",
	},
};

// What each mark means, in one plain sentence: the legend's tooltips and the
// key list's Columns part.
export const EXPLAIN = {
	"group.reviews":
		"The reviews column: one mark per reviewer, showing where their review stands.",
	"group.doc":
		"The doc column: whether a graphvim review doc exists for the PR and is up to date.",
	"group.merge": "The mg column: whether GitHub can merge the PR now.",
	"review.approved": "A reviewer approved the PR.",
	"review.changes_requested": "A reviewer requested changes.",
	"review.commented":
		"A reviewer left comments without approving or requesting changes.",
	"review.requested":
		"A review was requested from this person and they have not reviewed yet.",
	"doc.written":
		"A graphvim review doc exists for this PR and matches its current diff.",
	"doc.stale":
		"A review doc exists, but the PR's diff changed since it was written.",
	"doc.none": "No review doc has been written for this PR.",
	"sign.new": "There has been activity on this PR since you last opened it.",
	"sign.woke":
		"This PR was snoozed and has come back, because its time was up or there was new activity.",
	"sign.snoozed":
		"You snoozed this PR; it waits under Snoozed, out of its group, until it wakes.",
	"ci.passed": "All checks on the PR's latest commit passed.",
	"ci.failed": "At least one check on the PR's latest commit failed.",
	"ci.running": "Checks on the PR's latest commit are still running.",
	"ci.none": "No checks run on this PR.",
	"merge.ready":
		"Can be merged now: approved, required checks passed, no conflicts.",
	"merge.behind":
		"No conflicts, but the branch is behind the base branch and must be updated before merging.",
	"merge.blocked":
		"No conflicts, but GitHub will not merge it yet: changes were requested, a required check is failing or still running, or a required approval is missing. Hover the mark on a row for the reason.",
	"merge.conflicts":
		"The branch has merge conflicts with the base branch that must be resolved.",
	"merge.draft": "Still a draft; not ready for review or merge.",
} as const;
export type ExplainKey = keyof typeof EXPLAIN;

// The column header labels and their tooltips.
export const COLUMNS = {
	ref: ["pr", "PR: repository and number"],
	title: ["title", "Title: with the woke tag"],
	author: ["author", "Author: who opened the PR"],
	reviews: [
		"reviews",
		"Reviews: a mark per reviewer: +approved, !requested changes, ~commented, ?review requested",
	],
	ci: ["ci", "CI: ✓ checks passed, ✕ failed, ● running, – no checks"],
	merge: [
		"mg",
		"Merge: ◆ ready to merge, ↓ behind the base branch, ⊘ blocked, ⚑ conflicts, ◌ draft",
	],
	doc: ["doc", "Review doc: written, stale since the PR changed, or none yet"],
	size: ["+/-", "Changes: lines added and removed"],
	age: [
		"updated",
		"Updated: time since the last activity (when it wakes, for Snoozed)",
	],
} as const;

export const REVIEW: Record<
	Reviewer["state"],
	{ mark: string; legend: string; text: string }
> = {
	approved: { mark: "+", legend: "approved", text: "approved" },
	changes_requested: {
		mark: "!",
		legend: "changes",
		text: "requested changes",
	},
	commented: { mark: "~", legend: "commented", text: "commented" },
	requested: { mark: "?", legend: "requested", text: "review requested" },
};

export const CI: Record<InboxPR["ci"], { mark: string; text: string }> = {
	passed: { mark: "✓", text: "checks passed" },
	failed: { mark: "✕", text: "checks failed" },
	running: { mark: "●", text: "checks running" },
	none: { mark: "–", text: "no checks" },
};

export const DOC: Record<
	InboxPR["doc"],
	{ mark: string; legend: string; text: string; help: string }
> = {
	written: {
		mark: "=",
		legend: "written",
		text: "Review doc written for the current head",
		help: "review doc written",
	},
	stale: {
		mark: "≠",
		legend: "stale",
		text: "Review doc stale: written, but the PR changed since",
		help: "stale, the PR changed since",
	},
	none: {
		mark: "·",
		legend: "none",
		text: "No review doc yet",
		help: "none yet",
	},
};

// The merge states the legend lists, in its order; "unknown" is only a quiet
// placeholder on a row.
export const MERGE_LEGEND = [
	"ready",
	"behind",
	"blocked",
	"conflicts",
	"draft",
] as const;

export const MERGE: Record<InboxPR["merge"], { mark: string; legend: string }> =
	{
		ready: { mark: "◆", legend: "ready" },
		behind: { mark: "↓", legend: "behind" },
		blocked: { mark: "⊘", legend: "blocked" },
		conflicts: { mark: "⚑", legend: "conflicts" },
		draft: { mark: "◌", legend: "draft" },
		unknown: { mark: "…", legend: "unknown" },
	};

export const SIGN = {
	new: { mark: "●", legend: "new", text: "New activity since you last looked" },
	woke: { mark: "↺", legend: "woke" },
	snoozed: { mark: "z", legend: "snoozed", text: "Snoozed" },
} as const;

export const DRAFT = { mark: "d", text: "Draft" };

// ------------------------------------------------------------ people

// What a row shows for a person: "me" for the viewer, else the login; with
// no login (a deleted account, a commit with no GitHub account), the name.
export const short = (person: Person, viewer: Person) =>
	person.login && person.login === viewer.login
		? "me"
		: person.login || person.name || "someone";

// What a tooltip says about a person: "Name (login)", the login alone when
// GitHub has no name, the name alone when there is no login.
export const full = (person: Person) =>
	person.login
		? person.name
			? `${person.name} (${person.login})`
			: person.login
		: person.name || "someone";

// A reviewer as a row shows them: a team by its slug, the viewer as "me".
export const reviewerShort = (reviewer: Reviewer, viewer: Person) =>
	reviewer.kind === "team"
		? (reviewer.login.split("/").at(-1) ?? reviewer.login)
		: short(reviewer, viewer);

export const reviewerTip = (reviewer: Reviewer) =>
	`${full(reviewer)}${reviewer.state === "requested" ? ":" : ""} ${REVIEW[reviewer.state].text}`;

// The reviewers a row shows whole in a column `width` characters wide, in
// the daemon's order, one space apart; when not all fit, the rest are
// hidden behind "+N", which takes its own room after a space.
export const fitReviewers = (
	reviewers: Reviewer[],
	viewer: Person,
	width: number,
) => {
	const marks = reviewers.map(
		(r) => REVIEW[r.state].mark.length + [...reviewerShort(r, viewer)].length,
	);
	let count = reviewers.length;
	if (marks.reduce((sum, w) => sum + w + 1, -1) > width) {
		let used = 0;
		count = marks.findIndex((w, i) => {
			used += w + 1;
			return used + `+${reviewers.length - i - 1}`.length > width;
		});
	}
	return { shown: reviewers.slice(0, count), hidden: reviewers.slice(count) };
};

// The "+N" tooltip: each hidden reviewer as their own mark's tooltip says.
export const hiddenReviewersTip = (hidden: Reviewer[]) =>
	hidden.map(reviewerTip).join("\n");

// ----------------------------------------------------------- activity

const DID: Record<Activity["kind"], string> = {
	approved: "approved",
	changes_requested: "requested changes",
	commented: "commented",
	reviewed: "reviewed",
	committed: "pushed a commit",
};

export const activityText = (activity: Activity, who: (p: Person) => string) =>
	`${who(activity.by)} ${DID[activity.kind]}`;

// Why a PR woke: the short form after its title, and the tooltip's.
export const wokeWhy = (woke: Woke, viewer: Person) =>
	woke.reason === "activity" && woke.activity
		? activityText(woke.activity, (p) => short(p, viewer))
		: woke.reason === "activity"
			? "new activity"
			: "snooze ended";

// What ended a snooze, for tooltips: who did what, or the time.
const wokeCause = (woke: Woke) =>
	woke.reason === "activity"
		? woke.activity
			? activityText(woke.activity, full)
			: "there was new activity"
		: "the time was up";

// The sign column's tooltip on a woken PR.
export const wokeSignTip = (woke: Woke) =>
	`Back from snooze: ${wokeCause(woke)}`;

// The woke tag's and reason's tooltip.
export const wokeTip = (woke: Woke, now: number) =>
	woke.reason === "activity"
		? `Snoozed until new activity; ${wokeCause(woke)}`
		: `Snoozed until ${when(new Date(woke.at), new Date(now))}; ${wokeCause(woke)}`;

// ------------------------------------------------------------- merge

const BLOCKED: Record<Blocked["reason"], (blocked: Blocked) => string> = {
	changes_requested: (b) =>
		b.by.length
			? `changes requested by ${b.by.map(full).join(", ")}`
			: "changes requested",
	checks_failing: () => "checks failing",
	approval_required: () => "an approving review is required",
	checks_running: () => "checks running",
	other: () => "a rule on the base branch is not met yet",
};

export const mergeTip = (pr: InboxPR) => {
	switch (pr.merge) {
		case "ready":
			return "Ready to merge";
		case "behind":
			return `Behind ${pr.baseRefName}: update the branch first`;
		case "conflicts":
			return `Merge conflicts with ${pr.baseRefName}`;
		case "draft":
			return "Draft: not ready for review";
		case "unknown":
			return "GitHub has not worked out yet whether this can be merged";
		case "blocked":
			return pr.blocked
				? `Blocked: ${BLOCKED[pr.blocked.reason](pr.blocked)}`
				: "Blocked";
	}
};

// -------------------------------------------------------------- time

export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

export const hm = (d: Date) =>
	`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

const days = (d: Date, now: Date) =>
	Math.round(
		(new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) /
			864e5,
	);

// A moment as the snooze line says it: "today 17:00", "tomorrow 09:00",
// "Mon 09:00" within the week, else "Mon 14 Dec 09:00". In local time.
export function when(d: Date, now: Date) {
	const n = days(d, now);
	if (n === 0) return `today ${hm(d)}`;
	if (n === 1) return `tomorrow ${hm(d)}`;
	if (n > 1 && n < 7) return `${DAYS[d.getDay()]} ${hm(d)}`;
	return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${hm(d)}`;
}

// The time since a moment, short: "now", "35m", "2h", "3d".
export function ago(at: string, now: number) {
	const min = Math.floor((now - Date.parse(at)) / 6e4);
	if (min < 1) return "now";
	if (min < 60) return `${min}m`;
	if (min < 1440) return `${Math.round(min / 60)}h`;
	return `${Math.round(min / 1440)}d`;
}

// When a snoozed PR comes back, for its updated column.
export const wakes = (pr: InboxPR) => {
	const until = pr.snooze?.until;
	if (!until) return "on act";
	const d = new Date(until);
	return `${DAYS[d.getDay()]} ${hm(d)}`;
};

export const ref = (pr: InboxPR) => `${pr.owner}/${pr.repo}#${pr.number}`;
