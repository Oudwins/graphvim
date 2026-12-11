import type { Block, Hunk, Line, Snapshot, Tab } from "@graphvim/protocol";
import { prStatus } from "./live.ts";

// A hunk from unified-diff body lines (" ", "+" or "-" then the text), with
// the line numbers counted from where each side starts. Git's "\ No newline
// at end of file" marks the line before it.
function hunk(
	id: string,
	path: string,
	[oldStart, newStart]: [number, number],
	context: string,
	body: string,
): Hunk {
	let o = oldStart;
	let n = newStart;
	const lines: Line[] = [];
	for (const raw of body.split("\n")) {
		const text = raw.slice(1);
		const last = lines.at(-1);
		if (raw.startsWith("\\") && last) last.noNewline = true;
		else if (raw.startsWith("+")) lines.push({ t: "+", n: n++, text });
		else if (raw.startsWith("-")) lines.push({ t: "-", o: o++, text });
		else lines.push({ t: " ", o: o++, n: n++, text });
	}
	const old = o - oldStart;
	const added = n - newStart;
	return {
		id,
		path,
		header: `@@ -${old ? oldStart : 0},${old} +${added ? newStart : 0},${added} @@ ${context}`,
		context,
		lines,
	};
}

export const hunks: Hunk[] = [
	hunk(
		"h1",
		"src/server/legacy.ts",
		[1, 0],
		"",
		`-// Deprecated: use upload.ts.
-import { store } from "./store";
-
-export async function legacyUpload(file) {
-  return store.put(file);
-}`,
	),
	hunk(
		"h2",
		"src/server/limits.ts",
		[1, 1],
		"",
		`-export function checkQuota(user) {
-  return user.uploads < user.plan.maxUploads;
-}
+// A token bucket per user: \`perMinute\` uploads, refilled continuously.
+export class RateLimiter {
+  private buckets = new Map<string, { tokens: number; at: number }>();
+
+  constructor(private perMinute: number) {}
+
+  // Milliseconds to wait before the next upload; 0 takes a token now.
+  take(id: string, now = Date.now()) {
+    const bucket = this.buckets.get(id) ?? { tokens: this.perMinute, at: now };
+    const refill = ((now - bucket.at) / 60_000) * this.perMinute;
+    bucket.tokens = Math.min(this.perMinute, bucket.tokens + refill);
+    bucket.at = now;
+    this.buckets.set(id, bucket);
+    if (bucket.tokens < 1) return ((1 - bucket.tokens) / this.perMinute) * 60_000;
+    bucket.tokens--;
+    return 0;
+  }
+}`,
	),
	hunk(
		"h3",
		"src/server/upload.ts",
		[1, 1],
		"",
		` import { Router } from "express";
-import { checkQuota } from "./quota";
+import { RateLimiter } from "./limits";
+import { config } from "./config";
 import { store, TooLarge } from "./store";

 export const upload = Router();
+const limiter = new RateLimiter(config.uploadsPerMinute);`,
	),
	hunk(
		"h4",
		"src/server/upload.ts",
		[12, 14],
		'upload.post("/files", async (req, res) => {',
		` upload.post("/files", async (req, res) => {
-  const user = req.user;
-  if (!checkQuota(user)) {
-    res.status(403).send("quota exceeded");
-    return;
-  }
+  const user = req.user;
+  if (!user) {
+    res.status(401).send("sign in first");
+    return;
+  }
+  const wait = limiter.take(user.id);
+  if (wait > 0) {
+    res.setHeader("Retry-After", Math.ceil(wait / 1000));
+    res.status(429).send("slow down");
+    return;
+  }
   const file = req.file;
   if (!file) {
     res.status(400).send("no file");
     return;
   }
-  const saved = await store.put(file);
-  res.json(saved);
+  try {
+    const saved = await store.put(file, {
+      owner: user.id,
+      maxBytes: config.maxUploadBytes,
+    });
+    res.json(saved);
+  } catch (err) {
+    if (err instanceof TooLarge) {
+      res.status(413).send("file too large");
+      return;
+    }
+    throw err;
+  }
 });`,
	),
	hunk(
		"h5",
		"src/server/upload.ts",
		[40, 59],
		'upload.delete("/files/:id", async (req, res) => {',
		` upload.delete("/files/:id", async (req, res) => {
-  await store.remove(req.params.id);
+  const removed = await store.remove(req.params.id, req.user?.id);
+  if (!removed) return res.status(404).end();
+  limiter.refund(req.user?.id);
   res.status(204).end();
 });`,
	),
	hunk(
		"h6",
		"src/server/upload.ts",
		[70, 91],
		"export function mount(app) {",
		` export function mount(app) {
   app.use("/api", upload);
+  app.get("/api/limits", (req, res) => {
+    res.json({ perMinute: config.uploadsPerMinute });
+  });
 }`,
	),
	hunk(
		"h7",
		"src/server/limits.test.ts",
		[0, 1],
		"",
		`+import { expect, it } from "vitest";
+import { RateLimiter } from "./limits";
+
+it("lets perMinute uploads through, then asks to wait", () => {
+  const limiter = new RateLimiter(2);
+  expect(limiter.take("u", 0)).toBe(0);
+  expect(limiter.take("u", 0)).toBe(0);
+  expect(limiter.take("u", 0)).toBe(30_000);
+});`,
	),
];

const ids = hunks.map((h) => h.id);

// Files that changed with no hunk to show: a binary file, a pure rename and
// an empty new file.
const bareFiles = ["assets/logo.png", "src/server/paths.ts", "uploads/.keep"];

// The tabs the server makes with no agent: the PR's description, then one
// diff of every hunk.
const defaultTabs: Tab[] = [
	{
		id: "description",
		title: "Description",
		blocks: [{ id: "description", type: "description" }],
	},
	{
		id: "review",
		title: "Review",
		blocks: [
			{ id: "diff", type: "diff", hunks: ids, folded: [], files: bareFiles },
		],
	},
];

export const snapshot: Snapshot = {
	pr: {
		key: { owner: "acme", repo: "files", number: 482 },
		generation: "g1",
		owner: "acme",
		repo: "files",
		number: 482,
		url: "https://github.com/acme/files/pull/482",
		title: "Rate-limit uploads per user instead of a plan quota",
		bodyHTML: `<p>Replaces the plan quota check with a token bucket per user.</p>
<h3>Why</h3>
<p>Plan quotas counted uploads forever, so heavy users hit a wall at the end of the month while bursts went through. See <a href="https://github.com/acme/files/issues/470">#470</a>.</p>
<ul>
<li>Adds <code>RateLimiter</code> and <code>UPLOADS_PER_MINUTE</code></li>
<li>Answers <code>429</code> with <code>Retry-After</code></li>
<li>Removes <code>legacy.ts</code></li>
</ul>`,
		author: "alice",
		baseRefName: "main",
		headRefName: "alice/upload-rate-limit",
		baseRefOid: "3e1d0c9b8a7f6e5d4c3b2a1f0e9d8c7b6a5f4e3d",
		headOid: "9f1c2e7a5b3d4c6e8f0a1b2c3d4e5f6a7b8c9d0e",
		mergeBaseOid: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
		diffHash: "sha256:5f0c",
		additions: 41,
		deletions: 18,
		status: prStatus,
	},
	files: [
		{
			path: "src/server/legacy.ts",
			oldPath: "src/server/legacy.ts",
			status: "deleted",
			binary: false,
			hunks: ["h1"],
		},
		{
			path: "src/server/limits.ts",
			oldPath: "src/server/quota.ts",
			status: "renamed",
			binary: false,
			hunks: ["h2"],
		},
		{
			path: "src/server/upload.ts",
			oldPath: "src/server/upload.ts",
			status: "modified",
			binary: false,
			hunks: ["h3", "h4", "h5", "h6"],
		},
		{
			path: "src/server/limits.test.ts",
			oldPath: "",
			status: "added",
			binary: false,
			hunks: ["h7"],
		},
		{
			path: "assets/logo.png",
			oldPath: "assets/logo.png",
			status: "modified",
			binary: true,
			hunks: [],
		},
		{
			path: "src/server/paths.ts",
			oldPath: "src/paths.ts",
			status: "renamed",
			binary: false,
			hunks: [],
		},
		{
			path: "uploads/.keep",
			oldPath: "",
			status: "added",
			binary: false,
			hunks: [],
		},
	],
	hunks,
	tabs: defaultTabs,
	sources: {
		"head:src/server/config.ts:1-6": [
			"export const config = {",
			"  // Uploads each user may start per minute.",
			"  uploadsPerMinute: Number(process.env.UPLOADS_PER_MINUTE ?? 10),",
			"  maxUploadBytes: 25 * 1024 * 1024,",
			"  store: process.env.STORE_URL,",
			"};",
		],
		"head:src/server/store.ts:20-31": [
			"// Saves an upload under its owner. Throws TooLarge past maxBytes.",
			"export async function put(file: File, options: PutOptions) {",
			"  if (file.size > options.maxBytes) throw new TooLarge(file.size);",
			"  const id = crypto.randomUUID();",
			"  await db.query(",
			'    "insert into uploads (id, owner_id, size) values ($1, $2, $3)",',
			"    [id, options.owner, file.size],",
			"  );",
			"  await bucket.write(objectKey(options.owner, id), file.stream());",
			"  return { id, size: file.size, url: publicUrl(id) };",
			"}",
			"",
		],
		"base:src/server/quota.ts:1-3": [
			"export function checkQuota(user) {",
			"  return user.uploads < user.plan.maxUploads;",
			"}",
		],
	},
	issues: [],
	stale: false,
};

const overview = `Uploads were limited by a **plan quota** checked on every request. This PR replaces it with a per-user token bucket in \`RateLimiter\`.

- \`POST /files\` answers \`429\` with \`Retry-After\` when the bucket is empty.
- \`DELETE /files/:id\` refunds a token.
- \`legacy.ts\` goes away; nothing imports it.

See the [RFC](https://example.com/rfc/42) and [this link](javascript:alert(1)) (which must not be clickable).`;

// Any tab can hold any block, and a hunk can appear in several of them.
export const tabs: Tab[] = [
	{
		id: "overview",
		title: "Overview",
		blocks: [
			{ id: "intro", type: "prose", markdown: overview },
			{
				id: "how",
				type: "section",
				title: "How the limiter works",
				blocks: [
					{
						id: "how-prose",
						type: "prose",
						markdown:
							"Each user's bucket holds `perMinute` tokens and refills continuously. An upload takes one; an empty bucket says how long to wait.",
					},
					{
						id: "how-code",
						type: "diff",
						hunks: ["h2", "h4"],
						folded: [],
						files: [],
					},
				],
			},
		],
	},
	{
		id: "review",
		title: "Review",
		blocks: [
			{
				id: "diff",
				type: "diff",
				hunks: ["h3", "h4", "h5", "h6", "h2", "h1"],
				folded: ["h1"],
				files: [],
			},
		],
	},
	{
		id: "risks",
		title: "Risks",
		blocks: [
			{
				id: "risk-findings",
				type: "findings",
				summary: "Two things to look at.",
				items: [
					{
						title: "Buckets are never evicted",
						severity: "medium",
						note: "`buckets` grows with every user that ever uploads.",
						refs: [{ hunk: "h2", lines: [30, 31] }],
					},
				],
			},
			{
				id: "config",
				type: "excerpt",
				caption: "The limit comes from the environment.",
				code: [{ path: "src/server/config.ts", lines: [1, 6], side: "head" }],
			},
		],
	},
];

export const tabbedSnapshot: Snapshot = {
	...snapshot,
	tabs,
	issues: [
		{
			tab: "risks",
			block: "risk-findings",
			path: "items[0].refs[0]",
			message: "lines 30-31 are not in h2 (@@ -1,3 +1,18 @@)",
		},
	],
};

// A snapshot whose document is one tab holding the given blocks.
export const withBlocks = (blocks: Block[]): Snapshot => ({
	...snapshot,
	tabs: [{ id: "story", title: "Story", blocks }],
});

// An agent's document after the diff changed under it: the server's two tabs
// come first, and the stale tabs show only what still holds. The diff in the
// overview points at a hunk that changed, so it is hidden; every block of the
// risks tab does, so the tab is hidden.
export const staleSnapshot: Snapshot = {
	...snapshot,
	stale: true,
	tabs: [
		...defaultTabs,
		...tabs.flatMap((tab) =>
			tab.id === "review" ? [] : [{ ...tab, stale: true }],
		),
	],
	issues: [
		{
			tab: "overview",
			block: "how-code",
			path: "hunks[1]",
			message: "h4 is not in the diff",
		},
		{
			tab: "risks",
			block: "risk-findings",
			path: "items[0].refs[0]",
			message: "h2 changed",
		},
		{
			tab: "risks",
			block: "config",
			path: "code[0]",
			message: "src/server/config.ts changed",
		},
	],
};

// A path that changed type: a symlink replaced by a file. Git writes it as the
// link deleted and the file added; the server makes one file of both hunks,
// with the link's mode and the file's. A link's target has no newline.
export const typeChangeSnapshot: Snapshot = {
	...snapshot,
	files: [
		...snapshot.files,
		{
			path: "config/current.json",
			oldPath: "config/current.json",
			status: "typechanged",
			binary: false,
			oldMode: "120000",
			newMode: "100644",
			hunks: ["h8", "h9"],
		},
	],
	hunks: [
		...hunks,
		hunk(
			"h8",
			"config/current.json",
			[1, 0],
			"",
			`-prod.json
\\ No newline at end of file`,
		),
		hunk(
			"h9",
			"config/current.json",
			[0, 1],
			"",
			`+{
+  "uploadsPerMinute": 10
+}`,
		),
	],
	tabs: [
		{
			id: "story",
			title: "Story",
			blocks: [
				{
					id: "diff",
					type: "diff",
					hunks: ["h8", "h9"],
					folded: [],
					files: [],
				},
			],
		},
	],
};

// A script made executable, with no change to its text.
export const modeChangeSnapshot: Snapshot = {
	...snapshot,
	files: [
		...snapshot.files,
		{
			path: "scripts/deploy.sh",
			oldPath: "scripts/deploy.sh",
			status: "modified",
			binary: false,
			oldMode: "100644",
			newMode: "100755",
			hunks: [],
		},
	],
	tabs: [
		{
			id: "story",
			title: "Story",
			blocks: [
				{
					id: "diff",
					type: "diff",
					hunks: [],
					folded: [],
					files: ["scripts/deploy.sh"],
				},
			],
		},
	],
};

// A large PR, to time switching tabs: 60 hunks of 40 changed lines in 20
// files, all in the Review tab.
const bigHunks = Array.from({ length: 60 }, (_, i) =>
	hunk(
		`b${i + 1}`,
		`src/gen/part${i % 20}.ts`,
		[i * 60 + 1, i * 60 + 1],
		`export function part${i}() {`,
		Array.from(
			{ length: 40 },
			(_, j) =>
				`${j % 3 ? "+" : "-"}  const value${j} = compute(${i}, ${j}, "step ${j}"); // ${j % 2 ? "kept" : "new"}`,
		).join("\n"),
	),
);

export const heavySnapshot: Snapshot = {
	...snapshot,
	files: Array.from({ length: 20 }, (_, f) => ({
		path: `src/gen/part${f}.ts`,
		oldPath: `src/gen/part${f}.ts`,
		status: "modified",
		binary: false,
		hunks: bigHunks.filter((_, i) => i % 20 === f).map((h) => h.id),
	})),
	hunks: bigHunks,
	tabs: [
		defaultTabs[0] as Tab,
		{
			id: "review",
			title: "Review",
			blocks: [
				{
					id: "diff",
					type: "diff",
					hunks: bigHunks.map((h) => h.id),
					folded: [],
					files: [],
				},
			],
		},
	],
};

// The overview after two changes by the agent: the intro rewritten, then the
// section added. Its history holds the three versions, the last one shown.
const overviewTab = tabs[0];
export const historySnapshot: Snapshot = {
	...tabbedSnapshot,
	history: overviewTab && {
		overview: {
			versions: [
				{
					tab: {
						...overviewTab,
						blocks: [
							{ id: "intro", type: "prose", markdown: "Uploads are limited." },
						],
					},
				},
				{ tab: { ...overviewTab, blocks: overviewTab.blocks.slice(0, 1) } },
				{ tab: overviewTab },
			],
			shown: 2,
		},
	},
};
