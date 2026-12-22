import type { Inbox as InboxData, InboxPR, PrKey } from "@graphvim/protocol";
import { configureKeys, type Keymap } from "@graphvim/vim";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { InboxHost, View } from "./host.ts";
import { Inbox } from "./Inbox.tsx";
import { BINDINGS } from "./keys.ts";
import { OPTIONS } from "./snooze.ts";
import { inbox, pr } from "./test/fixtures.ts";

// happy-dom has no layout: a row is visible unless something hides it.
beforeAll(() => {
	Object.defineProperty(HTMLElement.prototype, "offsetParent", {
		get(this: HTMLElement) {
			return this.closest("[hidden]") ? null : document.body;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "getClientRects", {
		value(this: HTMLElement) {
			return this.closest("[hidden]") ? [] : [{}];
		},
	});
	Object.defineProperty(HTMLElement.prototype, "checkVisibility", {
		value(this: HTMLElement) {
			return !this.closest("[hidden]");
		},
	});
	HTMLElement.prototype.scrollIntoView = () => {};
});

const a = [
	pr("api", 1, { new: true }),
	pr("api", 2),
	pr("web", 3, { new: true }),
];
const r = [pr("web", 4), pr("docs", 5, { new: true }), pr("infra", 6)];
const later = new Date(Date.now() + 864e5).toISOString();
const snoozed = pr("docs", 7, {
	group: "requested",
	snooze: { kind: "time", until: later, at: "2026-12-01T09:00:00Z" },
});
const base = () =>
	inbox({ attention: a, requested: r }, { snoozed: [snoozed] });

let dispose: (() => void) | undefined;
afterEach(() => {
	dispose?.();
	document.body.innerHTML = "";
});

type Follower = Parameters<InboxHost["follow"]>[0];

// A host that gives the inbox to its follower: once following starts, and
// after each R and write, as the daemon pushes it; with `failure`, that
// message instead of the first inbox.
const following = (failure?: string) => {
	let on: Follower | undefined;
	return {
		follow: vi.fn((next: Follower, first?: InboxData) => {
			on = next;
			queueMicrotask(() =>
				failure ? on?.failure(failure) : first && on?.inbox(first),
			);
			return () => {
				on = undefined;
			};
		}),
		push: (inbox: InboxData) => on?.inbox(inbox),
	};
};

// A host whose daemon has nothing to show, and says why.
const failingHost = (failure: string, keys?: Keymap): InboxHost => ({
	follow: following(failure).follow,
	refresh: async () => {
		throw new Error(failure);
	},
	snooze: async () => {},
	wake: async () => {},
	close: async () => {},
	reopen: async () => {},
	open: () => {},
	warm: () => {},
	last: () => undefined,
	view: { get: () => undefined, set: () => {} },
	keys,
});

async function mount(
	data: InboxData,
	view?: View,
	keys?: Keymap,
	approving?: () => readonly PrKey[],
) {
	let current = data;
	let saved = view;
	const daemon = following();
	const push = async () => {
		daemon.push(current);
	};
	const host = {
		follow: vi.fn((on: Follower) => daemon.follow(on, current)),
		refresh: vi.fn(push),
		snooze: vi.fn(async (_pr: InboxPR, _input: unknown) => push()),
		wake: vi.fn(async (_pr: InboxPR) => push()),
		close: vi.fn(async (_pr: InboxPR) => push()),
		reopen: vi.fn(async (_pr: InboxPR) => push()),
		open: vi.fn((_pr: InboxPR) => {}),
		warm: vi.fn((_pr: InboxPR, _signal: AbortSignal) => {}),
		last: () => undefined,
		approving,
		view: {
			get: () => saved,
			set: (next: View) => {
				saved = next;
			},
		},
		keys,
	} satisfies InboxHost;
	const root = document.createElement("div");
	document.body.append(root);
	dispose = render(() => <Inbox host={host} />, root);
	await vi.waitFor(() =>
		expect(root.querySelector("[data-cursor]")).not.toBeNull(),
	);
	return {
		host,
		root,
		saved: () => saved,
		// The daemon's inbox after the next R or write.
		answer: (next: InboxData) => {
			current = next;
		},
		// The daemon pushes this now.
		push: async (next: InboxData) => {
			current = next;
			daemon.push(next);
			await settle();
		},
	};
}

const settle = async () => {
	for (let i = 0; i < 5; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		flush();
	}
};

// "3j", "<Enter>", "<C-d>": one keydown per key, to the window.
async function press(keys: string) {
	for (const [, named, char] of keys.matchAll(/<([^>]+)>|(.)/g)) {
		const ctrl = named?.startsWith("C-");
		const key = ctrl ? (named?.slice(2) ?? "") : (named ?? char ?? "");
		window.dispatchEvent(
			new KeyboardEvent("keydown", { key, ctrlKey: ctrl, bubbles: true }),
		);
		flush();
	}
	await settle();
}

// Types into the command line and presses a key there.
async function line(text: string, key = "Enter") {
	await settle();
	const input = document.querySelector<HTMLInputElement>(".gv-prompt");
	if (!input) throw new Error("no command line");
	input.value = text;
	input.dispatchEvent(new Event("input", { bubbles: true }));
	flush();
	input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
	await settle();
}

// Sets the command line's text, as typing does, and presses nothing.
async function type(text: string) {
	await settle();
	const input = document.querySelector<HTMLInputElement>(".gv-prompt");
	if (!input) throw new Error("no command line");
	input.value = text;
	input.dispatchEvent(new Event("input", { bubbles: true }));
	await settle();
}

// A key pressed in the command line, as it is.
async function inLine(key: string, init: KeyboardEventInit = {}) {
	const input = document.querySelector<HTMLInputElement>(".gv-prompt");
	if (!input) throw new Error("no command line");
	input.dispatchEvent(
		new KeyboardEvent("keydown", { key, bubbles: true, ...init }),
	);
	await settle();
}

const prompt = () =>
	document.querySelector<HTMLInputElement>(".gv-prompt")?.value;
const options = () =>
	[...document.querySelectorAll(".gv-inbox-wild .opt .w")].map(
		(el) => el.textContent,
	);
const highlighted = () =>
	document.querySelector(".gv-inbox-wild .opt.is-active .w")?.textContent;
const hint = () => document.querySelector(".gv-inbox-wild .hint")?.textContent;
const mode = () => document.querySelector(".gv-statusline-mode")?.textContent;
const status = () =>
	document.querySelector(".gv-statusline-slot")?.textContent ?? "";
const visual = () =>
	[...document.querySelectorAll("[data-visual]")].map((el) =>
		el.getAttribute("data-vim-key"),
	);

const at = () =>
	document.querySelector("[data-cursor]")?.getAttribute("data-vim-key");
const message = () =>
	document.querySelector(".gv-statusline-message")?.textContent;
const keys = () =>
	[...document.querySelectorAll("[data-vim-stop]")].map((el) =>
		el.getAttribute("data-vim-key"),
	);
const key = (p: InboxPR) => `pr:acme/${p.repo}#${p.number}`;
// The section whose row of p shows, with Snoozed unfolded.
const sectionOf = (p: InboxPR) =>
	document
		.querySelector(`[data-vim-stop="pr"][data-vim-key="${key(p)}"]`)
		?.getAttribute("data-section");
const OPEN: View = { folds: {}, filter: "" };

describe("moving", () => {
	it("starts on the first PR and moves with j, k and counts", async () => {
		await mount(base());
		expect(at()).toBe(key(a[0] as InboxPR));
		await press("j");
		expect(at()).toBe(key(a[1] as InboxPR));
		await press("3j");
		expect(at()).toBe(key(r[0] as InboxPR));
		await press("2k");
		expect(at()).toBe(key(a[2] as InboxPR));
	});

	it("goes to the first and last row with gg and G, to row n with nG", async () => {
		await mount(base());
		await press("gg");
		expect(at()).toBe("sec:attention");
		await press("G");
		expect(at()).toBe("sec:snoozed");
		await press("5G");
		expect(at()).toBe("sec:requested");
		await press("99G");
		expect(at()).toBe("sec:snoozed");
	});

	it("numbers rows from the cursor, which shows its own number", async () => {
		await mount(base());
		await press("2j");
		const rel = [...document.querySelectorAll("[data-vim-stop]")]
			.slice(0, 5)
			.map((el) => el.getAttribute("data-rel"));
		expect(rel).toEqual(["3", "2", "1", "4", "1"]);
	});

	it("moves ten rows with Ctrl-d and Ctrl-u", async () => {
		await mount(base());
		await press("<C-d>");
		expect(at()).toBe("sec:snoozed");
		await press("<C-u>");
		expect(at()).toBe("sec:attention");
	});

	it("jumps between sections with ]] and [[", async () => {
		await mount(base());
		await press("]]");
		expect(at()).toBe("sec:requested");
		await press("2]]");
		expect(at()).toBe("sec:approved");
		await press("[[");
		expect(at()).toBe("sec:author");
		await press("j");
		await press("j[[");
		expect(at()).toBe("sec:approved");
		await press("gg[[");
		expect(message()).toBe("No previous section");
	});

	it("jumps between PRs with new activity with ]u and [u", async () => {
		await mount(base());
		await press("]u");
		expect(at()).toBe(key(a[2] as InboxPR));
		await press("]u");
		expect(at()).toBe(key(r[1] as InboxPR));
		await press("]u");
		expect(message()).toBe("No more PRs with new activity");
		await press("2[u");
		expect(at()).toBe(key(a[0] as InboxPR));
	});
});

describe("folds", () => {
	it("za folds the cursor's section onto its heading, and unfolds it", async () => {
		const { saved } = await mount(base());
		await press("jza");
		expect(at()).toBe("sec:attention");
		expect(keys()).not.toContain(key(a[0] as InboxPR));
		expect(
			document.querySelector('[data-vim-key="sec:attention"]')?.textContent,
		).toContain("+");
		expect(saved()?.folds.attention).toBe(true);
		await press("za");
		expect(keys()).toContain(key(a[0] as InboxPR));
	});

	it("Ctrl-y folds and unfolds too, and ends a visual selection whose first row it hides", async () => {
		await mount(base());
		await press("<C-y>");
		expect(at()).toBe("sec:attention");
		expect(keys()).not.toContain(key(a[0] as InboxPR));
		await press("<C-y>");
		expect(keys()).toContain(key(a[0] as InboxPR));
		await press("jVj<C-y>");
		expect(keys()).not.toContain(key(a[0] as InboxPR));
		expect(mode()).toBe("NORMAL");
		expect(visual()).toEqual([]);
	});

	it("Enter and o on a heading fold it too", async () => {
		await mount(base());
		await press("gg<Enter>");
		expect(keys()).not.toContain(key(a[0] as InboxPR));
		await press("o");
		expect(keys()).toContain(key(a[0] as InboxPR));
	});

	it("zM folds every section, zR unfolds every one, Snoozed included", async () => {
		await mount(base());
		await press("4jzM");
		expect(keys()).toEqual([
			"sec:attention",
			"sec:requested",
			"sec:author",
			"sec:approved",
			"sec:snoozed",
		]);
		expect(at()).toBe("sec:requested");
		await press("zR");
		expect(keys()).toContain(key(snoozed));
	});

	it("gs shows the snoozed PRs with the cursor on the first, and hides them", async () => {
		await mount(base());
		expect(keys()).not.toContain(key(snoozed));
		await press("gs");
		expect(at()).toBe(key(snoozed));
		expect(
			document.querySelector(`[data-vim-key="${key(snoozed)}"] .sg`)
				?.textContent,
		).toBe("z");
		await press("gs");
		expect(at()).toBe("sec:snoozed");
		expect(keys()).not.toContain(key(snoozed));
	});

	it("shows an empty section with a count of 0 and nothing here", async () => {
		const { root } = await mount(base());
		const author = root.querySelector('[data-vim-key="sec:author"]');
		expect(author?.textContent).toContain("Waiting on author (0)");
		expect(author?.nextElementSibling?.textContent).toBe("nothing here");
	});
});

describe("a PR", () => {
	it("opens with Enter or o", async () => {
		const { host } = await mount(base());
		await press("<Enter>");
		expect(host.open).toHaveBeenLastCalledWith(a[0]);
		await press("jo");
		expect(host.open).toHaveBeenLastCalledWith(a[1]);
	});

	it("is prepared once the cursor rests on it, one at a time, and not when passed over", async () => {
		const { host } = await mount(base());
		const rest = () => new Promise((resolve) => setTimeout(resolve, 250));
		await rest();
		expect(host.warm.mock.calls.map(([pr]) => pr)).toEqual([a[0]]);
		await press("jj");
		await rest();
		const calls = host.warm.mock.calls;
		expect(calls.map(([pr]) => pr)).toEqual([a[0], a[2]]);
		expect(calls.map(([, signal]) => signal.aborted)).toEqual([true, false]);
		// Opening the PR keeps what was begun for it.
		await press("<Enter>");
		expect(host.open).toHaveBeenLastCalledWith(a[2]);
		expect(calls[1]?.[1].aborted).toBe(false);
	});

	it("shows its section's rule with K", async () => {
		await mount(base());
		await press("4jK");
		expect(message()).toBe(
			"Review requested: PRs by others where you are asked to review and have not reviewed since.",
		);
	});
});

describe("a GitHub stack", () => {
	// acme/auth's stack 7 of five PRs, one merged: #42 and #43 need
	// attention, #44 is in no section; acme/web's stack 9 is split across two.
	const stack = (
		number: number,
		position: number,
		size: number,
		merged = 0,
	) => ({
		number,
		position,
		size,
		merged,
	});
	const s42 = pr("auth", 42, { stack: stack(7, 2, 5, 1) });
	const s43 = pr("auth", 43, { stack: stack(7, 3, 5, 1) });
	const w1 = pr("web", 10, { stack: stack(9, 1, 3) });
	const w3 = pr("web", 12, { stack: stack(9, 3, 3) });
	const stacked = () =>
		inbox({
			attention: [a[0] as InboxPR, s42, s43],
			requested: [w1, r[0] as InboxPR],
			author: [w3],
		});
	const heading = (section: string, repo: string, number: number) =>
		`stk:${section}:acme/${repo}#${number}`;
	const text = (k: string) =>
		document
			.querySelector(`[data-vim-key="${k}"]`)
			?.textContent?.replace(/\s+/g, " ")
			.trim();

	it("shows its PRs in a section under one heading, the top of the stack first, each with its place", async () => {
		await mount(stacked(), OPEN);
		expect(keys()).toEqual([
			"sec:attention",
			key(a[0] as InboxPR),
			heading("attention", "auth", 7),
			key(s43),
			key(s42),
			"sec:requested",
			heading("requested", "web", 9),
			key(w1),
			key(r[0] as InboxPR),
			"sec:author",
			heading("author", "web", 9),
			key(w3),
			"sec:approved",
			"sec:snoozed",
		]);
		expect(text(heading("attention", "auth", 7))).toBe(
			"┌─ acme/auth · stack 5 · 1 merged",
		);
		expect(text(heading("requested", "web", 9))).toBe("┌─ acme/web · stack 3");
		const ref = (p: InboxPR) =>
			document
				.querySelector(`[data-vim-key="${key(p)}"] .rf`)
				?.textContent?.replace(/\s+/g, " ");
		expect(ref(s43)).toBe("├─ 3/5 #43");
		expect(ref(s42)).toBe("└─ 2/5 #42");
		expect(ref(w3)).toBe("└─ 3/3 #12");
	});

	it("opens its first PR with Enter on its heading, and moves on to it with j", async () => {
		const { host } = await mount(stacked(), OPEN);
		await press("j");
		expect(at()).toBe(heading("attention", "auth", 7));
		expect(
			document.querySelector(".gv-statusline-where")?.textContent,
		).toContain("acme/auth stack");
		await press("<Enter>");
		expect(host.open).toHaveBeenLastCalledWith(s43);
		await press("j");
		expect(at()).toBe(key(s43));
	});

	it("keeps the cursor on its heading across a read", async () => {
		const { push } = await mount(stacked(), OPEN);
		await press("j");
		await push(stacked());
		expect(at()).toBe(heading("attention", "auth", 7));
	});
});

describe("sections", () => {
	it("are the daemon's, with its names, and Snoozed", async () => {
		const mine = pr("api", 1, { group: "mine" });
		const { root } = await mount({
			...base(),
			groups: [
				{ id: "mine", name: "Mine", prs: [mine] },
				{ id: "review", name: "To review", description: "Asked.", prs: [] },
			],
		});
		const heads = [...root.querySelectorAll('[data-vim-stop="section"]')];
		expect(heads.map((h) => h.getAttribute("data-section"))).toEqual([
			"mine",
			"review",
			"snoozed",
		]);
		expect(heads.map((h) => h.querySelector(".h > span")?.textContent)).toEqual(
			["Mine", "To review", "Snoozed"],
		);
		await press("gg");
		await press("K");
		expect(message()).toBe("Mine");
		await press("]]K");
		expect(message()).toBe("To review: Asked.");
	});

	it("say why the daemon left the config file's sections out", async () => {
		await mount({
			...base(),
			configError: "config.json: inbox: sections: empty",
		});
		expect(document.querySelector(".gv-keys-error")?.textContent).toBe(
			"config.json: inbox: sections: empty×",
		);
	});
});

describe("refreshes", () => {
	it("keep the cursor on its PR, wherever the PR moved", async () => {
		const { answer, host } = await mount(base());
		await press("2j");
		expect(at()).toBe(key(a[2] as InboxPR));
		answer(
			inbox(
				{
					attention: [a[2], a[0], a[1]].flatMap((p) => (p ? [p] : [])),
					requested: r,
				},
				{ fetchedAt: "2026-12-03T14:01:00Z" },
			),
		);
		await press("R");
		expect(host.refresh).toHaveBeenCalledTimes(1);
		expect(message()).toMatch(/^Read GitHub at /);
		expect(keys()[1]).toBe(key(a[2] as InboxPR));
		expect(at()).toBe(key(a[2] as InboxPR));
	});

	it("update the rows in place: a read of new objects keeps every line's element", async () => {
		const { answer, root } = await mount(base());
		const before = [...root.querySelectorAll(".gv-inbox-buf > *")];
		const next: InboxData = structuredClone({
			...base(),
			fetchedAt: "2026-12-03T14:01:00Z",
		});
		const first = next.groups[0]?.prs[0];
		if (first) first.title = "Renamed";
		answer(next);
		await press("R");
		const after = [...root.querySelectorAll(".gv-inbox-buf > *")];
		expect(after).toHaveLength(before.length);
		expect(after.every((el, i) => el === before[i])).toBe(true);
		expect(root.querySelector(".ln.pr .ttl")?.textContent).toBe("Renamed");
	});

	it("put the cursor on the nearest row when its PR left", async () => {
		const { answer } = await mount(base());
		await press("j");
		answer(
			inbox(
				{
					attention: [a[0], a[2]].flatMap((p) => (p ? [p] : [])),
					requested: r,
				},
				{ fetchedAt: "2026-12-03T14:01:00Z" },
			),
		);
		await press("R");
		expect(at()).toBe(key(a[2] as InboxPR));
	});

	it("keep the folds and the filter", async () => {
		const { answer } = await mount(base());
		await press("]]za");
		await press("/");
		await line("api");
		answer(
			inbox(
				{ attention: a, requested: r },
				{ fetchedAt: "2026-12-03T14:01:00Z" },
			),
		);
		await press("R");
		expect(keys()).toEqual([
			"sec:attention",
			key(a[0] as InboxPR),
			key(a[1] as InboxPR),
			"sec:requested",
			"sec:author",
			"sec:approved",
			"sec:snoozed",
		]);
	});

	it("show an old read at once, say GitHub is read again, and take the new read the daemon pushes", async () => {
		const stale = inbox(
			{ attention: a, requested: r },
			{ fetchedAt: "2026-12-03T13:00:00Z", revalidating: true },
		);
		const { host, push, root } = await mount(stale);
		await press("j");
		expect(root.querySelector(".gv-inbox-reading")).not.toBeNull();
		await push(
			inbox(
				{
					attention: [a[2], a[0], a[1]].flatMap((p) => (p ? [p] : [])),
					requested: r,
				},
				{ fetchedAt: "2026-12-03T14:01:00Z" },
			),
		);
		expect(root.querySelector(".gv-inbox-reading")).toBeNull();
		expect(keys()[1]).toBe(key(a[2] as InboxPR));
		expect(at()).toBe(key(a[1] as InboxPR));
		expect(message()).not.toContain("Read GitHub");
		expect(host.refresh).not.toHaveBeenCalled();
		expect(host.follow).toHaveBeenCalledTimes(1);
	});

	it("show a failure with nothing to show in the buffer, one with a list quietly", async () => {
		const root = document.createElement("div");
		document.body.append(root);
		dispose = render(
			() => <Inbox host={failingHost("gh: not logged in")} />,
			root,
		);
		await vi.waitFor(() =>
			expect(root.querySelector(".is-error")).not.toBeNull(),
		);
		expect(root.querySelector(".is-error")?.textContent).toContain(
			"gh: not logged in",
		);
		dispose();
		const { root: shown } = await mount(
			inbox({ attention: a }, { failure: "rate limited", truncated: true }),
		);
		expect(shown.querySelector(".gv-inbox-failure")?.textContent).toBe(
			"GitHub: rate limited",
		);
		expect(shown.textContent).toContain(
			"some of your open pull requests are not shown",
		);
	});
});

describe("snoozing", () => {
	it("s opens :snooze; Enter snoozes until the time typed", async () => {
		const { answer, host } = await mount(base());
		await press("s");
		expect(document.querySelector<HTMLInputElement>(".gv-prompt")?.value).toBe(
			":snooze ",
		);
		expect(hint()).toBe("Snooze acme/api#1: ↑↓ Tab move, Enter picks");
		// The daemon's inbox after the write: the PR left its group with no
		// read after it.
		const [moved, ...rest] = a;
		answer(
			inbox(
				{ attention: rest, requested: r },
				{
					snoozed: [snoozed, { ...(moved as InboxPR), snooze: snoozed.snooze }],
				},
			),
		);
		const start = Date.now();
		await line(":snooze 3d");
		const sent = host.snooze.mock.calls[0]?.[1] as { until: string };
		expect(Math.abs(Date.parse(sent.until) - start - 3 * 864e5)).toBeLessThan(
			5000,
		);
		expect(message()).toMatch(/^Snoozed acme\/api#1 until .*\. u undoes it$/);
		expect(host.refresh).not.toHaveBeenCalled();
		expect(keys()).not.toContain(key(moved as InboxPR));
	});

	it("moves the PR at once, before the daemon answers, and keeps it there when it does", async () => {
		const { host, push } = await mount(base(), OPEN);
		let answered: () => void = () => {};
		host.snooze.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					answered = resolve;
				}),
		);
		await press(":");
		await line(":snooze activity");
		expect(sectionOf(a[0] as InboxPR)).toBe("snoozed");
		// A push from before the write keeps the move shown.
		await push(base());
		expect(sectionOf(a[0] as InboxPR)).toBe("snoozed");
		const [moved, ...rest] = a;
		await push(
			inbox(
				{ attention: rest, requested: r },
				{
					snoozed: [
						snoozed,
						{ ...(moved as InboxPR), snooze: { kind: "activity", at: "x" } },
					],
				},
			),
		);
		answered();
		await settle();
		expect(sectionOf(a[0] as InboxPR)).toBe("snoozed");
		expect(message()).toMatch(/^Snoozed acme\/api#1 until new activity/);
	});

	it("puts the PR back and says why when the daemon refuses", async () => {
		const { host } = await mount(base(), OPEN);
		let refuse: (err: Error) => void = () => {};
		host.snooze.mockImplementationOnce(
			() =>
				new Promise<void>((_, reject) => {
					refuse = reject;
				}),
		);
		await press("j:");
		await line(":snooze activity");
		expect(sectionOf(a[1] as InboxPR)).toBe("snoozed");
		refuse(new Error("acme/api#2 is not in the inbox"));
		await settle();
		expect(sectionOf(a[1] as InboxPR)).toBe("attention");
		expect(message()).toBe("acme/api#2 is not in the inbox");
		expect(at()).toBe(key(a[1] as InboxPR));
		await press("u");
		expect(message()).toBe("Nothing to undo");
	});

	it("lists the options to filter as you type; Tab, arrows, Ctrl-n and Ctrl-p move; Enter picks", async () => {
		const { host } = await mount(base());
		await press("s");
		expect(options()).toEqual(OPTIONS);
		expect(highlighted()).toBe("tomorrow");
		await type(":snooze day");
		expect(options()).toEqual([
			"later today",
			"monday",
			"tuesday",
			"wednesday",
			"thursday",
			"friday",
			"saturday",
			"sunday",
		]);
		expect(highlighted()).toBe("later today");
		await inLine("Tab");
		expect(prompt()).toBe(":snooze day");
		expect(highlighted()).toBe("monday");
		await inLine("ArrowDown");
		expect(highlighted()).toBe("tuesday");
		await inLine("n", { ctrlKey: true });
		expect(highlighted()).toBe("wednesday");
		await inLine("p", { ctrlKey: true });
		await inLine("ArrowUp");
		expect(highlighted()).toBe("monday");
		await inLine("Tab", { shiftKey: true });
		await inLine("Tab", { shiftKey: true });
		expect(highlighted()).toBe("sunday");
		await inLine("Enter");
		const until = host.snooze.mock.calls[0]?.[1] as { until: string };
		expect(new Date(until.until).getDay()).toBe(0);
		expect(new Date(until.until).getHours()).toBe(9);
		expect(document.querySelector(".gv-inbox-wild")).toBeNull();
	});

	it("puts a typed duration first with the time it ends, and snoozes until exactly then", async () => {
		const { host } = await mount(base());
		await press("s");
		await type(":snooze 2.5h");
		expect(options()).toEqual(["2.5h"]);
		const then = new Date(Date.now() + 2.5 * 36e5);
		expect(
			document.querySelector(".gv-inbox-wild .opt .at")?.textContent,
		).toMatch(/^→ (today|tomorrow) \d\d:\d\d$/);
		expect(highlighted()).toBe("2.5h");
		const start = Date.now();
		await inLine("Enter");
		const sent = host.snooze.mock.calls[0]?.[1] as { until: string };
		const ms = Date.parse(sent.until) - start;
		expect(Math.abs(ms - 2.5 * 36e5)).toBeLessThan(5000);
		expect(then.getMinutes()).toBe(new Date(sent.until).getMinutes());
		expect(message()).toMatch(/^Snoozed acme\/api#1 until .*\. u undoes it$/);
	});

	it("says why a refused duration is no snooze, and sends nothing", async () => {
		const { host } = await mount(base());
		await press("s");
		await type(":snooze 30s");
		expect(options()).toEqual([]);
		expect(
			document.querySelector(".gv-inbox-wild .hint.bad")?.textContent,
		).toBe("30s is under a minute; snooze for 1m or more");
		await inLine("Enter");
		expect(message()).toBe("30s is under a minute; snooze for 1m or more");
		await press(":");
		await line(":snooze -2h");
		expect(message()).toBe("-2h is in the past; snooze for 1m or more");
		expect(host.snooze).not.toHaveBeenCalled();
	});

	it("refuses what is not a time, and a PR snoozed already", async () => {
		const { host } = await mount(base());
		await press(":");
		await line(":snooze soon");
		expect(message()).toBe(
			"Not a time: soon. Try 2.5h, 3d, fri, fri 14:00, 16:30, tomorrow or activity",
		);
		await press("gs:");
		await line(":snooze 2h");
		expect(message()).toBe(
			"acme/docs#7 is already snoozed. :wake brings it back",
		);
		expect(host.snooze).not.toHaveBeenCalled();
	});

	it("snoozes until new activity", async () => {
		const { host } = await mount(base());
		await press(":");
		await line(":snooze activity");
		expect(host.snooze).toHaveBeenCalledWith(a[0], { kind: "activity" });
	});

	it("u after a snooze wakes the PR; u again snoozes it again", async () => {
		const { host } = await mount(base());
		await press(":");
		await line(":snooze activity");
		await press("u");
		expect(host.wake).toHaveBeenCalledWith(a[0]);
		expect(message()).toBe("Undone: acme/api#1 is back in the inbox");
		await press("u");
		expect(host.snooze).toHaveBeenCalledTimes(2);
		expect(host.snooze).toHaveBeenLastCalledWith(a[0], { kind: "activity" });
	});

	it("s on a snoozed PR wakes it; u snoozes it again as it was", async () => {
		const { host } = await mount(base());
		await press("gss");
		expect(host.wake).toHaveBeenCalledWith(snoozed);
		expect(message()).toBe("Woke acme/docs#7: back in Review requested");
		await press("u");
		expect(host.snooze).toHaveBeenCalledWith(snoozed, {
			kind: "time",
			until: later,
		});
	});

	it("u does nothing once the snooze it would give back has ended", async () => {
		const soon = pr("docs", 8, {
			snooze: {
				kind: "time",
				until: new Date(Date.now() + 100).toISOString(),
				at: "",
			},
		});
		const { host } = await mount(inbox({ attention: a }, { snoozed: [soon] }));
		await press("gs:");
		await line(":wake");
		expect(host.wake).toHaveBeenCalledWith(soon);
		await new Promise((resolve) => setTimeout(resolve, 150));
		await press("u");
		expect(message()).toBe(
			"Not undone: the snooze of acme/docs#8 would have ended already",
		);
		expect(host.snooze).not.toHaveBeenCalled();
	});

	it("says when there is nothing to undo", async () => {
		await mount(base());
		await press("u");
		expect(message()).toBe("Nothing to undo");
	});
});

describe("visual selection", () => {
	it("V and moves select PR rows, never headings; the status line counts them; Esc ends it", async () => {
		await mount(base());
		await press("V");
		expect(mode()).toBe("VISUAL");
		expect(visual()).toEqual([key(a[0] as InboxPR)]);
		expect(status()).toBe("1 PR selected");
		// Over the Review requested heading, which is not selected.
		await press("3j");
		expect(at()).toBe("sec:requested");
		expect(visual()).toEqual(a.map(key));
		expect(status()).toBe("3 PRs selected");
		await press("j");
		expect(visual()).toEqual([...a, r[0]].map((p) => key(p as InboxPR)));
		await press("]]");
		expect(status()).toBe("6 PRs selected");
		await press("gg");
		expect(visual()).toEqual([key(a[0] as InboxPR)]);
		await press("<Escape>");
		expect(mode()).toBe("NORMAL");
		expect(visual()).toEqual([]);
		expect(status()).toBe("");
	});

	it("keeps its rows across a refresh", async () => {
		const { answer } = await mount(base());
		await press("Vj");
		answer(base());
		await press("R");
		expect(visual()).toEqual([a[0], a[1]].map((p) => key(p as InboxPR)));
		expect(mode()).toBe("VISUAL");
	});

	it("s snoozes every selected PR with one :snooze; u wakes them all", async () => {
		const { host } = await mount(base());
		await press("Vj");
		await press("s");
		expect(hint()).toBe("Snooze 2 PRs: ↑↓ Tab move, Enter picks");
		await line(":snooze activity");
		expect(host.snooze.mock.calls).toEqual([
			[a[0], { kind: "activity" }],
			[a[1], { kind: "activity" }],
		]);
		expect(message()).toBe(
			"Snoozed 2 PRs until new activity: acme/api#1, acme/api#2. u undoes it",
		);
		expect(mode()).toBe("NORMAL");
		await press("u");
		expect(host.wake.mock.calls).toEqual([[a[0]], [a[1]]]);
		expect(message()).toBe("Undone: 2 PRs are back in the inbox");
		await press("u");
		expect(host.snooze).toHaveBeenCalledTimes(4);
		expect(message()).toBe("Undone: 2 PRs are snoozed again");
	});

	it("s leaves a PR snoozed already as it was, and wakes them when all are", async () => {
		const { host } = await mount(
			inbox({ attention: a }, { snoozed: [snoozed] }),
		);
		await press("gsG");
		// The last row is the snoozed PR; select up to the last PR above it,
		// over four headings.
		await press("V5k");
		await press("s");
		await line(":snooze activity");
		expect(host.snooze.mock.calls).toEqual([[a[2], { kind: "activity" }]]);
		expect(message()).toBe(
			"Snoozed acme/web#3 until new activity. 1 snoozed already, left as it was. u undoes it",
		);
		await press("GVs");
		expect(host.wake).toHaveBeenCalledWith(snoozed);
	});
});

describe("the palette", () => {
	const items = () =>
		[...document.querySelectorAll(".gv-palette-item")].map(
			(el) =>
				`${el.querySelector(".gv-palette-label")?.textContent} [${[...el.querySelectorAll("kbd")].map((k) => k.textContent).join(" ")}]`,
		);
	const search = async (text: string, key = "Enter") => {
		await settle();
		const input = document.querySelector<HTMLInputElement>(".gv-palette-input");
		if (!input) throw new Error("no palette");
		input.value = text;
		input.dispatchEvent(new Event("input", { bubbles: true }));
		flush();
		input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
		await settle();
	};

	it("opens with Ctrl-k and Meta-k and lists every inbox action with its key", async () => {
		await mount(base());
		await press("<C-k>");
		expect(document.querySelector(".gv-palette")).not.toBeNull();
		const listed = items();
		for (const want of [
			"Snooze: Snooze: opens :snooze with a list to filter as you type, or a time like 2.5h. On a snoozed PR: wake it [s]",
			"Commands: Wake the snoozed PR under the cursor, or the selected ones [:wake]",
			"PR: Close the PR on GitHub at once (also :close); u reopens it [dd]",
			"Snooze: Undo the last snooze, wake or close (a close is undone by reopening on GitHub) [u]",
			"PR: Open the PR; on a stack's heading, its first PR; on a section heading, fold it [Enter]",
			"PR: Yank the PR's link [y]",
			"Other: Read GitHub again now (also :refresh) [R]",
			"Filter: Filter as you type. Enter keeps it, Esc clears it [/]",
			"Fold: Fold or unfold the section [za]",
			"Snooze: Open or close the Snoozed section [gs]",
			"Other: Toggle this help [g?]",
			"Select: Select PRs from here: moves extend it; s, d and the palette act on them. Esc ends it [V]",
		])
			expect(listed).toContain(want);
		expect(listed.some((item) => item.includes("Command palette"))).toBe(false);
		await search("", "Escape");
		expect(document.querySelector(".gv-palette")).toBeNull();
		window.dispatchEvent(
			new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }),
		);
		await settle();
		expect(document.querySelector(".gv-palette")).not.toBeNull();
	});

	it("Snooze… opens the picker for the selection; Enter snoozes them all", async () => {
		const { host } = await mount(base());
		await press("Vj<C-k>");
		await search("snooze opens");
		expect(prompt()).toBe(":snooze ");
		expect(hint()).toBe("Snooze 2 PRs: ↑↓ Tab move, Enter picks");
		await line(":snooze 3d");
		expect(host.snooze).toHaveBeenCalledTimes(2);
	});

	it("Close… closes the selected PRs at once", async () => {
		const { host } = await mount(base());
		await press("Vj<C-k>");
		await search("close the pr");
		expect(host.close.mock.calls).toEqual([[a[0]], [a[1]]]);
	});

	it("runs a : command that takes no argument at once", async () => {
		const { host } = await mount(base());
		await press("gsj<C-k>");
		await search("commands wake");
		expect(host.wake).toHaveBeenCalledWith(snoozed);
	});
});

describe("closing", () => {
	const locked = pr("infra", 9, { viewerCanClose: false });

	it("dd closes the PR at once, which leaves the list; u reopens it, once", async () => {
		const { host, answer } = await mount(base());
		answer(inbox({ attention: a.slice(1), requested: r }));
		await press("dd");
		expect(document.querySelector(".gv-prompt")).toBeNull();
		expect(host.close).toHaveBeenCalledWith(a[0]);
		expect(message()).toBe("Closed acme/api#1 on GitHub · u reopens it");
		expect(keys()).not.toContain(key(a[0] as InboxPR));
		answer(base());
		await press("u");
		expect(host.reopen).toHaveBeenCalledWith(a[0]);
		expect(message()).toBe("Reopened acme/api#1 on GitHub.");
		expect(at()).toBe(key(a[0] as InboxPR));
		await press("u");
		expect(message()).toBe("Nothing to undo");
		expect(host.reopen).toHaveBeenCalledTimes(1);
		expect(host.close).toHaveBeenCalledTimes(1);
	});

	it("a close GitHub refuses after the daemon took it comes back, says why, and u leaves it be", async () => {
		const { host, answer, push } = await mount(base());
		answer(inbox({ attention: a.slice(1), requested: r }));
		await press("dd");
		expect(keys()).not.toContain(key(a[0] as InboxPR));
		await push({
			...base(),
			refused: [
				{ id: "c1", pr: (a[0] as InboxPR).key, kind: "close", error: "no" },
			],
		});
		expect(keys()).toContain(key(a[0] as InboxPR));
		expect(message()).toBe("Not closed: acme/api#1: no");
		await press("u");
		expect(message()).toBe("Nothing to undo");
		expect(host.reopen).not.toHaveBeenCalled();
	});

	it("does not say the refusals the daemon had before the page opened", async () => {
		await mount({
			...base(),
			refused: [
				{ id: "old", pr: (a[0] as InboxPR).key, kind: "close", error: "no" },
			],
		});
		expect(message()).not.toContain("Not closed");
	});

	it(":close closes the PR under the cursor too", async () => {
		const { host } = await mount(base());
		await press(":");
		await line(":close");
		expect(host.close).toHaveBeenCalledWith(a[0]);
	});

	it("refuses a PR GitHub does not let you close, with no write", async () => {
		const { host } = await mount(inbox({ attention: [locked, ...a] }));
		await press("dd");
		expect(message()).toBe("GitHub does not let you close acme/infra#9");
		expect(host.close).not.toHaveBeenCalled();
		await press("u");
		expect(message()).toBe("Nothing to undo");
	});

	it("d in visual mode closes the selected PRs the viewer may close, says what happened, and u reopens them as one", async () => {
		const { host } = await mount(inbox({ attention: [locked, ...a] }));
		await press("V2jd");
		expect(host.close.mock.calls).toEqual([[a[0]], [a[1]]]);
		expect(message()).toBe(
			"Closed 2, 1 not allowed: closed acme/api#1, acme/api#2; not allowed acme/infra#9 · u reopens them",
		);
		expect(mode()).toBe("NORMAL");
		await press("u");
		expect(host.reopen.mock.calls).toEqual([[a[0]], [a[1]]]);
		expect(message()).toBe("Reopened 2 PRs on GitHub: acme/api#1, acme/api#2.");
	});

	it("a close GitHub refuses is reported, the others still close, and u reopens only those", async () => {
		const { host } = await mount(base());
		host.close.mockImplementation(async (p: InboxPR) => {
			if (p.number === 2) throw new Error("GitHub refused: locked");
		});
		await press("V2jd");
		expect(host.close).toHaveBeenCalledTimes(3);
		expect(message()).toBe(
			"Closed 2, 1 failed: closed acme/api#1, acme/web#3; failed acme/api#2: GitHub refused: locked · u reopens them",
		);
		await press("u");
		expect(host.reopen.mock.calls).toEqual([[a[0]], [a[2]]]);
	});

	it("u undoes the last action whatever its kind: a snooze after a close", async () => {
		const { answer, host } = await mount(base());
		answer(inbox({ attention: a.slice(1), requested: r }));
		await press("dd");
		// The cursor is on the next PR once the closed one left.
		expect(at()).toBe(key(a[1] as InboxPR));
		await press(":");
		await line(":snooze activity");
		await press("u");
		expect(host.wake).toHaveBeenCalledWith(a[1]);
		expect(host.reopen).not.toHaveBeenCalled();
	});
});

describe("the filter", () => {
	it("filters as you type; Enter keeps it, Esc clears it", async () => {
		const { saved } = await mount(base());
		await press("/");
		await line("/web", "Tab");
		expect(keys()).toEqual([
			"sec:attention",
			key(a[2] as InboxPR),
			"sec:requested",
			key(r[0] as InboxPR),
			"sec:author",
			"sec:approved",
			"sec:snoozed",
		]);
		await line("/web");
		expect(saved()?.filter).toBe("web");
		expect(
			document.querySelector('[data-vim-key="sec:author"]')?.nextElementSibling
				?.textContent,
		).toBe("no matches for /web");
		await press("<Escape>");
		expect(message()).toBe("Filter cleared");
		expect(keys()).toContain(key(a[0] as InboxPR));
	});

	it("Esc on the line puts back the filter it had", async () => {
		await mount(base());
		await press("/");
		await line("/docs", "Tab");
		await line("/docs", "Escape");
		expect(keys()).toContain(key(a[0] as InboxPR));
	});

	it(":noh clears it", async () => {
		await mount(base(), { folds: {}, filter: "infra" });
		expect(keys()).not.toContain(key(a[0] as InboxPR));
		await press(":");
		await line(":noh");
		expect(keys()).toContain(key(a[0] as InboxPR));
	});
});

describe("the saved view", () => {
	it("brings back the cursor, the folds and the filter", async () => {
		await mount(base(), {
			cursor: { key: key(r[2] as InboxPR), index: 2 },
			folds: { attention: true },
			filter: "6",
		});
		expect(at()).toBe(key(r[2] as InboxPR));
		expect(keys()).toEqual([
			"sec:attention",
			"sec:requested",
			key(r[2] as InboxPR),
			"sec:author",
			"sec:approved",
			"sec:snoozed",
		]);
	});

	it("keeps the cursor's place when its PR left or moved while away, until a key", async () => {
		const [one, two, three] = a as [InboxPR, InboxPR, InboxPR];
		const { saved } = await mount(base());
		await press("j");
		expect(at()).toBe(key(two));
		const view = saved();
		dispose?.();
		await mount(inbox({ attention: [one, three], requested: r }), view);
		expect(at()).toBe(key(three));
		dispose?.();
		// GitHub is read again only once the user is back.
		const { push } = await mount(base(), view);
		expect(at()).toBe(key(two));
		await push(inbox({ attention: [two, one, three], requested: r }));
		expect(at()).toBe(key(three));
		// The row above it moving, or new ones, leave it on its PR.
		await push(inbox({ attention: [one, two, three], requested: r }));
		expect(at()).toBe(key(three));
		await push(
			inbox({ attention: [pr("api", 8), one, two, three], requested: r }),
		);
		expect(at()).toBe(key(three));
		await press("k");
		await push(inbox({ attention: [two, one, three], requested: r }));
		expect(at()).toBe(key(two));
	});
});

describe("the config file's keys", () => {
	const path = "/home/rin/.config/graphvim/config.json";
	const configure = (inbox: Record<string, string[]>) =>
		configureKeys({ inbox: BINDINGS }, [["inbox"]], {
			path,
			config: { keys: { inbox } },
		});
	const helpKeys = () =>
		[...document.querySelectorAll(".gv-help kbd")].map((el) => el.textContent);

	it("replace the defaults, and every text names the keys in use", async () => {
		const { answer } = await mount(
			base(),
			undefined,
			configure({
				"move.next": ["J"],
				"move.prev": [],
				"inbox.help": ["H"],
				"inbox.undo": ["U"],
				"inbox.cancel": ["q"],
			}),
		);
		expect(document.querySelector(".gv-keys-error")).toBeNull();
		expect(at()).toBe(key(a[0] as InboxPR));
		await press("J");
		expect(at()).toBe(key(a[1] as InboxPR));
		// The keys they replaced, and an unbound command's, do nothing.
		await press("jk");
		expect(at()).toBe(key(a[1] as InboxPR));
		await press("?");
		expect(document.querySelector(".gv-help")).toBeNull();
		await press("H");
		const listed = helpKeys();
		expect(listed).toEqual(expect.arrayContaining(["J", "H", "U", "q"]));
		for (const gone of ["j", "k", "?", "g?", "u", "Escape", "Ctrl-c"])
			expect(listed).not.toContain(gone);
		// A description naming its own key names the configured one.
		expect(
			[...document.querySelectorAll(".gv-help-row")]
				.find((row) => row.querySelector("kbd")?.textContent === "J")
				?.querySelector("dd")?.textContent,
		).toBe("Next row ({n}J)");
		await press("q");
		expect(document.querySelector(".gv-help")).toBeNull();
		answer(base());
		await press("s");
		await line(":snooze tomorrow");
		expect(message()).toMatch(/09:00\. U undoes it$/);
		await press("/");
		await line("/web");
		expect(message()).toBe("Filter: web. q clears it");
	});

	it("leave a text naming an unbound command's key without one", async () => {
		const failing = (keys: Keymap) => {
			const root = document.createElement("div");
			document.body.append(root);
			dispose?.();
			dispose = render(
				() => <Inbox host={failingHost("gh: not logged in", keys)} />,
				root,
			);
			return vi.waitFor(() => {
				const note = root.querySelector(".is-error")?.textContent;
				expect(note).toBeTruthy();
				return note;
			});
		};
		expect(await failing(configure({ "inbox.refresh": ["Ctrl-r"] }))).toBe(
			"Could not read your pull requests from GitHub: gh: not logged in Ctrl-r tries again.",
		);
		expect(await failing(configure({ "inbox.refresh": [] }))).toBe(
			"Could not read your pull requests from GitHub: gh: not logged in",
		);
	});

	it("are not used at all when one entry is wrong, and the page says why", async () => {
		const keys = configure({ "move.next": ["J"], "inbox.hlep": ["H"] });
		await mount(base(), undefined, keys);
		expect(document.querySelector(".gv-keys-error")?.textContent).toBe(
			`${path}: keys.inbox["inbox.hlep"]: not a command of inbox. Every key is the default.×`,
		);
		await press("J");
		expect(at()).toBe(key(a[0] as InboxPR));
		await press("j");
		expect(at()).toBe(key(a[1] as InboxPR));
		document.querySelector<HTMLButtonElement>(".gv-keys-error button")?.click();
		flush();
		expect(document.querySelector(".gv-keys-error")).toBeNull();
	});
});

describe("approving", () => {
	const mine = { kind: "user" as const, login: "rin" };

	it("takes a PR approved on its page out of its group at once, and back when the approval goes", async () => {
		const [approving, setApproving] = createSignal<PrKey[]>([]);
		await mount(base(), OPEN, undefined, approving);
		const approved = r[1] as InboxPR;
		expect(keys()).toContain(key(approved));
		setApproving([approved.key]);
		await settle();
		expect(keys()).not.toContain(key(approved));
		expect(keys()).toContain(key(r[0] as InboxPR));
		setApproving([]);
		await settle();
		expect(keys()).toContain(key(approved));
		// The cursor moves onto it again.
		await press("]]jj");
		expect(at()).toBe(key(approved));
	});

	it("leaves a PR the daemon's inbox shows approved where the daemon put it", async () => {
		const approved = pr("web", 8, {
			reviewers: [{ ...mine, state: "approved" }],
		});
		const [approving] = createSignal<PrKey[]>([approved.key]);
		await mount(
			inbox({ attention: a, approved: [approved] }),
			OPEN,
			undefined,
			approving,
		);
		expect(sectionOf(approved)).toBe("approved");
	});
});
