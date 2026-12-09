import type { InboxHost, View } from "@graphvim/inbox";
import type {
	Blocked,
	Inbox,
	InboxGroup,
	InboxPR,
	Person,
	Reviewer,
} from "@graphvim/protocol";
import type { Keymap } from "@graphvim/vim";

// Invented people, repositories and PRs. "rin" is the viewer. One
// repository's name is longer than its column. noor has no
// name on GitHub, so tooltips show the login alone.
const people = {
	rin: { login: "rin", name: "Rin Halvorsen" },
	kai: { login: "kai", name: "Kai Lindqvist" },
	mira: { login: "mira", name: "Mira Castell" },
	tomasz: { login: "tomasz", name: "Tomasz Weller" },
	june: { login: "june", name: "June Okafor" },
	ola: { login: "ola", name: "Ola Brandt" },
	dev: { login: "dev", name: "Dev Ramaswami" },
	noor: { login: "noor" },
} satisfies Record<string, Person>;
type Who = keyof typeof people;

const MIN = 6e4;
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * MIN).toISOString();
const at = (days: number, hours: number) => {
	const d = new Date(now);
	d.setDate(d.getDate() + days);
	d.setHours(hours, 0, 0, 0);
	return d.toISOString();
};
const nextMonday = () => {
	const d = new Date(now);
	return at((8 - d.getDay()) % 7 || 7, 9);
};

const review = (who: Who, state: Reviewer["state"]): Reviewer => ({
	kind: "user",
	...people[who],
	state,
});
const team: Reviewer = {
	kind: "team",
	login: "acme/frontend",
	name: "Frontend",
	state: "requested",
};
const blocked = (reason: Blocked["reason"], ...by: Who[]): Blocked => ({
	reason,
	by: by.map((who) => people[who]),
});

type Spec = Partial<Omit<InboxPR, "author">> & {
	repo: string;
	number: number;
	title: string;
	author: Who;
	group: InboxGroup["id"];
	age: number;
};

const pr = ({ repo, number, author, age, ...rest }: Spec): InboxPR => ({
	key: { owner: "acme", repo, number },
	owner: "acme",
	repo,
	number,
	url: `https://github.com/acme/${repo}/pull/${number}`,
	baseRefName: "main",
	isDraft: false,
	additions: 0,
	deletions: 0,
	author: people[author],
	reviewers: [],
	ci: "passed",
	merge: "ready",
	blocked: null,
	doc: "none",
	activity: null,
	updatedAt: ago(age),
	new: false,
	snooze: null,
	woke: null,
	viewerCanClose: true,
	stack: null,
	...rest,
});

const PRS: InboxPR[] = [
	pr({
		repo: "mobile",
		number: 233,
		title: "Cache avatar images on disk",
		author: "rin",
		group: "attention",
		age: 20,
		new: true,
		additions: 260,
		deletions: 41,
		merge: "conflicts",
		doc: "written",
		reviewers: [review("kai", "commented"), review("ola", "requested")],
		activity: { kind: "commented", by: people.kai, at: ago(20) },
		woke: {
			reason: "activity",
			at: ago(20),
			activity: { kind: "commented", by: people.kai, at: ago(20) },
		},
	}),
	pr({
		repo: "api",
		number: 412,
		title: "Add retry budget to the webhook sender",
		author: "rin",
		group: "attention",
		age: 35,
		new: true,
		additions: 184,
		deletions: 22,
		doc: "written",
		reviewers: [review("mira", "approved"), review("tomasz", "commented")],
	}),
	pr({
		repo: "api",
		number: 418,
		title: "Drop the legacy export endpoint",
		author: "rin",
		group: "attention",
		age: 50,
		new: true,
		additions: 12,
		deletions: 640,
		ci: "failed",
		doc: "stale",
		reviewers: [
			review("june", "changes_requested"),
			review("ola", "requested"),
		],
		merge: "blocked",
		blocked: blocked("changes_requested", "june"),
	}),
	pr({
		repo: "web",
		number: 1180,
		title: "Move settings page to the new form layout",
		author: "rin",
		group: "attention",
		age: 120,
		additions: 420,
		deletions: 388,
		ci: "running",
		merge: "blocked",
		blocked: blocked("checks_running"),
	}),
	pr({
		repo: "api",
		number: 420,
		title: "Log slow queries above 500 ms",
		author: "rin",
		group: "attention",
		age: 150,
		additions: 44,
		deletions: 2,
		ci: "running",
		merge: "unknown",
		reviewers: [review("tomasz", "commented")],
	}),
	pr({
		repo: "docs",
		number: 58,
		title: "Explain rate limits per plan",
		author: "rin",
		group: "attention",
		age: 300,
		additions: 96,
		deletions: 8,
		ci: "none",
		merge: "behind",
		reviewers: [review("mira", "approved")],
	}),
	pr({
		repo: "infra",
		number: 77,
		title: "Pin the base image for the worker",
		author: "rin",
		group: "attention",
		age: 2880,
		additions: 3,
		deletions: 3,
		isDraft: true,
		merge: "draft",
	}),
	pr({
		repo: "web",
		number: 1194,
		title: "Retry failed image uploads",
		author: "dev",
		group: "requested",
		age: 1500,
		additions: 72,
		deletions: 15,
		merge: "blocked",
		reviewers: [review("rin", "requested")],
		blocked: blocked("approval_required"),
		woke: { reason: "time", at: ago(90) },
		// In a repository where rin may not close others' PRs.
		viewerCanClose: false,
	}),
	pr({
		repo: "api",
		number: 415,
		title: "Validate webhook URLs before saving",
		author: "mira",
		group: "requested",
		age: 15,
		new: true,
		additions: 88,
		deletions: 10,
		ci: "running",
		merge: "blocked",
		reviewers: [review("rin", "requested"), review("tomasz", "commented")],
		blocked: blocked("approval_required"),
	}),
	pr({
		repo: "web",
		number: 1185,
		title: "Fix focus ring on dark buttons",
		author: "ola",
		group: "requested",
		age: 45,
		additions: 12,
		deletions: 4,
		doc: "written",
		reviewers: [review("rin", "requested"), review("kai", "approved")],
	}),
	pr({
		repo: "api",
		number: 409,
		title: "Split the billing worker into two queues",
		author: "tomasz",
		group: "requested",
		age: 60,
		new: true,
		additions: 612,
		deletions: 140,
		merge: "conflicts",
		doc: "stale",
		reviewers: [review("rin", "requested"), review("mira", "approved")],
	}),
	pr({
		repo: "web",
		number: 1172,
		title: "Keyboard shortcuts for the editor toolbar",
		author: "june",
		group: "requested",
		age: 240,
		additions: 318,
		deletions: 40,
		merge: "blocked",
		reviewers: [team],
		blocked: blocked("approval_required"),
	}),
	pr({
		repo: "mobile",
		number: 240,
		title: "Offline queue for comments",
		author: "kai",
		group: "requested",
		age: 600,
		additions: 1240,
		deletions: 96,
		ci: "running",
		isDraft: true,
		merge: "draft",
		reviewers: [review("rin", "requested")],
	}),
	pr({
		repo: "infra",
		number: 80,
		title: "Rotate logs daily instead of by size",
		author: "dev",
		group: "requested",
		age: 1440,
		additions: 28,
		deletions: 19,
		ci: "failed",
		merge: "blocked",
		reviewers: [review("rin", "requested")],
		blocked: blocked("checks_failing"),
	}),
	pr({
		repo: "api",
		number: 401,
		title: "Paginate the audit log endpoint",
		author: "june",
		group: "author",
		age: 70,
		new: true,
		additions: 150,
		deletions: 60,
		doc: "stale",
		merge: "blocked",
		reviewers: [review("rin", "changes_requested")],
		blocked: blocked("changes_requested", "rin"),
	}),
	pr({
		repo: "mobile",
		number: 228,
		title: "Background sync on Android",
		author: "dev",
		group: "author",
		age: 420,
		additions: 410,
		deletions: 120,
		merge: "conflicts",
		reviewers: [review("rin", "changes_requested"), review("kai", "commented")],
	}),
	pr({
		repo: "web",
		number: 1160,
		title: "Replace the date picker",
		author: "tomasz",
		group: "author",
		age: 4320,
		additions: 540,
		deletions: 610,
		ci: "failed",
		doc: "written",
		// More reviewers than the column holds: three show, then +4.
		reviewers: [
			review("rin", "commented"),
			review("ola", "approved"),
			review("mira", "changes_requested"),
			review("kai", "approved"),
			review("june", "commented"),
			review("noor", "requested"),
			review("dev", "approved"),
		],
		merge: "blocked",
		blocked: blocked("checks_failing"),
	}),
	pr({
		repo: "web",
		number: 1150,
		title: "Dark mode for the billing page",
		author: "kai",
		group: "approved",
		age: 30,
		new: true,
		additions: 190,
		deletions: 35,
		doc: "stale",
		reviewers: [review("rin", "approved")],
	}),
	pr({
		repo: "api",
		number: 398,
		title: "Rename tenant to workspace in the API",
		author: "mira",
		group: "approved",
		age: 125,
		additions: 880,
		deletions: 870,
		ci: "running",
		doc: "written",
		reviewers: [review("rin", "approved"), review("tomasz", "requested")],
		merge: "blocked",
		blocked: blocked("checks_running"),
	}),
	pr({
		repo: "infra",
		number: 71,
		title: "Alerts for queue depth",
		author: "tomasz",
		group: "approved",
		age: 480,
		additions: 75,
		deletions: 5,
		ci: "failed",
		merge: "blocked",
		reviewers: [review("rin", "approved"), review("june", "commented")],
		blocked: blocked("other"),
	}),
	pr({
		repo: "docs",
		number: 55,
		title: "Changelog for 3.2",
		author: "june",
		group: "approved",
		age: 1440,
		additions: 64,
		deletions: 0,
		ci: "none",
		merge: "behind",
		baseRefName: "release/3.2",
		reviewers: [review("rin", "approved"), review("mira", "approved")],
	}),
	pr({
		repo: "docs",
		number: 61,
		title: "Add a page for the command line tool",
		author: "noor",
		group: "requested",
		age: 1440,
		additions: 210,
		deletions: 0,
		ci: "none",
		merge: "blocked",
		reviewers: [review("rin", "requested")],
		blocked: blocked("approval_required"),
		snooze: { kind: "time", until: at(1, 9), at: ago(1440) },
	}),
	pr({
		repo: "infra",
		number: 74,
		title: "Terraform module for the queue",
		author: "ola",
		group: "author",
		age: 5760,
		additions: 330,
		deletions: 0,
		merge: "behind",
		doc: "written",
		reviewers: [review("rin", "commented")],
		snooze: { kind: "activity", at: ago(4320) },
	}),
	pr({
		repo: "web",
		number: 1166,
		title: "Split the dashboard into routes",
		author: "noor",
		group: "approved",
		age: 2880,
		additions: 720,
		deletions: 300,
		doc: "written",
		reviewers: [review("rin", "approved")],
		snooze: { kind: "time", until: nextMonday(), at: ago(2880) },
	}),
	pr({
		repo: "payments-reconciliation",
		number: 1042,
		title: "Match refunds to their original charges",
		author: "mira",
		group: "approved",
		age: 2000,
		additions: 230,
		deletions: 41,
		doc: "written",
		reviewers: [review("rin", "approved")],
		snooze: { kind: "time", until: at(14, 9), at: ago(2000) },
	}),
];

export type InboxFixture = {
	// A group with no PRs.
	empty?: InboxGroup["id"];
	// The last read of GitHub failed; the list is the last good one.
	failure?: string;
	// Every read fails with this, as a 502 from the daemon would.
	unreachable?: string;
	truncated?: boolean;
	// The first read never answers.
	loading?: boolean;
	// The first inbox and every R wait this long, as a fresh read of GitHub
	// does; a snooze or wake still answers at once.
	readMs?: number;
	// The daemon's last read is old: the stream sends it at once,
	// revalidating, and this long after, the new read, which brings a new
	// PR at the top of Review requested.
	revalidateMs?: number;
	// Every write (snooze, wake, close, reopen) waits this long.
	writeMs?: number;
	// Every write is refused with this, once it waited.
	refuse?: string;
	// The config file's keys (see keys.ts).
	keys?: Keymap;
};

// The daemon's default sections.
const GROUPS: Omit<InboxGroup, "prs">[] = [
	{
		id: "attention",
		name: "Needs your attention",
		description:
			"Your PRs that nobody has been asked to review yet, or where a reviewer has commented, approved or requested changes and has not been asked again.",
	},
	{
		id: "requested",
		name: "Review requested",
		description:
			"PRs by others where you are asked to review and have not reviewed since.",
	},
	{
		id: "author",
		name: "Waiting on author",
		description:
			"PRs by others where your latest review is a comment or requested changes, and you have not been asked again.",
	},
	{
		id: "approved",
		name: "Approved",
		description:
			"PRs by others that you have approved and that are still open.",
	},
];
const wakeTime = (pr: InboxPR) =>
	pr.snooze?.until ? Date.parse(pr.snooze.until) : Number.POSITIVE_INFINITY;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A daemon in memory: it groups and orders as the daemon does (woken first,
// then the newest update; snoozed by wake time, until activity last), and
// snoozes, wakes, closes and reopens for real, so the story's keys work: a
// closed PR leaves the list, refused when viewerCanClose is false, and only
// one it closed reopens. Closes and reopens are counted on the root element.
// It pushes the whole inbox to its followers after each change, as the
// daemon's stream does. The view is kept in
// this tab's session under the story's id, as the app keeps it.
export function createInboxFixture(options: InboxFixture = {}): InboxHost {
	let prs = structuredClone(PRS).filter((p) => p.group !== options.empty);
	let closed: InboxPR[] = [];
	const count = (name: "closes" | "reopens") => {
		const root = document.documentElement.dataset;
		root[name] = String(Number(root[name] ?? 0) + 1);
	};
	let fetchedAt = new Date().toISOString();
	let last: Inbox | undefined;
	let version = 0;
	let revalidating = false;
	const followers = new Set<Parameters<InboxHost["follow"]>[0]>();
	const compose = (): Inbox => ({
		version,
		viewer: people.rin,
		groups: GROUPS.map((group) => ({
			...group,
			prs: prs
				.filter((p) => p.group === group.id && !p.snooze)
				.sort(
					(a, b) =>
						Number(Boolean(b.woke)) - Number(Boolean(a.woke)) ||
						Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
				),
		})),
		snoozed: prs
			.filter((p) => p.snooze)
			.sort((a, b) => wakeTime(a) - wakeTime(b)),
		fetchedAt,
		truncated: options.truncated ?? false,
		failure: options.failure,
		revalidating,
	});
	// Every change goes to every follower, as the daemon's stream sends it.
	const push = () => {
		version++;
		last = compose();
		for (const follower of followers) follower.inbox(last);
	};
	// A write waits, may be refused, then changes the inbox.
	const write = async () => {
		await sleep(options.writeMs ?? 50);
		if (options.refuse) throw new Error(options.refuse);
	};
	const change = async (pr: InboxPR, update: (p: InboxPR) => InboxPR) => {
		await write();
		prs = prs.map((p) => (p.url === pr.url ? update(p) : p));
		push();
	};
	const viewKey = `graphvim-story-inbox:${new URLSearchParams(location.search).get("id")}`;
	return {
		follow: (on) => {
			followers.add(on);
			const stop = () => {
				followers.delete(on);
			};
			if (options.loading) return stop;
			if (options.revalidateMs !== undefined) {
				revalidating = true;
				setTimeout(push);
				setTimeout(() => {
					prs = [
						pr({
							repo: "api",
							number: 424,
							title: "Cache the tenant lookup",
							author: "kai",
							group: "requested",
							age: 0,
							new: true,
							additions: 30,
							deletions: 4,
							reviewers: [review("rin", "requested")],
						}),
						...prs.filter((p) => p.number !== 424),
					];
					fetchedAt = new Date().toISOString();
					revalidating = false;
					push();
				}, options.revalidateMs);
				return stop;
			}
			setTimeout(() => {
				if (options.unreachable) on.failure(options.unreachable);
				else push();
			}, options.readMs ?? 100);
			return stop;
		},
		refresh: async () => {
			await sleep(options.readMs ?? 800);
			if (options.unreachable) throw new Error(options.unreachable);
			fetchedAt = new Date().toISOString();
			push();
		},
		snooze: (pr, input) =>
			change(pr, (p) => ({
				...p,
				snooze: { ...input, at: new Date().toISOString() },
				woke: null,
			})),
		wake: (pr) => change(pr, (p) => ({ ...p, snooze: null })),
		close: async (pr) => {
			await write();
			const it = prs.find((p) => p.url === pr.url);
			if (!it) throw new Error(`${pr.repo}#${pr.number} is not in the inbox`);
			if (!it.viewerCanClose)
				throw new Error("GitHub does not let you close it");
			count("closes");
			prs = prs.filter((p) => p !== it);
			closed = [...closed, it];
			push();
		},
		reopen: async (pr) => {
			await write();
			const it = closed.find((p) => p.url === pr.url);
			if (!it) throw new Error(`${pr.repo}#${pr.number} was not closed here`);
			count("reopens");
			closed = closed.filter((p) => p !== it);
			prs = [...prs, it];
			push();
		},
		// The story has no PR pages: the root element names the PR opened.
		open: (pr) => {
			document.documentElement.dataset.opened = `${pr.owner}/${pr.repo}#${pr.number}`;
		},
		// The root element names the PR whose page is being prepared, and
		// the one cancelled last.
		warm: (pr, signal) => {
			const name = `${pr.owner}/${pr.repo}#${pr.number}`;
			document.documentElement.dataset.warming = name;
			signal.addEventListener("abort", () => {
				document.documentElement.dataset.cancelled = name;
			});
		},
		last: () => last,
		view: {
			get: () => {
				const saved: View | null = JSON.parse(
					sessionStorage.getItem(viewKey) ?? "null",
				);
				return saved ?? undefined;
			},
			set: (view) => sessionStorage.setItem(viewKey, JSON.stringify(view)),
		},
		keys: options.keys,
	};
}
