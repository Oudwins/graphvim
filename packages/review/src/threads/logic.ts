import type { Hunk, Live, SnapshotPr, Thread } from "@graphvim/protocol";
import { numberOf, sideOf } from "../code/slice.ts";
import { isEscaped } from "../path.ts";

// Where threads attach: a diff line by side, number and path.
export const anchorKey = (side: string, line: number, path: string) =>
	`${side}:${line}:${path}`;

// Threads by the diff line they sit under, and those with no line in the diff
// (outdated, or on lines the PR no longer has).
export function anchorThreads(
	threads: readonly Thread[],
	hunks: readonly Hunk[],
) {
	return placeThreads(threads, anchorRows(hunks));
}

// Each anchor a thread can name, to the anchor of the row it sits under.
// An unchanged line is one row for both sides, so a thread GitHub keeps on
// its old number (LEFT) goes under it too. GitHub's paths are real names,
// so a hunk whose path is escaped takes no thread: its threads are listed
// with those that match no line. It changes only with the hunks, so it is
// built apart from the threads, which change at every write.
export function anchorRows(hunks: readonly Hunk[]) {
	const rows = new Map<string, string>();
	for (const hunk of hunks.filter((hunk) => !isEscaped(hunk.path)))
		for (const line of hunk.lines) {
			const row = anchorKey(sideOf(line), numberOf(line), hunk.path);
			rows.set(row, row);
			if (line.t === " " && line.o !== undefined)
				rows.set(anchorKey("LEFT", line.o, hunk.path), row);
		}
	return rows;
}

// The threads by the row they sit under (see anchorRows), and those that
// match no row.
export function placeThreads(
	threads: readonly Thread[],
	rows: ReadonlyMap<string, string>,
) {
	const byAnchor = new Map<string, Thread[]>();
	const orphans: Thread[] = [];
	for (const thread of threads) {
		const row =
			thread.line === null
				? undefined
				: rows.get(anchorKey(thread.diffSide, thread.line, thread.path));
		if (row === undefined) {
			orphans.push(thread);
			continue;
		}
		byAnchor.set(row, [...(byAnchor.get(row) ?? []), thread]);
	}
	return { byAnchor, orphans };
}

// A rebase that leaves the diff alone moves the head but not the page's lines.
export const sameDiff = (pr: SnapshotPr, live: Live | undefined) =>
	Boolean(pr.diffHash) && live?.diffHash === pr.diffHash;

// Comments go on the commit the page shows, or on the new head when its diff
// is the same.
export const commitOid = (pr: SnapshotPr, live: Live | undefined) =>
	live && sameDiff(pr, live) ? live.headOid : pr.headOid;

// The PR has moved on since the document was written (a new head commit, a
// new base branch or a new commit on it, the three the daemon rebuilds on)
// and its diff is not known to be the same, so threads may sit on the wrong
// lines.
export const prChanged = (pr: SnapshotPr, live: Live | undefined) =>
	live !== undefined &&
	(live.headOid !== pr.headOid ||
		live.baseRefName !== pr.baseRefName ||
		live.baseRefOid !== pr.baseRefOid) &&
	!sameDiff(pr, live);

export const pendingCount = (live: Live | undefined) =>
	(live?.threads ?? [])
		.flatMap((thread) => thread.comments.nodes)
		.filter((comment) => comment.state === "PENDING").length;

// The thread `r`, `t` and `:resolve` act on: an open one first.
export const pickThread = (threads: readonly Thread[]) =>
	threads.find((thread) => !thread.isResolved) ?? threads[0];

// The viewer's last pending comment in a thread, which `:delete` removes.
export const ownPending = (thread: Thread | undefined, viewer: string) =>
	thread?.comments.nodes
		.filter(
			(comment) =>
				comment.state === "PENDING" && comment.author?.login === viewer,
		)
		.at(-1);

// Resolved threads start collapsed; toggling flips that.
export const isCollapsed = (thread: Thread, toggled: ReadonlySet<string>) =>
	thread.isResolved !== toggled.has(thread.id);
