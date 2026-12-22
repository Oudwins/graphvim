import type {
	Block,
	EntitiesBlock,
	ExcerptBlock,
	FindingsBlock,
	GraphBlock,
	HighlightsBlock,
	HtmlBlock,
	InterfacesBlock,
	InterfacesTypeDefinition,
	PseudocodeBlock,
	Snapshot,
	SuggestionsBlock,
	Tab,
	TableBlock,
} from "@graphvim/protocol";
import { hunks, snapshot } from "./snapshot.ts";

// One realistic block of every type, about the fixture PR (a per-user upload
// rate limit replacing a plan quota). Line ranges are new-file numbers in the
// hunks of snapshot.ts.

export const highlights: HighlightsBlock = {
	id: "quick",
	type: "highlights",
	summary:
		"The feature is `src/server/limits.ts` plus its wiring in `upload.ts`. It reaches outside through `store.put`, whose signature changes for every caller.",
	items: [
		{
			concern: "outside",
			title: "store.put takes an options argument",
			note: "Shared by uploads and the import job. The PR passes `owner` and `maxBytes`; the import job is not changed in this PR.",
			flag: "The import job still calls `put(file)` with one argument (inferred from the signature; the job is not in the diff).",
			code: [{ path: "src/server/store.ts", lines: [20, 31], side: "head" }],
		},
		{
			concern: "endpoints",
			title: "POST /api/files",
			note: "Runs on every upload. Rejects anonymous requests, then takes a token from the user's bucket before reading the file.",
			flag: "`limiter.take` runs before the file check, so a request without a file still spends a token.",
			code: [{ hunk: "h4", lines: [14, 25] }],
		},
		{
			concern: "endpoints",
			title: "DELETE /api/files/:id",
			note: "Refunds a token after a successful delete.",
			flag: "`req.user?.id` can be undefined here, and `refund` is called with it.",
			code: [{ hunk: "h5" }],
		},
		{
			concern: "endpoints",
			title: "GET /api/limits",
			note: "New, unauthenticated. Returns the configured rate.",
			code: [{ hunk: "h6" }],
		},
		{
			concern: "security",
			title: "Uploads require a signed-in user",
			note: "Anonymous uploads used to fail in `checkQuota` with a 500; they now get a 401.",
			code: [{ hunk: "h4", lines: [15, 19] }],
		},
		{
			concern: "performance",
			title: "A token bucket per user, in process memory",
			note: "One map entry per user that ever uploaded, never evicted. Each instance keeps its own buckets, so the effective limit is `perMinute × instances`.",
			code: [{ hunk: "h2", lines: [8, 17] }, { hunk: "h7" }],
		},
	],
};

export const pseudocode: PseudocodeBlock = {
	id: "logic",
	type: "pseudocode",
	sections: [
		{
			title: "Rate-limit uploads",
			why: "Runs at the start of `POST /api/files`, before the file is read. Replaces `checkQuota`, which counted uploads per plan.",
			pseudocode: [
				"if no signed-in user: 401",
				"wait = limiter.take(user.id)",
				"  refill the bucket by elapsed time × perMinute / 60s, capped at perMinute",
				"  if under one token: return the time until one is there",
				"  else take a token, return 0",
				"if wait > 0: 429 with Retry-After = ceil(wait / 1000)",
				"store.put(file, { owner, maxBytes })",
				"  on TooLarge: 413",
			],
			hunks: ["h3", "h4", "h2"],
		},
		{
			title: "Refund on delete",
			why: "Deleting an upload gives its token back, so fixing a mistaken upload does not cost twice.",
			pseudocode: [
				"removed = store.remove(id, user.id)",
				"if nothing removed: 404",
				"limiter.refund(user.id)",
			],
			hunks: ["h5"],
		},
	],
};

export const graph: GraphBlock = {
	id: "architecture",
	type: "graph",
	summary:
		"The quota check in the upload route gives way to an in-process **rate limiter** fed by config.",
	nodes: [
		{
			id: "client",
			label: "Upload form",
			kind: "page",
			group: "web",
			changed: "unchanged",
			description:
				"Posts files to `/api/files`. Not changed; it shows the server's message on errors.",
			pseudocode: [],
			refs: [],
		},
		{
			id: "upload-route",
			label: "POST /api/files",
			kind: "route",
			group: "src/server",
			changed: "modified",
			description:
				"Checks the user's bucket instead of the plan quota, and passes the owner and size limit to the store.",
			signature: 'upload.post("/files", async (req, res) => …)',
			pseudocode: [
				"401 without a user",
				"429 with Retry-After when the bucket is empty",
				"413 when the store says TooLarge",
			],
			refs: [{ hunk: "h4" }],
		},
		{
			id: "limits-route",
			label: "GET /api/limits",
			kind: "route",
			group: "src/server",
			changed: "added",
			description: "Tells clients the configured rate.",
			pseudocode: [],
			refs: [{ hunk: "h6" }],
		},
		{
			id: "limiter",
			label: "RateLimiter",
			kind: "module",
			group: "src/server",
			changed: "added",
			description:
				"A token bucket per user id, kept in a `Map` for the life of the process.",
			signature:
				"class RateLimiter {\n  constructor(perMinute: number)\n  take(id: string, now?: number): number\n}",
			pseudocode: [
				"refill by elapsed time, capped at perMinute",
				"under one token: return ms until the next one",
				"else take one and return 0",
			],
			refs: [{ hunk: "h2" }, { hunk: "h3", lines: [7, 7] }],
		},
		{
			id: "quota",
			label: "checkQuota",
			kind: "function",
			group: "src/server",
			changed: "removed",
			description: "The plan quota check. Gone with its file.",
			pseudocode: [],
			refs: [{ hunk: "h2", lines: [1, 3] }],
		},
		{
			id: "config",
			label: "config",
			kind: "env",
			changed: "unchanged",
			description: "Reads `UPLOADS_PER_MINUTE` (default 10).",
			pseudocode: [],
			refs: [],
		},
		{
			id: "store",
			label: "Object store",
			kind: "service",
			group: "storage",
			changed: "unchanged",
			description: "Saves the file; now told who owns it and the size limit.",
			pseudocode: [],
			refs: [],
		},
	],
	edges: [
		{ from: "client", to: "upload-route", label: "posts file" },
		{ from: "client", to: "limits-route", label: "reads rate" },
		{ from: "upload-route", to: "limiter", label: "take(user.id)" },
		{ from: "upload-route", to: "quota", label: "called before" },
		{ from: "upload-route", to: "store", label: "put(file, opts)" },
		{ from: "limiter", to: "config", label: "perMinute" },
		{ from: "limits-route", to: "config" },
	],
};

const types: InterfacesTypeDefinition[] = [
	{
		id: "upload-result",
		name: "UploadResult",
		source: { path: "src/server/store.ts", line: 8, side: "head" },
		inline: true,
		fields: [
			{ name: "id", type: "string" },
			{ name: "owner", type: "Owner", ref: "owner" },
			{ name: "size", type: "number" },
			{ name: "url", type: "string" },
		],
		previous: {
			fields: [
				{ name: "id", type: "string" },
				{ name: "size", type: "number | null" },
				{ name: "url", type: "string" },
				{ name: "plan", type: "string" },
			],
		},
	},
	{
		id: "owner",
		name: "Owner",
		source: { path: "src/server/users.ts", line: 4, side: "head" },
		inline: true,
		fields: [
			{ name: "id", type: "UserId", ref: "user-id" },
			{ name: "plan", type: "Plan", ref: "plan" },
			{ name: "parent?", type: "Owner", ref: "owner" },
		],
	},
	{
		id: "plan",
		name: "Plan",
		source: { path: "src/server/users.ts", line: 12, side: "head" },
		inline: true,
		fields: [
			{ name: "name", type: '"free" | "pro" | "team"' },
			{ name: "seats", type: "number" },
		],
	},
	{
		id: "user-id",
		name: "UserId",
		source: { path: "src/server/users.ts", line: 1, side: "head" },
		inline: true,
		type: "string",
		fields: [],
	},
	{
		id: "upload-error",
		name: "UploadError",
		source: { path: "src/server/upload.ts", line: 9, side: "head" },
		inline: false,
		type: '"unauthorized" | "rate-limited" | "too-large" | "no-file"',
		fields: [],
		previous: { type: '"quota" | "too-large" | "no-file"', fields: [] },
	},
	{
		id: "put-options",
		name: "PutOptions",
		source: { path: "src/server/store.ts", line: 3, side: "head" },
		inline: true,
		fields: [
			{ name: "owner", type: "UserId", ref: "user-id" },
			{ name: "maxBytes", type: "number" },
		],
	},
	{
		id: "user",
		name: "User",
		source: { path: "src/server/quota.ts", line: 1, side: "base" },
		inline: true,
		fields: [
			{ name: "uploads", type: "number" },
			{ name: "plan", type: "Plan", ref: "plan" },
		],
	},
];

export const interfaces: InterfacesBlock = {
	id: "contracts",
	type: "interfaces",
	summary:
		"Two **wire** contracts change (`POST /api/files` answers differently, `GET /api/limits` is new); `store.put` and the limiter are shared in-process.",
	nodes: [
		{
			id: "post-files",
			label: "POST /api/files",
			kind: "route",
			tier: "stored-or-wire",
			group: "src/server/upload.ts",
			changed: "modified",
			description:
				"Answers `429` with `Retry-After` when the user's bucket is empty, `401` without a user. Clients that retried on `403` must now honour `Retry-After`.",
			signature:
				"POST /api/files (multipart: file)\n  200: UploadResult\n  401 | 413 | 429: UploadError\n  429 header Retry-After: seconds",
			previousSignature:
				"POST /api/files (multipart: file)\n  200: UploadResult\n  403 | 413: UploadError",
			pseudocode: [],
			refs: [{ hunk: "h4" }],
			types: [
				{ id: "upload-result", expanded: ["owner"] },
				{ id: "upload-error", expanded: [] },
			],
		},
		{
			id: "get-limits",
			label: "GET /api/limits",
			kind: "route",
			tier: "stored-or-wire",
			group: "src/server/upload.ts",
			changed: "added",
			description:
				"The configured rate, for clients that want to pace uploads.",
			signature: "GET /api/limits\n  200: { perMinute: number }",
			pseudocode: [],
			refs: [{ hunk: "h6" }],
			types: [],
		},
		{
			id: "limiter",
			label: "RateLimiter",
			kind: "class",
			tier: "cross-feature",
			group: "src/server/limits.ts",
			changed: "added",
			description:
				"Exported for the import job to use next; today only the upload routes call it.",
			signature:
				"export class RateLimiter {\n  constructor(perMinute: number)\n  take(id: UserId, now?: number): number\n  refund(id: UserId): void\n}",
			pseudocode: [
				"take: 0 when a token was taken, else ms until the next one",
				"refund: adds a token back, capped at perMinute",
			],
			refs: [{ hunk: "h2" }],
			types: [{ id: "user-id", expanded: [] }],
		},
		{
			id: "store-put",
			label: "store.put",
			kind: "function",
			tier: "cross-feature",
			group: "src/server/store.ts",
			changed: "modified",
			description:
				"Now needs the owner and a size limit. Every caller must pass them.",
			signature:
				"export function put(file: File, options: PutOptions): Promise<UploadResult>",
			previousSignature:
				"export function put(file: File): Promise<UploadResult>",
			pseudocode: [],
			refs: [{ hunk: "h4", lines: [31, 36] }],
			types: [
				{ id: "put-options", expanded: [] },
				{ id: "upload-result", expanded: [] },
			],
		},
		{
			id: "check-quota",
			label: "checkQuota",
			kind: "function",
			tier: "cross-feature",
			group: "src/server/quota.ts",
			changed: "removed",
			description: "Removed. Nothing else imported it.",
			signature: "export function checkQuota(user: User): boolean",
			pseudocode: [],
			refs: [{ hunk: "h2", lines: [1, 3] }],
			types: [{ id: "user", expanded: ["plan"] }],
		},
	],
	edges: [
		{ from: "post-files", to: "limiter", label: "calls" },
		{ from: "post-files", to: "store-put", label: "calls" },
		{ from: "post-files", to: "check-quota", label: "called before" },
	],
	types,
};

export const entities: EntitiesBlock = {
	id: "data",
	type: "entities",
	summary: "One table changes; the rate limiter adds in-memory state.",
	entities: [
		{
			name: "uploads",
			kind: "table",
			changed: "modified",
			description:
				"Every stored file. Gains an owner so deletes can check it, and a wider size.",
			fields: [
				{
					name: "owner_id",
					type: "uuid not null references users(id)",
					change: "added",
					note: "existing rows need a backfill before the not-null constraint",
				},
				{
					name: "size",
					type: "bigint",
					previousType: "int",
					change: "modified",
					note: "files over 2 GiB overflowed",
				},
				{ name: "legacy_path", type: "text", change: "removed" },
				{ name: "id", type: "uuid primary key", change: "unchanged" },
			],
			usage:
				"Written by `store.put`, read by `store.remove` and the listing page.",
			refs: [{ hunk: "h4", lines: [31, 36] }, { hunk: "h5" }],
		},
		{
			name: "RateLimiter.buckets",
			kind: "store state",
			changed: "added",
			description: "Tokens per user id, in process memory.",
			fields: [
				{
					name: "tokens",
					type: "number",
					change: "added",
					note: "fractional between refills",
				},
				{
					name: "at",
					type: "number",
					change: "added",
					note: "ms of the last refill",
				},
			],
			refs: [{ hunk: "h2", lines: [3, 3] }],
		},
		{
			name: "User.plan.maxUploads",
			kind: "domain type",
			changed: "removed",
			description: "No longer read anywhere.",
			fields: [],
			refs: [],
		},
	],
};

export const findings: FindingsBlock = {
	id: "smells",
	type: "findings",
	summary: "Three smells in the new code.",
	items: [
		{
			title: "Error swallowed in the delete handler",
			kind: "try-catch",
			severity: "low",
			note: "`refund` failures are ignored; nothing logs them.",
			refs: [{ hunk: "h5" }],
		},
		{
			title: "req.user?.id passed where an id is required",
			kind: "loose-types",
			severity: "high",
			note: "`refund(undefined)` creates a bucket keyed `undefined`, shared by every anonymous caller.",
			refs: [{ hunk: "h5", lines: [60, 62] }],
		},
		{
			title: "Limit read from env without validation",
			kind: "loose-types",
			severity: "medium",
			note: '`Number("abc")` is `NaN`, which makes every bucket empty forever. Not in the diff, so there is no code to point at.',
			refs: [],
		},
	],
};

// One of each place: new-file lines, old-file lines, and the PR itself.
export const suggestions: SuggestionsBlock = {
	id: "suggestions",
	type: "suggestions",
	summary: "From `/review`: two errors and two flags.",
	items: [
		{
			id: "refund-undefined",
			kind: "error",
			severity: "high",
			title: "refund is keyed by undefined for anonymous callers",
			note: "Loose types: `req.user?.id` is passed where an id is required.",
			body: "When `req.user` is missing this refunds the bucket keyed `undefined`, which every anonymous caller shares. Could this return 401 first, as the upload handler does?",
			path: "src/server/upload.ts",
			side: "RIGHT",
			lines: [62, 62],
		},
		{
			id: "limiter-memory",
			kind: "error",
			severity: "medium",
			title: "Buckets live in one process's memory",
			note: "Resilience: limits are per instance, so N servers allow N × perMinute.",
			body: "With more than one server each keeps its own buckets, so the limit is per instance. Is that acceptable, or should the buckets live in Redis?",
			path: "src/server/upload.ts",
			side: "RIGHT",
			lines: [20, 25],
		},
		{
			id: "quota-dropped",
			kind: "flag",
			severity: "low",
			title: "The plan's upload quota is no longer checked",
			body: "Was dropping `checkQuota` intended? Plans with a `maxUploads` no longer limit anything.",
			path: "src/server/limits.ts",
			side: "LEFT",
			lines: [1, 3],
		},
		{
			id: "refund-test",
			kind: "flag",
			severity: "low",
			title: "No test for the refund on delete",
			body: "Is there a test that deleting an upload gives its token back? I couldn't find one.",
		},
	],
};

export const risks: FindingsBlock = {
	id: "risks",
	type: "findings",
	items: [
		{
			title: "Limit is per instance",
			kind: "correctness",
			severity: "medium",
			note: "With 4 instances behind the load balancer, a user gets 4 × `perMinute`.",
			refs: [{ hunk: "h2", lines: [3, 3] }],
		},
		{
			title: "Clients that retry on 403",
			kind: "rollout",
			severity: "high",
			note: "The desktop client retries on `403` only; `429` surfaces as a failure.",
			refs: [{ hunk: "h4", lines: [20, 25] }],
		},
	],
};

export const performance: FindingsBlock = {
	id: "perf",
	type: "findings",
	items: [
		{
			title: "Buckets are never evicted",
			kind: "memory",
			severity: "low",
			note: "One entry per user that ever uploaded; ~100 bytes × users.",
			refs: [{ hunk: "h2", lines: [9, 13] }],
		},
	],
};

export const excerpt: ExcerptBlock = {
	id: "excerpt",
	type: "excerpt",
	caption:
		"The quota check this PR removes, as it was, and where the limit comes from now.",
	code: [
		{ path: "src/server/quota.ts", lines: [1, 3], side: "base" },
		{ path: "src/server/config.ts", lines: [1, 6], side: "head" },
		{ hunk: "h3", lines: [7, 7] },
	],
};

export const table: TableBlock = {
	id: "compare",
	type: "table",
	columns: ["Area", "Before", "After"],
	rows: [
		["Limit", "uploads per plan per month", "`UPLOADS_PER_MINUTE` per user"],
		["Over the limit", "`403 quota exceeded`", "`429` with `Retry-After`"],
		["Anonymous", "500 from `checkQuota`", "`401 sign in first`"],
		["State", "`users.uploads` column", "in-memory bucket per instance"],
	],
};

export const wideTable: TableBlock = {
	id: "matrix",
	type: "table",
	columns: [
		"Route",
		"Auth",
		"Limit",
		"Status codes",
		"Headers",
		"Client handling",
		"Tests",
		"Notes",
	],
	rows: [
		[
			"`POST /api/files`",
			"session",
			"take 1",
			"200, 400, 401, 413, 429",
			"`Retry-After`",
			"desktop retries on 403 only; web shows the message",
			"`limits.test.ts`",
			"token spent before the file is checked",
		],
		[
			"`DELETE /api/files/:id`",
			"session (optional chaining)",
			"refund 1",
			"204, 404",
			"",
			"none",
			"none",
			"refund with an undefined id",
		],
		[
			"`GET /api/limits`",
			"none",
			"none",
			"200",
			"",
			"not used yet",
			"none",
			"public on purpose?",
		],
	],
};

// Ten tabs, each made of blocks, that together use every block type.
export const recipes: Tab[] = [
	{
		id: "at-a-glance",
		title: "At a glance",
		blocks: [
			{
				id: "problem",
				type: "prose",
				markdown:
					"## Problem\n\nPlan quotas counted uploads per month, so a burst went through and a steady user hit a wall. This PR limits the **rate** instead.",
			},
			table,
		],
	},
	{ id: "quick-view", title: "Quick view", blocks: [highlights] },
	{
		id: "review",
		title: "Review",
		blocks: [
			{
				id: "diff",
				type: "diff",
				hunks: hunks.map((hunk) => hunk.id),
				folded: ["h1"],
				files: [],
			},
		],
	},
	{ id: "pseudocode", title: "Pseudocode", blocks: [pseudocode] },
	{ id: "architecture", title: "Architecture", blocks: [graph] },
	{ id: "data-model", title: "Data model", blocks: [entities] },
	{ id: "interfaces", title: "Interfaces", blocks: [interfaces] },
	{ id: "code-smells", title: "Code smells", blocks: [findings] },
	{ id: "performance", title: "Performance", blocks: [performance] },
	{
		id: "risks",
		title: "Risks",
		blocks: [
			risks,
			{
				id: "where",
				type: "section",
				title: "Where the limit comes from",
				blocks: [excerpt, wideTable],
			},
		],
	},
];

export const recipesSnapshot: Snapshot = {
	...snapshot,
	tabs: recipes,
	issues: [
		{
			tab: "at-a-glance",
			block: "compare",
			path: "rows[3][2]",
			message: "cell mentions `users.uploads`, which no hunk touches",
		},
	],
};

// A chart the author drew: the delay before each retry of an upload, as
// bars. It also answers the e2e checks' probes, posting back what the
// sandbox let it do.
export const html: HtmlBlock = {
	id: "delays",
	type: "html",
	title: "Retry delays",
	html: `<style>
.chart { display: flex; gap: 8px; align-items: flex-end; height: 120px; padding: 12px; }
.bar { flex: 1; background: var(--gv-accent); border-radius: 3px 3px 0 0; }
.label { padding: 0 12px 12px; color: var(--gv-muted); font-size: 12px; }
</style>
<div class="chart">
	<div class="bar" style="height: 10%"></div>
	<div class="bar" style="height: 20%"></div>
	<div class="bar" style="height: 40%"></div>
	<div class="bar" style="height: 80%"></div>
	<div class="bar" style="height: 100%"></div>
</div>
<div class="label">0.5 s, 1 s, 2 s, 4 s, then 8 s between upload attempts</div>
<script>
addEventListener("message", async (event) => {
	if (!event.data || event.data.probe !== true) return;
	// The frame posting a key the page did not give it to hand back.
	if (event.data.key) return parent.postMessage({ gv: "key", key: event.data.key }, "*");
	const tried = async (run) => {
		try {
			await run();
			return "allowed";
		} catch {
			return "blocked";
		}
	};
	if (event.data.grow) {
		const tall = document.createElement("div");
		tall.style.height = "300px";
		document.body.append(tall);
	}
	parent.postMessage({
		probe: {
			fetch: await tried(() => fetch(location.ancestorOrigins?.[0] || "http://127.0.0.1:6121/")),
			parent: await tried(() => parent.document.title),
			storage: await tried(() => localStorage.length),
			scheme: getComputedStyle(document.documentElement).colorScheme,
			background: getComputedStyle(document.querySelector(".bar")).backgroundColor,
		},
	}, "*");
});
</script>`,
};

// One of every block type the agent can render: what the
// "every block" stories show, for reviewing them side by side.
export const everyBlock: Block[] = [
	{ id: "description", type: "description" },
	{
		id: "prose",
		type: "prose",
		markdown:
			"## Why\n\nUploads were limited by a **plan quota**; now each user gets a token bucket in `RateLimiter`.",
	},
	{ id: "diff", type: "diff", hunks: ["h2", "h4"], folded: [], files: [] },
	highlights,
	pseudocode,
	graph,
	interfaces,
	entities,
	findings,
	excerpt,
	table,
	html,
	{
		id: "section",
		type: "section",
		title: "A section",
		blocks: [
			{
				id: "section-prose",
				type: "prose",
				markdown: "A section groups blocks under a title.",
			},
		],
	},
];
