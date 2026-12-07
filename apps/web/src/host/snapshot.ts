import type { DocEvent, Snapshot } from "@graphvim/protocol";

// The parts of a new snapshot equal to the current one's stay the current
// objects, so the views of what did not change keep their elements. The
// daemon sends the whole document again when any part of it changed (a PR
// description whose signed image URLs change at every poll sends it every
// 30 s); views keyed on the tabs would otherwise all be built again.
export const keepSame = <T extends object>(current: T, next: T) => {
	const out = { ...next };
	for (const key in out)
		if (
			out[key] === current[key] ||
			JSON.stringify(out[key]) === JSON.stringify(current[key])
		)
			out[key] = current[key];
	return out;
};

// A `doc` event replaces the PR, tabs, sources, issues and staleness of the
// snapshot.
export const applyDoc = (snapshot: Snapshot, event: DocEvent): Snapshot =>
	keepSame(snapshot, { ...snapshot, ...event });
