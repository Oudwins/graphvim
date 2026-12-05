import type { DocEvent, Snapshot } from "@graphvim/protocol";

// A `doc` event replaces the PR, tabs, sources, issues and staleness of the
// snapshot.
export const applyDoc = (snapshot: Snapshot, event: DocEvent): Snapshot => ({
	...snapshot,
	...event,
});
