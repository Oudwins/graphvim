import type { Snapshot } from "@graphvim/protocol";

export const snapshot: Snapshot = {
	pr: {
		key: { owner: "o", repo: "r", number: 7 },
		generation: "g1",
		owner: "o",
		repo: "r",
		number: 7,
		url: "https://github.com/o/r/pull/7",
		title: "A </script> PR",
		bodyHTML: "",
		author: "a",
		baseRefName: "main",
		headRefName: "f",
		headOid: "head",
		mergeBaseOid: "base",
		additions: 1,
		deletions: 1,
		status: {
			state: "OPEN",
			isDraft: false,
			reviewers: [],
			ci: "passed",
			merge: "ready",
		},
	},
	files: [
		{
			path: "a.ts",
			oldPath: "a.ts",
			status: "modified",
			binary: false,
			hunks: ["h1"],
		},
	],
	hunks: [
		{
			id: "h1",
			path: "a.ts",
			header: "@@ -1,2 +1,2 @@",
			context: "",
			lines: [
				{ t: "-", o: 1, text: "old" },
				{ t: "+", n: 1, text: "new" },
			],
		},
	],
	tabs: [
		{
			id: "review",
			title: "Review",
			blocks: [
				{ id: "diff", type: "diff", hunks: ["h1"], folded: [], files: [] },
			],
		},
	],
	sources: {},
	issues: [],
	stale: false,
};
