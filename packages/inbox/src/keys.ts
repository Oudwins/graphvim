import type { PaletteAction } from "@graphvim/ui";
import type { Binding } from "@graphvim/vim";

// The inbox's keys, in the key list's order. The engine's own motions keep
// their ids, so the inbox and the review surface move alike. In a
// description, {key} is the binding's own sequence.
const bind = (
	sequence: string,
	command: string,
	group: string,
	description: string,
	mode?: Binding["mode"],
): Binding => ({ sequence, command, group, description, mode });

export const BINDINGS: Binding[] = [
	bind("j", "move.next", "Move", "Next row ({n}{key})"),
	bind("k", "move.prev", "Move", "Previous row ({n}{key})"),
	bind("ArrowDown", "move.next", "Move", "Next row"),
	bind("ArrowUp", "move.prev", "Move", "Previous row"),
	bind("gg", "move.first", "Move", "First row"),
	bind("G", "inbox.line", "Move", "Last row ({n}{key}: row n)"),
	bind("Ctrl-d", "move.halfPageDown", "Move", "Down ten rows"),
	bind("Ctrl-u", "move.halfPageUp", "Move", "Up ten rows"),
	bind("]]", "inbox.nextSection", "Move", "Next section ({n}{key})"),
	bind(
		"[[",
		"inbox.prevSection",
		"Move",
		"Start of this or the previous section",
	),
	bind("]u", "inbox.nextNew", "Move", "Next PR with new activity"),
	bind("[u", "inbox.prevNew", "Move", "Previous PR with new activity"),
	bind("zz", "move.center", "Move", "Centre the cursor"),
	bind(
		"V",
		"visual.toggle",
		"Select",
		"Select PRs from here: moves extend it; s, d and the palette act on them. Esc ends it",
	),
	bind(
		"Enter",
		"inbox.activate",
		"PR",
		"Open the PR; on a stack's heading, its first PR; on a section heading, fold it",
	),
	bind("o", "inbox.activate", "PR", "Same as Enter"),
	bind("y", "inbox.yank", "PR", "Yank the PR's link"),
	bind(
		"dd",
		"inbox.close",
		"PR",
		"Close the PR on GitHub at once (also :close); u reopens it",
	),
	bind(
		"d",
		"inbox.close",
		"PR",
		"In visual mode: close the selected PRs on GitHub at once",
		"visual",
	),
	bind(
		"K",
		"inbox.rule",
		"PR",
		"Show the rule behind the section under the cursor",
	),
	bind("za", "inbox.fold", "Fold", "Fold or unfold the section"),
	bind("Ctrl-y", "inbox.fold", "Fold", "Fold or unfold the section"),
	bind("zM", "inbox.foldAll", "Fold", "Fold every section"),
	bind("zR", "inbox.unfoldAll", "Fold", "Unfold every section"),
	bind(
		"s",
		"inbox.snooze",
		"Snooze",
		"Snooze: opens :snooze with a list to filter as you type, or a time like 2.5h. On a snoozed PR: wake it",
	),
	bind(
		"gs",
		"inbox.toggleSnoozed",
		"Snooze",
		"Open or close the Snoozed section",
	),
	bind(
		"u",
		"inbox.undo",
		"Snooze",
		"Undo the last snooze, wake or close (a close is undone by reopening on GitHub)",
	),
	bind(
		"/",
		"inbox.filter",
		"Filter",
		"Filter as you type. Enter keeps it, Esc clears it",
	),
	bind(":", "inbox.ex", "Command", "Command line"),
	bind("R", "inbox.refresh", "Other", "Read GitHub again now (also :refresh)"),
	bind("Meta-k", "inbox.palette", "Other", "Command palette"),
	bind("Ctrl-k", "inbox.palette", "Other", "Command palette"),
	bind("g?", "inbox.help", "Other", "Toggle this help"),
	bind("?", "inbox.help", "Other", "Toggle this help"),
	bind(
		"Escape",
		"inbox.cancel",
		"Other",
		"Cancel; closes help, ends visual mode, then clears the filter",
		"any",
	),
	bind(
		"Ctrl-c",
		"inbox.cancel",
		"Other",
		"Cancel; closes help, ends visual mode, then clears the filter",
		"any",
	),
];

// The : commands, for the key list. The command line runs them by their
// full name (Tab completes it).
export const commandHelp = (run: (line: string) => void): PaletteAction[] =>
	[
		[
			"snooze <when>",
			"Snooze the PR under the cursor, or the selected PRs: 2.5h, 3d, fri 14:00, tomorrow, activity",
		],
		["wake", "Wake the snoozed PR under the cursor, or the selected ones"],
		[
			"close",
			"Close the PR under the cursor, or the selected PRs, on GitHub at once",
		],
		["refresh", "Read GitHub again now; the list stays on screen meanwhile"],
		["noh", "Clear the filter"],
	].map(([usage = "", label = ""]) => ({
		id: `ex.${usage.split(" ")[0]}`,
		label: `Commands: ${label}`,
		keys: [`:${usage}`],
		group: "Commands",
		run: () => run(usage.split(" ")[0] ?? ""),
	}));

export const SNOOZE_LINE_HELP = [
	[
		"any text",
		"Filters the list: tomorrow, later today, next week, Monday to Sunday, until new activity, 2h, 3d, 1w, fri 14:00",
	],
	[
		"2.5h 90m 2 days 1w",
		"A duration as vercel/ms writes it (ms, s, m, h, d, w, y; decimals; any case) goes first in the list: exactly that long from now (3d is 72 hours). Zero, negative and under a minute are refused",
	],
	["tomorrow, mon, next week", "Start at 09:00"],
	["fri 14:00, 16:30", "A day and time, or a time today (tomorrow once past)"],
	["Ctrl-n Ctrl-p ↓ ↑ Tab", "Move through the list (Shift-Tab back)"],
	["Enter", "Snooze until the highlighted option"],
];

export const FILTER_HELP = [
	["repo:web", "Repository contains web"],
	["@june, author:june", "Author"],
	["is:draft is:new is:woke", "Drafts, new activity, just woke up"],
	["ci:fail doc:stale doc:none", "Failing checks, review doc state"],
	[
		"merge:ready merge:conflicts merge:behind merge:blocked merge:draft",
		"Merge state",
	],
	["any word", "In the title, repository or number"],
];
