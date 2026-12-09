import type { Comment, Live, Thread } from "@graphvim/protocol";

const comment = (
	id: string,
	login: string,
	bodyHTML: string,
	state: Comment["state"] = "SUBMITTED",
): Comment => ({
	id,
	bodyHTML,
	createdAt: "2026-11-30T14:05:00Z",
	url: `https://github.com/acme/files/pull/482#discussion_${id}`,
	state,
	author: { login },
});

export const threads: Thread[] = [
	{
		// Resolved, on a deleted line.
		id: "t1",
		isResolved: true,
		isOutdated: false,
		path: "src/server/upload.ts",
		diffSide: "LEFT",
		line: 15,
		startLine: null,
		originalLine: 15,
		originalStartLine: null,
		comments: {
			nodes: [
				comment(
					"c1",
					"bob",
					"<p>Was <code>403</code> on purpose? Clients retry on 429 but not 403.</p>",
				),
				comment("c2", "alice", "<p>Switched to 429 below.</p>"),
			],
		},
	},
	{
		// Open, with the viewer's pending reply.
		id: "t2",
		isResolved: false,
		isOutdated: false,
		path: "src/server/limits.ts",
		diffSide: "RIGHT",
		line: 3,
		startLine: null,
		originalLine: 3,
		originalStartLine: null,
		comments: {
			nodes: [
				comment(
					"c3",
					"bob",
					"<p>Nothing evicts buckets, so this map grows with every user who ever uploads.</p>",
				),
				comment(
					"c4",
					"you",
					'<p>Agreed. An LRU of 10k users would do; see <a href="https://example.com/lru">this</a>.</p>',
					"PENDING",
				),
			],
		},
	},
	{
		// The viewer's own pending thread over several lines.
		id: "t3",
		isResolved: false,
		isOutdated: false,
		path: "src/server/upload.ts",
		diffSide: "RIGHT",
		line: 36,
		startLine: 31,
		originalLine: 36,
		originalStartLine: 31,
		comments: {
			nodes: [
				comment(
					"c5",
					"you",
					"<p>Does <code>store.put</code> throw anything besides <code>TooLarge</code>?</p><ul><li>network errors?</li><li>auth?</li></ul>",
					"PENDING",
				),
			],
		},
	},
	{
		// On a line the PR no longer has.
		id: "t4",
		isResolved: false,
		isOutdated: true,
		path: "src/server/upload.ts",
		diffSide: "RIGHT",
		line: null,
		startLine: null,
		originalLine: 20,
		originalStartLine: null,
		comments: {
			nodes: [comment("c6", "bob", "<p>Typo: <em>exceded</em>.</p>")],
		},
	},
];

export const live: Live = {
	viewer: "you",
	headOid: "9f1c2e7a5b3d4c6e8f0a1b2c3d4e5f6a7b8c9d0e",
	baseRefName: "main",
	baseRefOid: "3e1d0c9b8a7f6e5d4c3b2a1f0e9d8c7b6a5f4e3d",
	diffHash: "sha256:5f0c",
	viewerReview: "PENDING",
	pendingReviewId: "PRR_1",
	stack: null,
	threads,
};

// Why the daemon could not make the PR's checkout, as a failed status says.
export const noCheckout =
	"gh repo clone acme/files: To get started with GitHub CLI, please run: gh auth login";
