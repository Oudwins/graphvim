// Drives the Storybook build in headless Chrome with real key, mouse,
// clipboard and drag events, one line per check. Needs `pnpm build` in
// apps/storybook first; exits non-zero if a check fails.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, openPage, serve } from "./browser.mjs";

const root = join(import.meta.dirname, "../storybook-static");
const base = "http://127.0.0.1:6121";
const shots = join(tmpdir(), "graphvim-e2e");
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });

// A 1×1 PNG, and a file that is not an image, to paste and drop.
const png =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const pngFile = join(shots, "dot.png");
const textFile = join(shots, "notes.txt");
writeFileSync(pngFile, Buffer.from(png, "base64"));
writeFileSync(textFile, "not an image");

const checks = [];
const check = (name, run) => checks.push({ name, run });

const fail = (what, actual, expected) => {
	throw new Error(
		`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
	);
};
const eq = (actual, expected, what) => {
	if (JSON.stringify(actual) !== JSON.stringify(expected))
		fail(what, actual, expected);
};
const ok = (value, what) => {
	if (!value) fail(what, value, true);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let page;
const js = (expression) => page.evaluate(expression);
const q = (selector) => JSON.stringify(selector);
const text = (selector) =>
	js(`document.querySelector(${q(selector)})?.textContent ?? null`);
const count = (selector) =>
	js(`document.querySelectorAll(${q(selector)}).length`);
const exists = async (selector) => (await count(selector)) > 0;
const at = () =>
	js(
		`document.querySelector(".gv-main [data-cursor]")?.getAttribute("data-vim-key")`,
	);
const message = () => text(".gv-statusline-message");
const mode = () => text(".gv-statusline-mode");
const focused = () =>
	js(
		"document.activeElement.tagName.toLowerCase() + (document.activeElement.className ? '.' + document.activeElement.className.split(' ')[0] : '')",
	);
const activeTab = () => text(".gv-tabbar .is-active");
const clipboard = () => js("navigator.clipboard.readText()");
// Folds the user closed (the test file starts folded).
const testFile = "review/diff/src/server/limits.test.ts:h7";
const folded = () =>
	js(
		`[...document.querySelectorAll("[data-folded]")].map((el) => el.getAttribute("data-fold")).filter((key) => key !== ${q(testFile)})`,
	);
// The cursor's place among the visible stops.
const index = () =>
	js(`[...document.querySelectorAll(".gv-main .gv-tab:not([hidden]) [data-vim-stop]")]
		.filter((el) => el.getClientRects().length)
		.findIndex((el) => el.hasAttribute("data-cursor"))`);
const stopCount = () =>
	js(`[...document.querySelectorAll(".gv-main .gv-tab:not([hidden]) [data-vim-stop]")]
		.filter((el) => el.getClientRects().length).length`);
// The cursor row is between the top bar and the status line.
const inView = () =>
	js(`(() => {
		const r = document.querySelector(".gv-main [data-cursor]").getBoundingClientRect();
		const top = document.querySelector(".gv-top").getBoundingClientRect().bottom;
		const bottom = document.querySelector(".gv-statusline").getBoundingClientRect().top;
		return r.top >= top - 1 && r.bottom <= bottom + 1;
	})()`);
const editorValue = () =>
	js(`document.querySelector(".gv-editor textarea")?.value ?? null`);
// The fixture host's outbox sends a write to GitHub 150 ms after taking it.
const posted = async () => {
	await wait(400);
	await page.settle();
};
const threadHead = (id) => text(`[data-thread="${id}"] .gv-thread-head`);
const diffTab = async () => {
	await page.open("review--default");
	await page.keys("<M-2>");
};

// Movement

check("j and k move one stop; counts move that many", async () => {
	await diffTab();
	eq(await index(), 0, "start");
	await page.keys("5j");
	eq(await index(), 5, "5j right after opening the tab");
	await page.keys("j");
	eq(await index(), 6, "j");
	await page.keys("2k");
	eq(await index(), 4, "2k");
	await page.keys("<ArrowDown><ArrowDown><ArrowUp>");
	eq(await index(), 5, "arrows");
	await page.keys("12j");
	eq(await index(), 17, "12j");
	ok(await inView(), "cursor in view");
});

check("gg and G go to the first and last stop and scroll to them", async () => {
	await diffTab();
	await page.keys("G");
	eq(await index(), (await stopCount()) - 1, "G");
	ok(await inView(), "G in view");
	ok((await js("scrollY")) > 0, "scrolled down");
	await page.keys("gg");
	eq(await index(), 0, "gg");
	eq(await js("scrollY"), 0, "scrolled to top");
});

check("Ctrl-d and Ctrl-u move half a page; zz centres", async () => {
	await diffTab();
	await page.keys("<C-d>");
	eq(await index(), 10, "Ctrl-d");
	await page.keys("<C-d><C-d><C-d>");
	eq(await index(), 40, "3 Ctrl-d");
	ok(await inView(), "in view");
	await page.keys("<C-u>");
	eq(await index(), 30, "Ctrl-u");
	await js("scrollTo(0, 0)");
	await page.keys("zz");
	// The middle of what the sticky top bar leaves of the window.
	const middle = await js(`(() => {
		const r = document.querySelector(".gv-main [data-cursor]").getBoundingClientRect();
		const top = document.querySelector(".gv-top").getBoundingClientRect().bottom;
		return Math.abs(r.top + r.height / 2 - (top + innerHeight) / 2) < 30;
	})()`);
	ok(middle, "zz centres the cursor row");
});

check("the cursor row is marked and the gutter counts from it", async () => {
	await diffTab();
	await page.keys("4j");
	eq(await count(".gv-main [data-cursor]"), 1, "one cursor row");
	const rel =
		await js(`[...document.querySelectorAll(".gv-main .gv-tab:not([hidden]) [data-vim-stop]")]
		.filter((el) => el.getClientRects().length).slice(0, 8)
		.map((el) => el.getAttribute("data-rel"))`);
	eq(rel, ["4", "3", "2", "1", "0", "1", "2", "3"], "relative numbers");
	const style = await js(`(() => {
		const el = document.querySelector(".gv-main [data-cursor]");
		const before = getComputedStyle(el, "::before").content;
		return { bg: getComputedStyle(el).backgroundColor, before };
	})()`);
	ok(style.bg !== "rgba(0, 0, 0, 0)", "cursor row has a background");
});

check(
	"the cursor highlights a nested comment across the whole row",
	async () => {
		await diffTab();
		await page.click('[data-thread="t3"] li:last-child');
		const { data } = await page.send("Page.captureScreenshot", {
			format: "png",
		});
		const [gutter, middle, end, above] = await js(`(async () => {
			const row = document.querySelector(".gv-comment-body li[data-cursor]").getBoundingClientRect();
			const image = new Image();
			image.src = "data:image/png;base64,${data}";
			await image.decode();
			const ctx = new OffscreenCanvas(innerWidth, innerHeight).getContext("2d");
			ctx.drawImage(image, 0, 0, innerWidth, innerHeight);
			const pixel = (x, y = row.top + row.height / 2) => [...ctx.getImageData(x, y, 1, 1).data];
			const right = document.documentElement.clientWidth;
			return [pixel(2), pixel(right / 2), pixel(right - 2), pixel(2, row.top - 4)];
		})()`);
		// Chrome dithers fractional colour channels by one level.
		const highlighted = (pixel) =>
			pixel.every((channel, i) => Math.abs(channel - middle[i]) <= 1);
		ok(highlighted(gutter), "highlight through the line numbers");
		ok(highlighted(end), "highlight to the right edge");
		ok(!highlighted(above), "gutter changes on the cursor row");
	},
);

check(
	"]u [u ]c [c } { ]] [[ jump between hunks, threads, blocks and files",
	async () => {
		await diffTab();
		await page.keys("]u");
		eq(await at(), "review/diff/h1:head", "]u");
		await page.keys("]u");
		eq(await at(), "review/diff/h2:head", "]u again");
		await page.keys("[u");
		eq(await at(), "review/diff/h1:head", "[u");
		await page.keys("]c");
		eq(await at(), "review/diff/h2:5", "]c");
		await page.keys("]c");
		eq(await at(), "review/diff/h4:3", "]c again");
		await page.keys("[c");
		eq(await at(), "review/diff/h2:5", "[c");
		await page.keys("}");
		eq(await at(), "review/diff/h3:head", "}");
		await page.keys("{");
		eq(await at(), "review/diff/h2:head", "{");
		await page.keys("]]");
		eq(await at(), "review/diff/src/server/upload.ts:h3", "]]");
		await page.keys("[[");
		eq(await at(), "review/diff/src/server/limits.ts:h2", "[[");
		await page.keys("gg[u");
		eq(await message(), "No unreviewed hunk above", "[u at the top");
	},
);

check("/ and ? search; n and N repeat", async () => {
	await diffTab();
	await page.keys("/RateLimiter<Enter>");
	const first = await at();
	ok((await text(".gv-main [data-cursor]")).includes("RateLimiter"), "/ finds");
	await page.keys("n");
	const second = await at();
	ok(second !== first, "n moves on");
	ok((await text(".gv-main [data-cursor]")).includes("RateLimiter"), "n finds");
	await page.keys("N");
	eq(await at(), first, "N goes back");
	await page.keys("?RateLimiter<Enter>");
	ok((await at()) !== second, "? searches backward");
	await page.keys("/nothing-like-this<Enter>");
	eq(await message(), "Pattern not found: nothing-like-this", "no match");
});

check("V selects a range; Escape leaves visual mode", async () => {
	await diffTab();
	await page.keys("3jVjj");
	eq(await mode(), "VISUAL", "mode");
	eq(await count("[data-visual]"), 3, "selected rows");
	await page.keys("k");
	eq(await count("[data-visual]"), 2, "selection follows the cursor");
	await page.keys("<Escape>");
	eq(await mode(), "NORMAL", "mode after Escape");
	eq(await count("[data-visual]"), 0, "selection cleared");
	await page.keys("Vj");
	await page.keys("V");
	eq(await mode(), "NORMAL", "V again leaves");
});

// Tabs

check("⌘n and Ctrl-n pick a tab; gt, gT and {n}gt cycle", async () => {
	await page.open("review--tabs");
	eq(await activeTab(), "Overview", "start");
	await page.keys("<M-2>");
	eq(await activeTab(), "Review", "⌘2");
	await page.keys("<C-3>");
	eq(await activeTab(), "Risks", "Ctrl-3");
	await page.keys("<M-9>");
	eq(await activeTab(), "Risks", "⌘9 with three tabs");
	await page.keys("gt");
	eq(await activeTab(), "Overview", "gt wraps");
	await page.keys("gT");
	eq(await activeTab(), "Risks", "gT wraps");
	await page.keys("2gt");
	eq(await activeTab(), "Review", "2gt");
	await page.click(".gv-tabbar button:nth-child(1)");
	eq(await activeTab(), "Overview", "click");
	await page.keys("gt");
	eq(await activeTab(), "Review", "keys reach the page after a click");
});

check("each tab keeps its cursor", async () => {
	await page.open("review--tabs");
	await page.keys("4j");
	const overview = await at();
	await page.keys("<M-2>6j");
	const review = await at();
	await page.keys("<M-1>");
	eq(await at(), overview, "overview cursor");
	await page.keys("<M-2>");
	eq(await at(), review, "review cursor");
	ok(await inView(), "restored cursor in view");
});

check(
	"the tab, cursors, folds and reviewed marks survive a reload",
	async () => {
		await page.open("review--tabs");
		await page.keys("3j<M-2>]ux]]za");
		const cursor = await at();
		const before = await folded();
		await page.reload();
		eq(await activeTab(), "Review", "tab");
		eq(await at(), cursor, "cursor");
		eq(await folded(), before, "folds");
		eq(await text(".gv-statusline-right"), "1/7 reviewed", "reviewed");
		await page.keys("<M-1>");
		eq(await at(), "overview/intro:3", "the other tab's cursor");
	},
);

// Folds

check(
	"za, o and Enter fold files and hunks; the cursor goes to the head",
	async () => {
		await diffTab();
		await page.keys("j");
		eq(await at(), "review/diff/src/server/legacy.ts:h1", "on a file head");
		await page.keys("za");
		ok(
			(await folded()).includes("review/diff/src/server/legacy.ts:h1"),
			"file folded",
		);
		await page.keys("o");
		eq(await folded(), [], "o unfolds");
		await page.keys("j3j");
		await page.keys("<Enter>");
		eq(await folded(), ["review/diff/h1"], "Enter on a line folds its hunk");
		eq(await at(), "review/diff/h1:head", "cursor on the hunk head");
		await page.keys("za");
		eq(await folded(), [], "za unfolds");
	},
);

check("zM folds everything and zR unfolds everything", async () => {
	await diffTab();
	await page.keys("10j");
	await page.keys("zM");
	const all = await count("[data-fold]");
	eq(await count("[data-folded]"), all, "every fold folded");
	ok(await inView(), "cursor on a visible head");
	await page.keys("zR");
	eq(await count("[data-folded]"), 0, "nothing folded");
});

check("a click on a file or hunk head folds it", async () => {
	await diffTab();
	await page.click('[data-vim-key="review/diff/h2:head"]');
	eq(await at(), "review/diff/h2:head", "cursor on the clicked head");
	eq(await folded(), ["review/diff/h2"], "hunk folded");
	await page.click('[data-vim-key="review/diff/h2:head"]');
	eq(await folded(), [], "unfolded");
	await page.click('[data-vim-key="review/diff/src/server/upload.ts:h3"]');
	eq(await folded(), ["review/diff/src/server/upload.ts:h3"], "file folded");
});

check("za and a click on its head fold a section", async () => {
	await page.open("blocks-section--default");
	await page.keys("gg");
	eq(await at(), "story/limiter", "on the section head");
	const all = await stopCount();
	await page.keys("za");
	eq(await folded(), ["story/limiter"], "za folds the section");
	eq(await stopCount(), 1, "only its head shows");
	await page.keys("za");
	eq(await folded(), [], "za unfolds");
	eq(await stopCount(), all, "its blocks show again");
	await page.click('[data-vim-key="story/limiter/nested"]');
	eq(await at(), "story/limiter/nested", "cursor on the clicked head");
	eq(await folded(), ["story/limiter/nested"], "a click folds the nested one");
	await page.keys("zR");
	eq(await folded(), [], "zR unfolds it");
});

// Suggested comments

check(
	"suggested comments: ]d, Ctrl-y approves, dd denies, both only on one",
	async () => {
		await page.open("blocks-suggestions--inline");
		const suggestion = () =>
			js(
				`document.querySelector(".gv-main [data-cursor]")?.closest("[data-suggestion]")?.getAttribute("data-suggestion") ?? null`,
			);
		const state = (id) =>
			js(
				`document.querySelector('[data-suggestion="${id}"]')?.className.match(/is-(\\w+)/)?.[1] ?? null`,
			);
		await page.keys("gg]d");
		const first = await suggestion();
		ok(first, "]d goes to a suggestion");
		await page.keys("<C-y>");
		eq(await state(first), "approved", "Ctrl-y approves it");
		eq(await count(".gv-hunk.is-reviewed"), 0, "and marks no hunk reviewed");
		await page.keys("]d");
		const second = await suggestion();
		ok(second && second !== first, "]d skips the approved one");
		await page.keys("dd");
		eq(await state(second), "denied", "dd denies it");
		await page.keys("dd");
		eq(await state(second), "open", "dd again takes it back");
		await page.keys("kdd");
		eq(await suggestion(), null, "k leaves the suggestion");
		eq(await state(second), "open", "dd on the line leaves it be");
		await page.keys("<C-y>");
		eq(
			await count(".gv-hunk.is-reviewed"),
			1,
			"Ctrl-y on a line marks the hunk",
		);
		eq(await state(second), "open", "and leaves the suggestion be");
	},
);

check(
	"suggested comments: replies go to GitHub with it, or not at all",
	async () => {
		await page.open("blocks-suggestions--inline");
		const on = (id) => `[data-suggestion="${id}"]`;
		const sent = (body) =>
			js(
				`[...document.querySelectorAll(".gv-thread")].map((el) => el.textContent).filter((text) => text.includes(${q(body)})).length`,
			);
		for (const id of ["refund-undefined", "limiter-memory"]) {
			await page.click(`${on(id)} .gv-suggestion-body p`);
			await page.keys("r");
			await page.type(`also ${id}`);
			await page.keys("<M-Enter>");
			await wait(100);
			eq(
				(await text(`${on(id)} [data-reply] .gv-comment-body`))?.trim(),
				`also ${id}`,
				"r replies under it",
			);
		}
		await page.click(`${on("refund-undefined")} .gv-suggestion-body p`);
		await page.keys("dd");
		eq(
			await exists(`${on("refund-undefined")} [data-reply]`),
			false,
			"dd folds its replies too",
		);
		await page.keys(":send<Enter>");
		await posted();
		eq(await sent("also limiter-memory"), 1, "the reply is in the thread");
		eq(await sent("also refund-undefined"), 0, "the denied one's is not sent");
		ok(await exists(on("refund-undefined")), "the denied one stays");
	},
);

// Reviewed

check("x marks a hunk reviewed: mark, counters, fold, next hunk", async () => {
	await diffTab();
	await page.keys("]u");
	await page.keys("x");
	eq(
		await text('[data-vim-key="review/diff/h1:head"] .gv-mark'),
		"✓ reviewed",
		"mark",
	);
	eq(await text(".gv-diff-head"), "1/7 hunks reviewed", "diff head");
	eq(await text(".gv-statusline-right"), "1/7 reviewed", "status line");
	eq(await folded(), ["review/diff/h1"], "folded");
	eq(
		await js(
			`JSON.parse(localStorage.getItem("graphvim-story:review--default")).reviewed`,
		),
		{ h1: true },
		"stored by hunk id",
	);
	eq(await at(), "review/diff/h2:head", "on to the next hunk");
	await page.keys("kkx");
	eq(await text(".gv-statusline-right"), "0/7 reviewed", "x again unmarks");
	eq(await text(".gv-diff-head"), "0/7 hunks reviewed", "diff head again");
	await page.keys("gg");
	await page.keys("x");
	eq(await message(), "Not on a hunk", "x off a hunk");
});

check(
	"a hunk marked reviewed in another tab folds here, over an open editor: the cursor goes to its head, keys reach the page, the draft stays",
	async () => {
		await diffTab();
		await page.keys("]uj");
		eq(await at(), "review/diff/h1:0", "B's cursor inside h1");
		await page.keys("c");
		await page.type("half a thought");
		eq(await focused(), "textarea", "B typing in the editor");
		// Tab A, a second tab in the same browser, shares localStorage with this one (B).
		const other = await openPage(browser.cdp, base);
		try {
			await other.send("Page.navigate", {
				url: `${base}/iframe.html?id=review--default&viewMode=story&globals=theme:light`,
			});
			await other.waitFor(
				"document.querySelector('.gv-review [data-cursor]')",
				10000,
			);
			await other.settle();
			await other.keys("<M-2>gg]ux");
			eq(
				await other.evaluate(
					`document.querySelector('[data-vim-key="review/diff/h1:head"] .gv-mark')?.textContent`,
				),
				"✓ reviewed",
				"A marked h1",
			);
			eq(other.errors, [], "uncaught errors in A");
		} finally {
			await other.close();
		}
		await page.send("Page.bringToFront");
		await page.waitFor(
			`document.querySelector('[data-fold="review/diff/h1"]')?.hasAttribute("data-folded")`,
		);
		await page.settle();
		eq(await at(), "review/diff/h1:head", "B's cursor on the hunk head");
		ok((await focused()) !== "textarea", "B's hidden editor has no focus");
		eq(await mode(), "NORMAL", "B in normal mode");
		eq(await text(".gv-statusline-right"), "1/7 reviewed", "B's counter");
		const next = await js(`(() => {
			const shown = [...document.querySelectorAll(".gv-main .gv-tab:not([hidden]) [data-vim-stop]")]
				.filter((el) => el.getClientRects().length);
			const i = shown.findIndex((el) => el.hasAttribute("data-cursor"));
			return shown[i + 1]?.getAttribute("data-vim-key");
		})()`);
		ok(next && !next.startsWith("review/diff/h1:"), "a stop after the fold");
		await page.keys("j");
		eq(await at(), next, "j moves to the next visible stop");
		await page.keys("ko");
		eq(await editorValue(), "half a thought", "the draft, shown again");
		ok(
			await js(
				`!document.querySelector(".gv-editor textarea").closest("[hidden]")`,
			),
			"the editor shows with its row",
		);
	},
);

check(
	"a hunk marked reviewed is still reviewed after a reload: the daemon keeps it",
	async () => {
		await diffTab();
		await page.keys("]ux");
		eq(await text(".gv-statusline-right"), "1/7 reviewed", "marked");
		await page.reload();
		eq(
			await text('[data-vim-key="review/diff/h1:head"] .gv-mark'),
			"✓ reviewed",
			"mark after reload",
		);
		eq(await text(".gv-statusline-right"), "1/7 reviewed", "counter");
		eq(await folded(), ["review/diff/h1"], "folded");
		eq(
			await js(`(() => {
				const { generation, reviewed } = JSON.parse(localStorage.getItem("graphvim-story:review--default"));
				return { generation, reviewed };
			})()`),
			{ generation: "g1", reviewed: { h1: true } },
			"on the daemon, for the generation",
		);
	},
);

check(
	"two pages on one PR stay in sync: a mark made in either shows in the other",
	async () => {
		await diffTab();
		const other = await openPage(browser.cdp, base);
		const mark = (hunk) =>
			`document.querySelector('[data-vim-key="review/diff/${hunk}:head"] .gv-mark')?.textContent`;
		const status = `document.querySelector(".gv-statusline-right")?.textContent`;
		try {
			await other.send("Page.navigate", {
				url: `${base}/iframe.html?id=review--default&viewMode=story&globals=theme:light`,
			});
			await other.waitFor(
				"document.querySelector('.gv-review [data-cursor]')",
				10000,
			);
			await other.settle();
			await other.keys("<M-2>");
			// B marks h1; A, open all along, shows it.
			await page.send("Page.bringToFront");
			await page.keys("]ux");
			eq(await text(".gv-statusline-right"), "1/7 reviewed", "B marked h1");
			await other.send("Page.bringToFront");
			await other.waitFor(`${mark("h1")} === "✓ reviewed"`);
			eq(await other.evaluate(status), "1/7 reviewed", "A's counter");
			// A marks the next one; B shows it.
			await other.keys("gg]ux");
			eq(await other.evaluate(mark("h2")), "✓ reviewed", "A marked h2");
			await page.send("Page.bringToFront");
			await page.waitFor(`${mark("h2")} === "✓ reviewed"`);
			eq(await text(".gv-statusline-right"), "2/7 reviewed", "B's counter");
			eq(other.errors, [], "uncaught errors in A");
		} finally {
			await other.close();
		}
	},
);

check("files without hunks are listed after the hunks", async () => {
	await page.open("blocks-diff--files-without-hunks");
	eq(
		await js(
			`[...document.querySelectorAll(".gv-file-head")].map((el) => el.textContent)`,
		),
		[
			"src/server/quota.ts → src/server/limits.tsrenamed+18 −3",
			"assets/logo.pngbinaryno text changes",
			"src/paths.ts → src/server/paths.tsrenamedno text changes",
			"uploads/.keepaddedno text changes",
		],
		"file rows",
	);
	await page.keys("gg]]]]]]]]");
	eq(await at(), "story/diff/uploads/.keep", "]] reaches the last one");
	await page.keys("[[");
	eq(await at(), "story/diff/src/server/paths.ts", "[[ the one before");
	eq(await text(".gv-diff-head"), "0/1 hunks reviewed", "diff head");
});

check("a file whose type changed is one file with both hunks", async () => {
	await page.open("blocks-diff--type-changed");
	eq(
		await js(
			`[...document.querySelectorAll(".gv-file-head")].map((el) => el.textContent)`,
		),
		["config/current.jsontype changed120000 → 100644+3 −1"],
		"file row",
	);
	eq(await count(".gv-hunk-head"), 2, "both hunks");
	eq(
		await js(
			`[...document.querySelectorAll(".gv-line")].map((el) => [el.dataset.line, el.querySelector(".gv-code").textContent, el.querySelector(".gv-no-newline")?.textContent ?? ""])`,
		),
		[
			["1", "prod.json", "\\ No newline at end of file"],
			["1", "{", ""],
			["2", '  "uploadsPerMinute": 10', ""],
			["3", "}", ""],
		],
		"the marker sits on the link's line, which keeps its number",
	);
	eq(
		await js(
			`(() => { const a = document.querySelector(".gv-line .gv-code").getBoundingClientRect(); const b = document.querySelector(".gv-no-newline").getBoundingClientRect(); return Math.abs(a.top - b.top) < 1; })()`,
		),
		true,
		"the marker is on the same visual row as the code",
	);
});

check("a file whose mode changed shows both modes", async () => {
	await page.open("blocks-diff--mode-changed");
	eq(
		await js(
			`[...document.querySelectorAll(".gv-file-head")].map((el) => el.textContent)`,
		),
		["scripts/deploy.sh100644 → 100755no text changes"],
		"file row",
	);
});

// Comments

check(
	"c opens an editor on the line; keys type into it, not the page",
	async () => {
		await diffTab();
		await page.keys("]u3j");
		const line = await at();
		await page.keys("c");
		eq(
			await text(".gv-editor-title"),
			"Comment on src/server/legacy.ts:3",
			"title",
		);
		eq(await focused(), "textarea", "focus");
		await page.keys("jjkG:x");
		eq(await editorValue(), "jjkG:x", "typed text");
		eq(await at(), line, "cursor did not move");
		eq(await mode(), "NORMAL", "no prompt opened");
	},
);

check(
	"Escape closes the editor, keeps the draft and gives keys back",
	async () => {
		await diffTab();
		await page.keys("]u3jc");
		await page.type("draft text");
		await page.keys("<Escape>");
		ok(!(await exists(".gv-editor")), "closed");
		eq(await focused(), "body.sb-main-fullscreen", "focus back on the page");
		await page.keys("j");
		eq(await at(), "review/diff/h1:3", "j moves again");
		await page.keys("kc");
		eq(await editorValue(), "draft text", "draft restored");
	},
);

check("a new document keeps the open editor's text", async () => {
	await diffTab();
	await page.keys("]u3jc");
	await page.type("half a thought");
	await js(`document.querySelector(".gv-editor textarea").dataset.seen = ""`);
	await js(`window.dispatchEvent(new Event("graphvim-story:doc"))`);
	await page.settle();
	ok(await exists(".gv-editor textarea"), "editor open");
	ok(!(await exists(".gv-editor textarea[data-seen]")), "editor re-rendered");
	eq(await editorValue(), "half a thought", "text kept");
});

check("a new document leaves focus where it was: editor or page", async () => {
	await diffTab();
	await page.keys("]u3jc");
	await page.type("half a thought");
	await js(`window.dispatchEvent(new Event("graphvim-story:doc"))`);
	await page.settle();
	eq(await focused(), "textarea", "the editor keeps focus");
	await page.click('[data-vim-key="review/diff/h2:7"]');
	eq(await focused(), "body.sb-main-fullscreen", "focus on the page");
	await js(`window.dispatchEvent(new Event("graphvim-story:doc"))`);
	await page.settle();
	eq(await focused(), "body.sb-main-fullscreen", "focus still on the page");
	await page.keys("j");
	eq(await at(), "review/diff/h2:8", "j moves the cursor");
	eq(await editorValue(), "half a thought", "draft not typed into");
});

check("punctuation typed as key events reaches a comment intact", async () => {
	await diffTab();
	await page.keys("]u3jc");
	const sentence = `Fine: [a] {b} 3 > 2 < 4, /d? "e" 'f' x-y=z_w+1 (2) ~3; ship it.`;
	await page.keys(sentence);
	eq(await editorValue(), sentence, "typed text");
});

const underLine = (key) =>
	js(
		`document.querySelector('[data-vim-key=${JSON.stringify(key)}]').nextElementSibling?.textContent ?? ""`,
	);

check("⌘↵ adds the comment as a pending thread under the line", async () => {
	await diffTab();
	const threads = await count(".gv-thread");
	await page.keys("]u3jc");
	await page.type("new comment");
	await page.keys("<M-Enter>");
	await page.settle();
	// At once, before GitHub has it: the comment, being sent.
	eq(await count(".gv-thread"), threads + 1, "one more thread at once");
	let under = await underLine("review/diff/h1:2");
	ok(
		under.includes("new comment") && under.includes("sending"),
		`shown as sending at once: ${under}`,
	);
	eq(await text(".gv-sending"), "1 sending", "the header counts it");
	await posted();
	ok(!(await exists(".gv-editor")), "editor closed");
	eq(await count(".gv-thread"), threads + 1, "one more thread");
	under = await underLine("review/diff/h1:2");
	ok(
		under.includes("new comment") &&
			under.includes("pending") &&
			!under.includes("sending"),
		"thread under the line, in the pending review",
	);
	ok(!(await exists(".gv-sending")), "nothing left to send");
	eq(await focused(), "body.sb-main-fullscreen", "focus back on the page");
	await page.keys("j");
	eq(await at(), "review/diff/h1:2/thread-2", "j moves into the thread");
});

check("a visual range comments on lines a-b, and only on lines", async () => {
	await diffTab();
	await page.keys("]u]ujVjjc");
	eq(
		await text(".gv-editor-title"),
		"Comment on src/server/limits.ts:1-3",
		"range title",
	);
	await page.keys("<Escape>]u]u6jV]uj");
	await page.keys("c");
	eq(await message(), "Comments go on diff lines", "across a hunk head");
	await page.keys("<Escape>gg");
	await page.keys("c");
	eq(await message(), "Comments go on diff lines", "on a head");
});

check("r replies to the thread on the line (Ctrl-↵ submits)", async () => {
	await diffTab();
	await page.keys("]c");
	eq(await threadHead("t2"), "bob · 2 comments", "before");
	await page.keys("r");
	eq(await text(".gv-editor-title"), "Reply to bob", "title");
	eq(await focused(), "textarea", "focus");
	await page.type("agreed");
	await page.keys("<C-Enter>");
	await posted();
	eq(await threadHead("t2"), "bob · 3 comments", "after");
	await page.keys("gg");
	await page.keys("r");
	eq(await message(), "No thread on this line", "r off a thread");
});

check(
	":resolve toggles the thread; :delete removes your pending comment",
	async () => {
		await diffTab();
		await page.keys("]c:resolve<Enter>");
		await posted();
		eq(await threadHead("t2"), "bob · 2 comments · resolved", "resolved");
		await page.keys(":resolve<Enter>");
		await posted();
		eq(await threadHead("t2"), "bob · 2 comments", "unresolved");
		await page.keys(":delete<Enter>");
		await posted();
		eq(await threadHead("t2"), "bob · 1 comment", "pending comment deleted");
		await page.keys(":delete<Enter>");
		eq(
			await message(),
			"No pending comment of yours on this line",
			"nothing left to delete",
		);
	},
);

check(
	"a prefix runs no command: :a, :s, :r, :d and the like write nothing",
	async () => {
		await diffTab();
		await page.keys("]c");
		const reviewers = await text(".gv-reviewers");
		const pending = await text(".gv-pending");
		for (const [name, candidates] of [
			["a", "approve"],
			["ap", "approve"],
			["s", "submit, send"],
			["sub", "submit"],
			["se", "send"],
			["r", "resolve"],
			["res", "resolve"],
			["d", "delete, download"],
			["del", "delete"],
		]) {
			await page.keys(`:${name}<Enter>`);
			await posted();
			eq(await message(), `Not a command: ${name} (${candidates})`, name);
			eq(await threadHead("t2"), "bob · 2 comments", `:${name}: no thread`);
			eq(await text(".gv-reviewers"), reviewers, `:${name}: no review`);
			eq(await text(".gv-pending"), pending, `:${name}: still pending`);
		}
	},
);

check(
	"a palette row that writes opens the command line; Enter there runs it",
	async () => {
		await diffTab();
		await page.keys("]c<M-k>");
		await page.type("delete");
		await page.keys("<Enter>");
		eq(
			await js(`document.querySelector(".gv-prompt")?.value`),
			":delete",
			"the full name, waiting for Enter",
		);
		await posted();
		eq(await threadHead("t2"), "bob · 2 comments", "nothing deleted yet");
		await page.keys("<Enter>");
		await posted();
		eq(await threadHead("t2"), "bob · 1 comment", "deleted on Enter");
		await page.keys("<M-k>");
		await page.type("resolve");
		await page.keys("<Enter>");
		eq(
			await js(`document.querySelector(".gv-prompt")?.value`),
			":resolve",
			"resolve waits for Enter too",
		);
		await page.keys("<Escape>");
		await posted();
		eq(await threadHead("t2"), "bob · 1 comment", "Escape resolves nothing");
	},
);

check("t and a click on its head collapse and expand a thread", async () => {
	await diffTab();
	await page.keys("]ct");
	ok(await exists('[data-thread="t2"].is-collapsed'), "t collapses");
	await page.keys("t");
	ok(!(await exists('[data-thread="t2"].is-collapsed')), "t expands");
	await page.click('[data-thread="t2"] .gv-thread-head');
	ok(await exists('[data-thread="t2"].is-collapsed'), "click collapses");
});

check("C opens the floating editor and posts to the PR", async () => {
	await diffTab();
	await page.keys("C");
	eq(
		await text(".gv-editor.is-floating .gv-editor-title"),
		"Comment on #482",
		"floating",
	);
	eq(await focused(), "textarea", "focus");
	await page.type("general");
	await page.keys("<M-Enter>");
	await posted();
	eq(await message(), "Comment queued for the PR", "queued");
	ok(!(await exists(".gv-editor")), "closed");
	eq(await focused(), "body.sb-main-fullscreen", "focus back on the page");
});

check(
	"a comment GitHub refuses shows at once, then rolls back with GitHub's message",
	async () => {
		await page.open("review--refused");
		await page.keys("<M-2>");
		const threads = await count(".gv-thread");
		await page.keys("]u3jc");
		await page.type("refused comment");
		await page.keys("<M-Enter>");
		await page.settle();
		eq(await count(".gv-thread"), threads + 1, "shown at once");
		ok((await underLine("review/diff/h1:2")).includes("sending"), "as sending");
		await posted();
		eq(await count(".gv-thread"), threads, "rolled back");
		eq(
			await text(".gv-write-failed span"),
			"Could not comment on src/server/legacy.ts:3: Pull request review thread line must be part of the diff",
			"GitHub's message",
		);
		await page.click(".gv-write-failed button:first-of-type");
		await page.settle();
		eq(await count(".gv-thread"), threads + 1, "Retry shows it again");
		ok(!(await exists(".gv-write-failed")), "no failure while it is sent");
		await posted();
		ok(await exists(".gv-write-failed"), "refused again");
		await page.click(".gv-write-failed button:last-of-type");
		await page.settle();
		ok(!(await exists(".gv-write-failed")), "Dismiss drops it");
		eq(await count(".gv-thread"), threads, "and the comment");
		await page.keys("]c:resolve<Enter>");
		await page.settle();
		eq(
			await threadHead("t2"),
			"bob · 2 comments · resolved",
			"resolved at once",
		);
		await posted();
		eq(await threadHead("t2"), "bob · 2 comments", "unresolved again");
		ok(
			(await text(".gv-write-failed span")).startsWith(
				"Could not resolve the thread: ",
			),
			"says what failed",
		);
	},
);

check("a pasted image goes in as markdown", async () => {
	await diffTab();
	await page.keys("]u3jc");
	await js(`(async () => {
		const blob = await (await fetch("data:image/png;base64,${png}")).blob();
		await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
	})()`);
	await page.paste();
	await wait(200);
	ok(
		/^!\[image\.png\]\(data:image\/png;base64,/.test(await editorValue()),
		"markdown image",
	);
});

check(
	"a dropped image goes in as markdown; a dropped non-image is refused",
	async () => {
		await diffTab();
		await page.keys("]u3jc");
		await page.drop(".gv-editor textarea", pngFile);
		await wait(200);
		ok(
			(await editorValue()).startsWith("![dot.png](data:image/png;base64,"),
			"markdown image",
		);
		const before = await editorValue();
		await page.drop(".gv-editor textarea", textFile);
		await wait(200);
		eq(await text(".gv-editor-note"), "Only images can be attached", "note");
		eq(await editorValue(), before, "text unchanged");
		ok(
			(await js("location.href")).includes("iframe.html"),
			"page did not navigate",
		);
	},
);

// Yank

check("y yanks a diff line as path:line and a range as path:a-b", async () => {
	await diffTab();
	await page.keys("]u3jy");
	eq(await clipboard(), "src/server/legacy.ts:3", "one line");
	eq(await message(), "Yanked src/server/legacy.ts:3", "message");
	await page.keys("Vjjy");
	eq(await clipboard(), "src/server/legacy.ts:3-5", "range");
	eq(await mode(), "NORMAL", "visual cleared");
});

check("y yanks text rows as their text", async () => {
	await page.open("review--default");
	await page.keys("y");
	eq(
		await clipboard(),
		"Replaces the plan quota check with a token bucket per user.",
		"one row",
	);
	await page.keys("Vjy");
	eq(
		await clipboard(),
		"Replaces the plan quota check with a token bucket per user.\nWhy",
		"two rows",
	);
	eq(await message(), "Yanked 2 lines", "message");
	// A hunk head under its file's head shows the hunk's header, not the path.
	await page.keys("<M-2>]uVjy");
	eq(
		await clipboard(),
		"@@ -1,6 +0,0 @@\n// Deprecated: use upload.ts.",
		"head and line",
	);
});

// Overlays

check(": opens the command line; Tab completes; Escape closes", async () => {
	await diffTab();
	await page.keys(":");
	eq(await focused(), "input.gv-prompt", "focus");
	eq(await mode(), "PROMPT", "mode");
	await page.keys("su<Tab>");
	eq(
		await js(`document.querySelector(".gv-prompt").value`),
		":submit ",
		"completed",
	);
	eq(await focused(), "input.gv-prompt", "Tab keeps focus");
	await page.keys("<Escape>");
	ok(!(await exists(".gv-prompt")), "closed");
	eq(await mode(), "NORMAL", "mode after");
	await page.keys("j");
	eq(await index(), 1, "keys reach the page again");
});

check(
	"the command line reports errors and closes on Backspace or a click",
	async () => {
		await diffTab();
		await page.keys(":bogus<Enter>");
		eq(await message(), "Not a command: bogus", "unknown");
		await page.keys(":submit nope<Enter>");
		eq(
			await message(),
			"Usage: :submit [comment|approve|changes] [body]",
			"usage",
		);
		await page.keys(":<Backspace>");
		ok(!(await exists(".gv-prompt")), "Backspace on an empty line closes");
		await page.keys(":");
		await page.click('[data-vim-key="review/diff/h1:2"]');
		ok(!(await exists(".gv-prompt")), "a click elsewhere closes");
		eq(await mode(), "NORMAL", "mode");
		await page.keys("j");
		eq(await at(), "review/diff/h1:3", "keys reach the page again");
	},
);

check(
	"⌘K and Ctrl-K open the palette; typing filters, Enter runs, Escape closes",
	async () => {
		await diffTab();
		await page.keys("<M-k>");
		eq(await focused(), "input.gv-palette-input", "focus");
		await page.type("unfold everything");
		eq(await count(".gv-palette-item"), 1, "filtered");
		await page.keys("zM");
		await page.keys("<Escape>");
		ok(!(await exists(".gv-palette")), "Escape closes");
		eq(await folded(), [], "keys typed in the palette did not reach the page");
		await page.keys("zM<C-k>");
		eq(await focused(), "input.gv-palette-input", "focus when opened again");
		await page.type("unfold everything");
		await page.keys("<Enter>");
		ok(!(await exists(".gv-palette")), "closed after running");
		eq(await folded(), [], "ran zR");
		await page.keys("<M-k>");
		await page.type("submit");
		await page.keys("<Enter>");
		eq(
			await js(`document.querySelector(".gv-prompt")?.value`),
			":submit ",
			"opens the prompt for arguments",
		);
	},
);

// Times from the key press to the first frame showing the tab named `name`
// with the cursor on one of its rows.
const switchTab = async (keys, name) => {
	await js(`(() => {
		window.__tab = new Promise((resolve) => {
			addEventListener("keydown", () => {
				const t0 = performance.now();
				const frame = () => requestAnimationFrame(() => {
					const active = document.querySelector(".gv-tabbar .is-active")?.textContent ?? "";
					const row = document.querySelector(".gv-main .gv-tab:not([hidden]) [data-cursor]")?.getAttribute("data-vim-key")?.startsWith(${q(`${name.toLowerCase()}/`)});
					if (active.includes(${q(name)}) && row) resolve(Math.round(performance.now() - t0));
					else frame();
				});
				frame();
			}, { once: true, capture: true });
		});
	})()`);
	await page.keys(keys);
	return js("window.__tab");
};

check(
	"switching to a large tab paints in time, the first visit and later ones",
	async () => {
		await page.open("review--heavy");
		// The page renders the other tabs half a second after it settles.
		await wait(1500);
		const first = await switchTab("<M-2>", "Review");
		await page.keys("40j");
		const cursor = await at();
		const scrolled = await js("scrollY");
		await wait(300);
		const back = await switchTab("<M-1>", "Description");
		await wait(300);
		const again = await switchTab("gt", "Review");
		await page.settle();
		ok(
			first < 100 && back < 100 && again < 100,
			`first ${first} ms, back ${back} ms, again ${again} ms`,
		);
		eq(await at(), cursor, "the cursor kept");
		eq(await js("scrollY"), scrolled, "the scroll kept");
		ok(scrolled > 0, "scrolled");
	},
);

check("gi goes to the inbox; gg, gt and g? still do theirs", async () => {
	await diffTab();
	await page.keys("5jgg");
	eq(await index(), 0, "gg");
	const tab = await activeTab();
	await page.keys("gt");
	ok((await activeTab()) !== tab, "gt");
	await page.keys("gT");
	eq(await activeTab(), tab, "gT");
	ok(!(await js("'home' in document.documentElement.dataset")), "not yet");
	await page.keys("gi");
	ok(await js("'home' in document.documentElement.dataset"), "gi");
});

check("g? lists every binding and ex command; Escape closes", async () => {
	await diffTab();
	await page.keys("g?");
	ok(await exists(".gv-help"), "open");
	const listed = new Set(
		await js(
			`[...document.querySelectorAll(".gv-help kbd")].map((el) => el.textContent)`,
		),
	);
	const expected = [
		..."j k h l gg G zz V / ? n N : ]u [u ]c [c } { ]] [[ gt gT za o zM zR x y c r C t gd gp gq g? gi + - = 0".split(
			" ",
		),
		..."ArrowDown ArrowUp ArrowLeft ArrowRight Enter Escape Ctrl-c Ctrl-d Ctrl-u Ctrl-o Meta-k Ctrl-k".split(
			" ",
		),
		...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`Meta-${n}`, `Ctrl-${n}`]),
		":resolve",
		":delete",
		":submit [comment|approve|changes] [body]",
		":approve [body]",
		":download",
	];
	const missing = expected.filter((key) => !listed.has(key));
	eq(missing, [], "missing from help");
	await page.keys("<Escape>");
	ok(!(await exists(".gv-help")), "Escape closes");
	await page.keys("g?");
	await page.click(".gv-help-head button");
	ok(!(await exists(".gv-help")), "Close button closes");
});

check(
	"Escape closes the palette first, then help, then visual mode",
	async () => {
		await diffTab();
		await page.keys("Vjg?");
		await page.keys("<M-k>");
		ok(
			(await exists(".gv-help")) && (await exists(".gv-palette")),
			"both open",
		);
		await page.keys("<Escape>");
		ok(
			!(await exists(".gv-palette")) && (await exists(".gv-help")),
			"palette first",
		);
		await page.keys("<Escape>");
		ok(!(await exists(".gv-help")), "then help");
		eq(await mode(), "VISUAL", "still visual");
		await page.keys("<Escape>");
		eq(await mode(), "NORMAL", "then visual");
	},
);

// Graphs

check(
	"a tab that starts with a graph has its cursor on the first node",
	async () => {
		await page.open("blocks-graph--plain");
		await page.waitFor(`document.querySelector(".gv-graph-node[data-cursor]")`);
		eq(await at(), "story/architecture:client", "first node");
	},
);

check(
	"h j k l move between nodes and leave the graph at its edges",
	async () => {
		await page.open("blocks-graph--plain");
		await page.waitFor(`document.querySelector(".gv-graph-node[data-cursor]")`);
		await page.keys("l");
		eq(await at(), "story/architecture:limits-route", "l");
		await page.keys("j");
		eq(await at(), "story/architecture:config", "j");
		await page.keys("h");
		eq(await at(), "story/architecture:limiter", "h");
		await page.keys("<ArrowUp>");
		eq(await at(), "story/architecture:client", "ArrowUp");
		await page.keys("k");
		eq(await at(), "story/architecture:client", "k at the top stays");
		await page.keys("G");
		ok(
			!(await at()).startsWith("story/architecture:"),
			"G leaves the graph for the details",
		);
		await page.keys("gg");
		eq(
			await at(),
			"story/architecture:client",
			"gg comes back to the first node",
		);
	},
);

check("+ - = 0 zoom the graph, and the zoom survives a reload", async () => {
	await page.open("blocks-graph--plain");
	await page.waitFor(`document.querySelector(".gv-graph-node[data-cursor]")`);
	const width = () =>
		js(
			`Number(document.querySelector(".gv-graph-canvas").getAttribute("width"))`,
		);
	const base = await width();
	await page.keys("+");
	eq(await message(), "Zoom 125%", "+");
	await page.keys("2+");
	eq(await message(), "Zoom 195%", "2+");
	await page.keys("-");
	eq(await message(), "Zoom 156%", "-");
	const zoomed = await width();
	ok(Math.abs(zoomed / base - 1.5625) < 0.01, "canvas scaled");
	await page.reload();
	eq(await width(), zoomed, "zoom after reload");
	await page.keys("0");
	eq(await message(), "Zoom 100%", "0");
	await page.keys("=");
	ok(/^Zoom \d+%$/.test(await message()), "= fits");
});

check(
	"Enter and a second click open a node's details; Ctrl-o comes back",
	async () => {
		await page.open("blocks-graph--plain");
		await page.waitFor(`document.querySelector(".gv-graph-node[data-cursor]")`);
		await page.keys("<Enter>");
		eq(await at(), "story/architecture/client", "details head");
		ok(await inView(), "details in view");
		await page.keys("<C-o>");
		eq(await at(), "story/architecture:client", "back on the node");
		await page.click('.gv-graph-node[data-node-id="limiter"]');
		eq(
			await at(),
			"story/architecture:limiter",
			"first click moves the cursor",
		);
		await page.click('.gv-graph-node[data-node-id="limiter"]');
		eq(await at(), "story/architecture/limiter", "second click opens");
	},
);

check(
	"gd opens the inspector with the cursor inside; Escape leaves and closes",
	async () => {
		await page.open("blocks-interfaces--default");
		await page.keys("gd");
		eq(await message(), "No referenced types here", "gd off a contract");
		await page.click('.gv-graph-node[data-node-id="post-files"]');
		await page.keys("gd");
		eq(await text(".gv-inspector-title"), "POST /api/files", "inspector");
		ok(await exists(".gv-inspector [data-cursor]"), "cursor inside");
		await page.keys("jj");
		ok(await exists(".gv-inspector [data-cursor]"), "j moves inside");
		await page.keys("<Escape>");
		ok(!(await exists(".gv-inspector")), "closed");
		eq(await at(), "story/contracts:post-files", "cursor back on the node");
	},
);

check(
	"gp pins the inspector so it follows the cursor; gq closes it",
	async () => {
		await page.open("blocks-interfaces--default");
		await page.click('.gv-graph-node[data-node-id="post-files"]');
		await page.keys("gdgp");
		eq(await message(), "Inspector pinned: it follows the cursor", "pinned");
		await page.keys("<Escape>");
		eq(await at(), "story/contracts:post-files", "Escape leaves");
		ok(await exists(".gv-inspector"), "pinned stays open");
		await page.click('.gv-graph-node[data-node-id="check-quota"]');
		eq(await text(".gv-inspector-title"), "checkQuota", "follows");
		await page.keys("gq");
		ok(!(await exists(".gv-inspector")), "gq closes");
		await page.keys("gq");
		eq(await message(), "No type inspector open", "gq again");
	},
);

check(
	"the Types button, type names and the inspector buttons work",
	async () => {
		await page.open("blocks-interfaces--default");
		await page.click(
			'.gv-graph-node[data-node-id="post-files"] [data-inspect-types]',
		);
		eq(await text(".gv-inspector-title"), "POST /api/files", "Types button");
		await page.click(".gv-inspector-close");
		ok(!(await exists(".gv-inspector")), "Close");
		await page.click("[data-type-id]");
		ok(await exists(".gv-inspector"), "a type name opens it");
		const open = await count(".gv-inspector [data-fold]:not([data-folded])");
		await page.click(".gv-inspector-head button:nth-child(3)");
		ok(
			(await count(".gv-inspector [data-fold]:not([data-folded])")) < open,
			"Collapse",
		);
		await page.click(".gv-inspector-head button:nth-child(2)");
		eq(await count(".gv-inspector [data-folded]"), 0, "Expand all");
	},
);

// Read-only, stale, changed

check("read-only: every mutation key says so", async () => {
	await page.open("review--read-only");
	ok(await exists(".gv-readonly"), "read-only label");
	await page.keys("<M-2>]c");
	for (const keys of [
		"c",
		"r",
		"C",
		":resolve<Enter>",
		":delete<Enter>",
		":submit<Enter>",
		":approve<Enter>",
	]) {
		await page.keys(":bogus<Enter>");
		await page.keys(keys);
		eq(await message(), "Read-only: this page has no server to post to", keys);
		ok(!(await exists(".gv-editor")), `${keys} opens no editor`);
	}
});

check("stale: the bar, the stale tab mark, and only valid blocks", async () => {
	await page.open("review--stale");
	ok(
		(await text(".gv-stale")).startsWith(
			"This review was written for an earlier version",
		),
		"bar",
	);
	eq(
		await js(
			`[...document.querySelectorAll(".gv-tabbar button")].map((b) => [b.textContent, b.classList.contains("is-stale")])`,
		),
		[
			["Description", false],
			["Review", false],
			["Overview!", true],
		],
		"tabs",
	);
	await page.keys("<M-3>");
	eq(await activeTab(), "Overview!", "stale tab");
	eq(
		await js(
			`[...document.querySelectorAll(".gv-main .gv-tab:not([hidden]) .gv-block")].map((b) => b.dataset.block)`,
		),
		["prose", "section", "prose"],
		"blocks",
	);
	ok(
		!(await exists(".gv-main .gv-tab:not([hidden]) .gv-diff")),
		"the broken diff is hidden",
	);
});

check("stale: the hidden tab cannot be reached", async () => {
	await page.open("review--stale");
	await page.keys("<M-3>");
	for (const keys of ["<M-4>", "<C-4>", "4gt", "gtgtgt"]) {
		await page.keys("<M-3>");
		await page.keys(keys);
		ok((await activeTab()) !== "Risks", keys);
		eq(
			await text(".gv-tabbar").then((t) => t.includes("Risks")),
			false,
			"no Risks button",
		);
	}
	await page.keys("<M-k>");
	await page.type("risks");
	eq(await count(".gv-palette-item"), 0, "not in the palette");
});

check(
	"checkout: the status line says how far the daemon's checkout got",
	async () => {
		await page.open("review--default");
		ok(!(await exists(".gv-checkout")), "nothing until the daemon says");
		await page.open("review--checkout");
		eq(await text(".gv-checkout"), "◌ cloning", "cloning");
		await page.open("review--checkout-failed");
		eq(await text(".gv-checkout"), "✕ no checkout", "failed");
		ok(
			(
				await js(`document.querySelector(".gv-checkout").getAttribute("title")`)
			).startsWith("gh repo clone acme/files"),
			"why, on hover",
		);
	},
);

check("changed: the banner says the page has not caught up", async () => {
	await page.open("review--changed");
	ok(
		(await text(".gv-banner")).startsWith("The PR changed on GitHub"),
		"banner",
	);
});

// Mouse

check("a click on a row moves the cursor there", async () => {
	await diffTab();
	await page.click('[data-vim-key="review/diff/h2:7"]');
	eq(await at(), "review/diff/h2:7", "clicked row");
	await page.keys("j");
	eq(await at(), "review/diff/h2:8", "j from there");
});

check("links and buttons still work", async () => {
	await page.open("review--default");
	await page.keys("j");
	// Records link clicks that got through, and stops the navigation.
	await js(`window.followed = []; addEventListener("click", (ev) => {
		const a = ev.target.closest("a");
		if (a) { window.followed.push([a.textContent, ev.defaultPrevented]); ev.preventDefault(); }
	}); true`);
	await page.click('.gv-main a[href*="470"]');
	eq(await js("window.followed"), [["#470", false]], "link followed");
	eq(await at(), "description/description:1", "cursor stays");
	await page.click(".gv-links a");
	eq((await js("window.followed")).length, 2, "header link followed");
	await page.click(".gv-links button");
	eq(await message(), "GitHub: download is not wired in Storybook", "Download");
	ok(!(await exists(".gv-approve")), "no Approve button");
	await page.keys("j");
	eq(await at(), "description/description:2", "keys still reach the page");
});

check(
	"the top bar says the PR's state; the pill's tooltip spells out its marks",
	async () => {
		const tip = async (selector) => {
			await page.hover(selector);
			await wait(50);
			return js(
				`(() => { const t = document.querySelector(".gv-tip"); return t && !t.hidden ? t.textContent : null; })()`,
			);
		};
		await page.open("review--default");
		eq(await text(".gv-state"), "open●⊘", "open, checks running, blocked");
		eq(
			await tip(".gv-state"),
			"Open\n● Checks running\n⊘ Blocked: changes requested by bob",
			"open tooltip",
		);
		eq(await text(".gv-reviewers"), "?me+kai!bob~lee?web", "reviewers");
		eq(
			await tip('.gv-reviewers [data-state="approved"]'),
			"Kai Ito (kai) approved",
			"reviewer tooltip",
		);
		await page.open("review--merged");
		eq(await text(".gv-state"), "merged · 2d ago", "merged");
		eq(await text(".gv-base"), "⇒ main (a9f3c1e)", "merged into main as");
		ok(!(await exists(".gv-head")), "no deleted head branch");
		ok(!(await exists(".gv-marks")), "no CI or merge marks on a merged PR");
		eq(
			await tip(".gv-state"),
			"Merged into main 2d ago as a9f3c1e",
			"merged tooltip",
		);
		await page.open("review--closed");
		eq(await text(".gv-state"), "closed · 5h ago", "closed");
		await page.open("review--draft");
		eq(await text(".gv-state"), "draft", "draft");
		eq(
			await js(
				`getComputedStyle(document.querySelector(".gv-state")).borderTopStyle`,
			),
			"dotted",
			"draft outlined with dots",
		);
		eq(
			await text(".gv-signals [data-ci]"),
			"● running",
			"draft CI under the title",
		);
		await page.open("review--conflicts");
		eq(await text(".gv-marks"), "✓⚑", "conflicts");
		eq(
			await tip(".gv-state"),
			"Open\n✓ Checks passed\n⚑ Merge conflicts with main",
			"conflicts tooltip",
		);
	},
);

check("Enter on a focused button is the button's, not the page's", async () => {
	await diffTab();
	await page.click('[data-vim-key="review/diff/h2:head"]');
	await page.click('[data-vim-key="review/diff/h2:head"]');
	eq(await folded(), [], "head under the cursor, unfolded");
	await js(`document.querySelector(".gv-links button").focus(); true`);
	await page.keys("<Enter>");
	eq(
		await message(),
		"GitHub: download is not wired in Storybook",
		"Enter activates the button",
	);
	eq(await folded(), [], "Enter does not fold");
});

// Layout

const overlaps = () =>
	js(`(() => {
		const els = [...document.querySelectorAll(".gv-strip > *, .gv-strip-end > *, .gv-header-main > *, .gv-signals > *")];
		const hit = [];
		for (const a of els) for (const b of els) {
			if (a === b || a.contains(b) || b.contains(a)) continue;
			const r = a.getBoundingClientRect(), s = b.getBoundingClientRect();
			if (r.left < s.right - 1 && s.left < r.right - 1 && r.top < s.bottom - 1 && s.top < r.bottom - 1)
				hit.push(a.className || a.tagName);
		}
		return { wide: document.documentElement.scrollWidth > innerWidth, hit };
	})()`);

check("a tab chosen by key scrolls into view in the tab bar", async () => {
	await page.size(700);
	await page.open("review--recipes");
	const shown = () =>
		js(`(() => {
			const b = document.querySelector(".gv-tabbar .is-active").getBoundingClientRect();
			const r = document.querySelector(".gv-tabbar").getBoundingClientRect();
			return b.left >= r.left - 1 && b.right <= r.right + 1;
		})()`);
	for (const key of ["<M-4>", "<M-9>", "<M-1>"]) {
		await page.keys(key);
		ok(await shown(), `${key}: its tab is in view`);
	}
	await page.keys("<M-9>");
	const last = await activeTab();
	await page.reload();
	eq(await activeTab(), last, "the last tab is still shown after a reload");
	ok(await shown(), "after a reload on the last tab, its tab is in view");
	await page.size(1280);
});

check(
	"holding ⌘ shows each tab's key; edge cells count the tabs out of sight",
	async () => {
		await page.size(700);
		await page.open("review--recipes");
		const keys = () =>
			js(
				`[...document.querySelectorAll(".gv-tabbar button")].map((b) => b.dataset.key ?? null)`,
			);
		const none = (await keys()).map(() => null);
		eq(await keys(), none, "no keys before ⌘ is held");
		const release = await page.holdMeta();
		await wait(250);
		eq(
			await keys(),
			none.map((_, i) => (i < 9 ? String(i + 1) : null)),
			"1–9 over the labels while ⌘ is held",
		);
		await release();
		eq(await keys(), none, "gone when ⌘ is let go");
		const edges = () =>
			js(
				`[...document.querySelectorAll(".gv-tabs-more")].map((b) => b.textContent)`,
			);
		const past = await js(`(() => {
		const edge = document.querySelector(".gv-tabs-more.is-after").getBoundingClientRect();
		return [...document.querySelectorAll(".gv-tabbar button")].filter((b) => b.getBoundingClientRect().right > edge.left + 1).length;
	})()`);
		ok(past > 0, "the tabs overflow at 700px");
		eq(await edges(), [`${past} ›`], "the right edge counts the tabs past it");
		await page.click(".gv-tabs-more");
		await wait(500);
		ok(
			(await edges())[0]?.startsWith("‹ "),
			"after paging, the left edge counts the tabs before",
		);
		await page.size(1280);
	},
);

for (const theme of ["light", "dark"])
	check(
		`${theme} theme, 1280 and 700 px wide: nothing overflows or overlaps`,
		async () => {
			for (const width of [1280, 700]) {
				await page.size(width);
				for (const [story, keys] of [
					["review--default", "<M-2>]u3jc"],
					["review--tabs", "<M-2>g?"],
					["review--recipes", "<M-k>"],
					["review--checkout-failed", "<M-2>"],
					["review--merged", ""],
					["review--draft", ""],
				]) {
					await page.open(story, { theme });
					await page.keys(keys);
					eq(
						await overlaps(),
						{ wide: false, hit: [] },
						`${story} at ${width}`,
					);
					await page.screenshot(join(shots, `${story}-${theme}-${width}.png`));
				}
				await page.open("blocks-interfaces--default", { theme });
				await page.click('.gv-graph-node[data-node-id="post-files"]');
				await page.keys("gd");
				eq((await overlaps()).wide, false, `inspector at ${width}`);
				await page.screenshot(join(shots, `inspector-${theme}-${width}.png`));
			}
			const dark = await js(`(() => {
			const [r, g, b] = getComputedStyle(document.querySelector(".gv-top")).backgroundColor.match(/\\d+/g).map(Number);
			return r + g + b < 200;
		})()`);
			eq(dark, theme === "dark", "page background");
			await page.size(1280);
		},
	);

check(
	"every recipe tab renders and walks to its end without errors",
	async () => {
		await page.open("review--recipes");
		const tabs = await count(".gv-tabbar button");
		ok(tabs >= 9, "tabs");
		for (let i = 1; i <= Math.min(tabs, 9); i++) {
			await page.keys(`<M-${i}>`);
			ok(await at(), `tab ${i} has a cursor`);
			await page.keys("G");
			ok(await inView(), `tab ${i} G in view`);
			await page.keys("gg");
		}
	},
);

// The inbox

const inboxReady = ".gv-inbox [data-cursor]";
const inbox = (story = "inbox--default", options = {}) =>
	page.open(story, { ready: inboxReady, ...options });
const row = () =>
	js(
		`document.querySelector(".gv-inbox [data-cursor]")?.getAttribute("data-vim-key")`,
	);
const rows = () =>
	js(
		`[...document.querySelectorAll(".gv-inbox [data-vim-stop]")].map((el) => el.getAttribute("data-vim-key"))`,
	);
// The fixture host answers a write after 50 ms and a read after 100 ms.
const answered = async () => {
	await wait(400);
	await page.settle();
};
// What the tooltip says on hovering the element, and whether it sits
// inside the window, above the status line.
const tip = async (selector) => {
	await page.hover(selector);
	return js(`(() => {
		const tip = document.querySelector(".gv-tip");
		if (!tip || tip.hidden) return null;
		const r = tip.getBoundingClientRect();
		const status = document.querySelector(".gv-statusline").getBoundingClientRect().top;
		return {
			text: tip.textContent,
			inside: r.left >= 0 && r.right <= document.documentElement.clientWidth && r.top >= 0 && r.bottom <= status,
		};
	})()`);
};

check("inbox: j, k, counts, gg, G, nG, Ctrl-d, Ctrl-u and zz", async () => {
	await inbox();
	eq(await row(), "pr:acme/mobile#233", "starts on the first PR");
	await page.keys("j");
	eq(await row(), "pr:acme/api#412", "j");
	await page.keys("3j");
	eq(await row(), "pr:acme/api#420", "3j");
	await page.keys("2k");
	eq(await row(), "pr:acme/api#418", "2k");
	await page.keys("gg");
	eq(await row(), "sec:attention", "gg");
	await page.keys("G");
	eq(await row(), "sec:snoozed", "G");
	await page.keys("9G");
	eq(await row(), "sec:requested", "9G");
	await page.keys("<C-d>");
	eq(await row(), "pr:acme/mobile#228", "Ctrl-d");
	await page.keys("<C-u>");
	eq(await row(), "sec:requested", "Ctrl-u");
	const numbers =
		await js(`[...document.querySelectorAll(".gv-inbox [data-vim-stop]")].slice(7, 11)
		.map((el) => getComputedStyle(el, "::before").content)`);
	eq(
		numbers,
		['"1"', '"9"', '"1"', '"2"'],
		"relative numbers, the cursor's own",
	);
	await js("scrollTo(0, 0)");
	await page.keys("Gzz");
	const middle = await js(`(() => {
		const r = document.querySelector(".gv-inbox [data-cursor]").getBoundingClientRect();
		return Math.abs(r.top + r.height / 2 - innerHeight / 2) < 30 || scrollY + innerHeight >= document.documentElement.scrollHeight - 1;
	})()`);
	ok(middle, "zz centres the cursor, as far as the page scrolls");
	eq(await mode(), "NORMAL", "mode");
	eq(
		await text(".gv-statusline-where"),
		"Snoozed 26/26",
		"status line names the section",
	);
});

check("inbox: ]] [[ between sections, ]u [u between new PRs", async () => {
	await inbox();
	await page.keys("]]");
	eq(await row(), "sec:requested", "]]");
	await page.keys("2]]");
	eq(await row(), "sec:approved", "2]]");
	await page.keys("j[[");
	eq(await row(), "sec:approved", "[[ from a PR goes to its heading");
	await page.keys("[[");
	eq(await row(), "sec:author", "[[ again");
	await page.keys("gg]u");
	eq(await row(), "pr:acme/mobile#233", "]u");
	await page.keys("]u]u");
	eq(await row(), "pr:acme/api#418", "]u twice more");
	await page.keys("[u");
	eq(await row(), "pr:acme/api#412", "[u");
	await page.keys("G]u");
	eq(await message(), "No more PRs with new activity", "]u at the end");
	eq(await text(".gv-statusline-where"), "Snoozed 26/26", "cursor stays");
});

check("inbox: za, Ctrl-y, zM, zR, Enter on a heading, gs", async () => {
	await inbox();
	await page.keys("za");
	eq(await row(), "sec:attention", "za moves to the heading");
	ok(
		(await text('[data-vim-key="sec:attention"]')).startsWith(
			"+Needs your attention (7) ··",
		),
		"folded heading",
	);
	ok(!(await exists('[data-vim-key="pr:acme/api#412"]')), "rows hidden");
	await page.keys("<Enter>");
	ok(await exists('[data-vim-key="pr:acme/api#412"]'), "Enter unfolds");
	await page.keys("<C-y>");
	ok(!(await exists('[data-vim-key="pr:acme/api#412"]')), "Ctrl-y folds");
	await page.keys("<C-y>");
	ok(await exists('[data-vim-key="pr:acme/api#412"]'), "Ctrl-y unfolds");
	await page.keys("zM");
	eq(
		await rows(),
		[
			"sec:attention",
			"sec:requested",
			"sec:author",
			"sec:approved",
			"sec:snoozed",
		],
		"zM",
	);
	await page.keys("zR");
	eq((await rows()).length, 30, "zR unfolds all, Snoozed too");
	await page.keys("zM");
	await page.click('[data-vim-key="sec:author"]');
	eq(await row(), "sec:author", "click moves the cursor");
	ok(
		await exists('[data-vim-key="pr:acme/api#401"]'),
		"click on a heading unfolds it",
	);
	await page.keys("zRzMgs");
	eq(await row(), "pr:acme/docs#61", "gs opens Snoozed on its first PR");
	eq(
		await js(
			`[...document.querySelectorAll('[data-section="snoozed"] .ag')].map((el) => el.textContent)`,
		),
		[
			await js(
				`(() => { const d = new Date(); d.setDate(d.getDate() + 1); return ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][d.getDay()] + " 09:00"; })()`,
			),
			"Mon 09:00",
			await js(
				`(() => { const d = new Date(); d.setDate(d.getDate() + 14); return ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][d.getDay()] + " 09:00"; })()`,
			),
			"on act",
		],
		"wake times, until activity last",
	);
	const long = await js(`(() => {
		const rf = document.querySelector('[data-vim-key="pr:acme/payments-reconciliation#1042"] .rf');
		const rp = rf.querySelector(".rp");
		return { number: rf.scrollWidth <= rf.clientWidth && rf.textContent.endsWith("#1042"), cut: rp.scrollWidth > rp.clientWidth };
	})()`);
	eq(
		long,
		{ number: true, cut: true },
		"a long repository name gives way to the number",
	);
	await page.keys("gs");
	eq(await row(), "sec:snoozed", "gs closes it");
});

check(
	"inbox: Enter and o open the PR; y yanks its link; K shows the rule",
	async () => {
		await inbox();
		await page.keys("j<Enter>");
		eq(
			await js("document.documentElement.dataset.opened"),
			"acme/api#412",
			"Enter",
		);
		await page.keys("jo");
		eq(
			await js("document.documentElement.dataset.opened"),
			"acme/api#418",
			"o",
		);
		await page.keys("y");
		eq(await clipboard(), "https://github.com/acme/api/pull/418", "y");
		eq(await message(), "Yanked acme/api#418", "y message");
		await page.keys("K");
		eq(
			await message(),
			"Needs your attention: Your PRs that nobody has been asked to review yet, or where a reviewer has commented, approved or requested changes and has not been asked again.",
			"K",
		);
	},
);

const promptValue = () =>
	js(`document.querySelector(".gv-prompt")?.value ?? null`);
const options = () =>
	js(
		`[...document.querySelectorAll(".gv-inbox-wild .opt .w")].map((el) => el.textContent)`,
	);
const highlighted = () => text(".gv-inbox-wild .opt.is-active .w");
const setLine = (value) =>
	js(
		`(() => { const el = document.querySelector(".gv-prompt"); el.value = ${q(value)}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`,
	);

check(
	"inbox: s opens the snooze picker; typing narrows it; Tab, Ctrl-n, arrows move; a typed time; u undoes",
	async () => {
		await inbox();
		await page.keys("js");
		eq(await mode(), "PROMPT", "command line open");
		eq(await promptValue(), ":snooze ", "s");
		eq(
			await text(".gv-inbox-wild .hint"),
			"Snooze acme/api#412: ↑↓ Tab move, Enter picks",
			"hint",
		);
		eq((await options()).length, 15, "every option");
		eq(await highlighted(), "tomorrow", "tomorrow first");
		await page.type("day");
		eq(
			await options(),
			[
				"later today",
				"monday",
				"tuesday",
				"wednesday",
				"thursday",
				"friday",
				"saturday",
				"sunday",
			],
			"day narrows the list",
		);
		await page.keys("<Tab>");
		eq(await highlighted(), "monday", "Tab");
		eq(await promptValue(), ":snooze day", "Tab leaves the text");
		await page.keys("<C-n><ArrowDown>");
		eq(await highlighted(), "wednesday", "Ctrl-n, ArrowDown");
		await page.keys("<C-p><ArrowUp><S-Tab>");
		eq(await highlighted(), "later today", "Ctrl-p, ArrowUp, Shift-Tab");
		await setLine(":snooze ");
		await page.type("fri 1");
		eq(await options(), ["fri 1", "fri 14:00"], "fri 1 is a time");
		await page.type("4:0");
		eq(await options(), ["fri 14:00"], "half typed: the option it starts");
		await page.type("0");
		eq(await options(), ["fri 14:00"], "fri 14:00");
		ok(
			/^→ (Fri|tomorrow) (\d+ \w+ )?14:00$/.test(
				await text(".gv-inbox-wild .opt .at"),
			),
			"what fri 14:00 means",
		);
		await page.keys("<Enter>");
		await answered();
		ok(
			/^Snoozed acme\/api#412 until .*14:00\. u undoes it$/.test(
				await message(),
			),
			"snoozed",
		);
		eq(await row(), "pr:acme/api#418", "cursor on the next row");
		ok(
			!(await exists('[data-vim-key="pr:acme/api#412"]')),
			"row left its section",
		);
		eq(await text(".gv-statusline-right"), "5 snoozed", "count");
		await page.keys("u");
		await answered();
		eq(await message(), "Undone: acme/api#412 is back in the inbox", "u");
		eq(await row(), "pr:acme/api#412", "cursor back on it");
		await page.keys("u");
		await answered();
		eq(await message(), "Undone: acme/api#412 is snoozed again", "u again");
		await page.keys(":snooze soon<Enter>");
		eq(
			await message(),
			"Not a time: soon. Try 2.5h, 3d, fri, fri 14:00, 16:30, tomorrow or activity",
			"refused before any request",
		);
	},
);

check(
	"inbox: the snooze picker takes 2.5h, shows when it ends, and refuses 30s",
	async () => {
		await inbox();
		await page.keys("js");
		await page.type("30s");
		eq(await options(), [], "30s lists nothing");
		eq(
			await text(".gv-inbox-wild .hint.bad"),
			"30s is under a minute; snooze for 1m or more",
			"says why",
		);
		await setLine(":snooze ");
		await page.type("2.5h");
		eq(await options(), ["2.5h"], "the duration first");
		const ends = await js(`(() => {
			const d = new Date(Date.now() + 2.5 * 36e5);
			const hm = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
			return (d.getDate() === new Date().getDate() ? "today " : "tomorrow ") + hm;
		})()`);
		eq(await text(".gv-inbox-wild .opt .at"), `→ ${ends}`, "when it ends");
		await page.keys("<Enter>");
		await answered();
		eq(
			await message(),
			`Snoozed acme/api#412 until ${ends}. u undoes it`,
			"snoozed until then",
		);
	},
);

check(
	"inbox: V selects PR rows, never headings; s snoozes both with 2.5h; u wakes both",
	async () => {
		await inbox();
		await page.keys("jV");
		eq(await mode(), "VISUAL", "visual mode");
		eq(await text(".gv-statusline-slot"), "1 PR selected", "counted");
		await page.keys("j");
		const selected = () =>
			js(
				`[...document.querySelectorAll("[data-visual]")].map((el) => el.getAttribute("data-vim-key"))`,
			);
		eq(
			await selected(),
			["pr:acme/api#412", "pr:acme/api#418"],
			"two rows marked",
		);
		eq(await text(".gv-statusline-slot"), "2 PRs selected", "two");
		await page.keys("]]");
		eq(await row(), "sec:requested", "on a heading");
		ok(
			!(await selected()).includes("sec:requested"),
			"the heading is not selected",
		);
		eq(await text(".gv-statusline-slot"), "6 PRs selected", "six PRs");
		await page.keys("<Escape>");
		eq(await mode(), "NORMAL", "Escape ends it");
		eq(await selected(), [], "nothing marked");
		await page.keys("ggjjVjs");
		eq(
			await text(".gv-inbox-wild .hint"),
			"Snooze 2 PRs: ↑↓ Tab move, Enter picks",
			"one picker for both",
		);
		await page.type("2.5h");
		await page.keys("<Enter>");
		await answered();
		ok(
			/^Snoozed 2 PRs until \w+ \d\d:\d\d: acme\/api#412, acme\/api#418\. u undoes it$/.test(
				await message(),
			),
			`bulk snooze: ${await message()}`,
		);
		eq(await text(".gv-statusline-right"), "6 snoozed", "both snoozed");
		eq(await mode(), "NORMAL", "the selection ends");
		await page.keys("u");
		await page.waitFor(
			`document.querySelector(".gv-statusline-right")?.textContent === "4 snoozed"`,
			2000,
		);
		eq(await message(), "Undone: 2 PRs are back in the inbox", "u");
		ok(
			await exists(
				'[data-section="attention"][data-vim-key="pr:acme/api#418"]',
			),
			"back in its group",
		);
	},
);

check(
	"inbox: ⌘K and Ctrl-k open the palette with every action and its key; Snooze… opens the picker for the selection",
	async () => {
		await inbox();
		await page.keys("<M-k>");
		ok(await exists(".gv-palette"), "⌘K opens it");
		const items = await js(
			`[...document.querySelectorAll(".gv-palette-item")].map((el) => el.querySelector(".gv-palette-label").textContent + " " + [...el.querySelectorAll("kbd")].map((k) => k.textContent).join(" "))`,
		);
		for (const want of [
			"PR: Close the PR on GitHub at once (also :close); u reopens it dd",
			"Commands: Wake the snoozed PR under the cursor, or the selected ones :wake",
			"Other: Read GitHub again now (also :refresh) R",
			"Fold: Fold or unfold the section za",
			"Snooze: Open or close the Snoozed section gs",
		])
			ok(items.includes(want), `lists ${want}`);
		await page.keys("<Escape>");
		ok(!(await exists(".gv-palette")), "Escape closes it");
		await page.keys("jVj<C-k>");
		ok(await exists(".gv-palette"), "Ctrl-k opens it");
		await page.type("snooze opens");
		await page.keys("<Enter>");
		eq(await promptValue(), ":snooze ", "the picker");
		eq(
			await text(".gv-inbox-wild .hint"),
			"Snooze 2 PRs: ↑↓ Tab move, Enter picks",
			"for the selection",
		);
		await page.keys("<Escape>");
		eq(await mode(), "VISUAL", "the selection stays");
	},
);

check(
	"inbox: dd closes at once; u reopens; visual d closes the allowed and names the one left open",
	async () => {
		await inbox();
		const writes = () =>
			js(
				`[document.documentElement.dataset.closes ?? "0", document.documentElement.dataset.reopens ?? "0"]`,
			);
		await page.keys("dd");
		await answered();
		eq(await promptValue(), null, "no question");
		eq(
			await message(),
			"Closed acme/mobile#233 on GitHub · u reopens it",
			"dd closes",
		);
		ok(!(await exists('[data-vim-key="pr:acme/mobile#233"]')), "row gone");
		await page.keys("u");
		await answered();
		eq(await message(), "Reopened acme/mobile#233 on GitHub.", "u reopens");
		ok(await exists('[data-vim-key="pr:acme/mobile#233"]'), "row back");
		await page.keys("u");
		eq(await message(), "Nothing to undo", "u does not close again");
		eq(await writes(), ["1", "1"], "one close, one reopen");
		// rin may not close the first PR of Review requested.
		await page.keys("gg]]j");
		eq(await row(), "pr:acme/web#1194", "on it");
		await page.keys("dd");
		eq(
			await message(),
			"GitHub does not let you close acme/web#1194",
			"refused before any write",
		);
		eq(await writes(), ["1", "1"], "nothing written");
		await page.keys("Vjd");
		await answered();
		ok(
			/^Closed 1, 1 not allowed: closed acme\/\S+; not allowed acme\/web#1194 · u reopens it$/.test(
				await message(),
			),
			`bulk: ${await message()}`,
		);
		eq(await writes(), ["2", "1"], "one more close");
		await page.keys("u");
		await answered();
		eq(await writes(), ["2", "2"], "u reopens it");
	},
);

check(
	"inbox: a snooze leaves its group within 500 ms while reads take 3 s",
	async () => {
		await inbox("inbox--slow-read");
		await page.keys("j");
		eq(await row(), "pr:acme/api#412", "on a PR");
		await page.keys("s");
		await page.type("3d");
		const start = Date.now();
		await page.keys("<Enter>");
		const gone = await page.waitFor(
			`!document.querySelector('[data-section="attention"][data-vim-key="pr:acme/api#412"]')`,
			500,
		);
		const ms = Date.now() - start;
		ok(gone && ms <= 500, `left its group in ${ms} ms`);
		eq(await text(".gv-statusline-right"), "5 snoozed", "counted as snoozed");
	},
);

check(
	"inbox: a snooze moves its PR before the daemon answers; a refused one comes back with the daemon's message",
	async () => {
		const inAttention = `document.querySelector('[data-section="attention"][data-vim-key="pr:acme/api#412"]')`;
		const snooze = async () => {
			await page.keys("j");
			eq(await row(), "pr:acme/api#412", "on a PR");
			await page.keys("s");
			await page.type("3d");
			const start = Date.now();
			await page.keys("<Enter>");
			const gone = await page.waitFor(`!${inAttention}`, 300);
			const ms = Date.now() - start;
			ok(gone && ms <= 300, `left its group in ${ms} ms`);
			eq(await text(".gv-statusline-right"), "5 snoozed", "counted as snoozed");
		};
		// The write takes 2 s: the PR stays moved through it and after.
		await inbox("inbox--slow-write");
		await snooze();
		await wait(2300);
		await page.settle();
		ok(!(await js(`Boolean(${inAttention})`)), "still out of its group");
		eq(await text(".gv-statusline-right"), "5 snoozed", "the daemon agrees");
		// Refused after 1 s: the PR comes back, and the page says why.
		await inbox("inbox--refused");
		await snooze();
		ok(
			await page.waitFor(`Boolean(${inAttention})`, 2000),
			"back in its group",
		);
		eq(await message(), "acme/api#412 is not in the inbox", "the reason");
		eq(await text(".gv-statusline-right"), "4 snoozed", "not snoozed");
	},
);

check(
	"inbox: an old read shows at once, says GitHub is read again, and the new list keeps the cursor on its PR",
	async () => {
		const start = Date.now();
		await inbox("inbox--revalidating");
		const painted = Date.now() - start;
		ok(painted < 1500, `list painted in ${painted} ms`);
		ok(await exists(".gv-inbox-reading"), "reading shown");
		await page.keys("]]j");
		const on = await row();
		ok(!(await exists('[data-vim-key="pr:acme/api#424"]')), "old list");
		await page.waitFor(`!document.querySelector(".gv-inbox-reading")`, 4000);
		await page.settle();
		ok(await exists('[data-vim-key="pr:acme/api#424"]'), "new PR in");
		eq(await row(), on, "cursor on the same PR");
		ok(!(await message())?.startsWith("Read GitHub"), "no message");
	},
);

check(
	"inbox: the PR the cursor rests on is prepared, one at a time, and one passed over is not",
	async () => {
		await inbox();
		const warming = () =>
			js("document.documentElement.dataset.warming ?? null");
		const cancelled = () =>
			js("document.documentElement.dataset.cancelled ?? null");
		await wait(300);
		eq(await warming(), "acme/mobile#233", "the first PR, rested on");
		await page.keys("jjj");
		await wait(100);
		eq(await warming(), "acme/mobile#233", "nothing for rows passed over");
		eq(await cancelled(), "acme/mobile#233", "moving on cancels it");
		await wait(250);
		const now = await row();
		eq(`pr:${await warming()}`, now, "the row rested on");
	},
);

check("inbox: s and :wake wake a snoozed PR; u snoozes it again", async () => {
	await inbox();
	await page.keys("gss");
	await answered();
	eq(await message(), "Woke acme/docs#61: back in Review requested", "s wakes");
	ok(
		await exists('[data-section="requested"][data-vim-key="pr:acme/docs#61"]'),
		"back in its group",
	);
	await page.keys("u");
	await answered();
	eq(await message(), "Undone: acme/docs#61 is snoozed again", "u");
	ok(
		await exists('[data-section="snoozed"][data-vim-key="pr:acme/docs#61"]'),
		"snoozed again",
	);
	await page.keys("G:wake<Enter>");
	await answered();
	eq(await message(), "Woke acme/infra#74: back in Waiting on author", ":wake");
	await page.keys(":wa<Tab>");
	eq(
		await js(`document.querySelector(".gv-prompt").value`),
		":wake ",
		"Tab completes the name",
	);
	await page.keys("<Escape>");
	await page.keys("gg:wake<Enter>");
	eq(await message(), "Move to a PR first", "not on a PR");
});

check(
	"inbox: / filters as you type; Enter keeps it, Esc clears it",
	async () => {
		await inbox();
		await page.keys("/repo:docs");
		eq(
			await rows(),
			[
				"sec:attention",
				"pr:acme/docs#58",
				"sec:requested",
				"sec:author",
				"sec:approved",
				"pr:acme/docs#55",
				"sec:snoozed",
			],
			"filtered while typing",
		);
		eq(
			await text('[data-vim-key="sec:requested"] + .note'),
			"no matches for /repo:docs",
			"empty section says so",
		);
		await page.keys("<Enter>");
		eq(await message(), "Filter: repo:docs. Escape clears it", "kept");
		ok(
			(await text(".gv-statusline-right")).includes("/repo:docs"),
			"status line shows it",
		);
		await page.keys("<Escape>");
		eq(await message(), "Filter cleared", "Esc");
		eq((await rows()).length, 26, "all back");
		for (const [filter, expected] of [
			["is:draft", ["pr:acme/infra#77", "pr:acme/mobile#240"]],
			["is:woke", ["pr:acme/mobile#233", "pr:acme/web#1194"]],
			["@june merge:behind", ["pr:acme/docs#55"]],
			["ci:fail doc:stale", ["pr:acme/api#418"]],
			["merge:unknown", ["pr:acme/api#420"]],
		]) {
			await page.keys(`/${filter}<Enter>`);
			eq(
				(await rows()).filter((key) => key.startsWith("pr:")),
				expected,
				filter,
			);
			await page.keys(":noh<Enter>");
		}
		await page.keys("/web<Escape>");
		eq((await rows()).length, 26, "Esc on the line puts back what it was");
	},
);

check(
	"inbox: ? and g? list the keys; Columns read the legend's texts",
	async () => {
		await inbox();
		await page.keys("?");
		ok(await exists(".gv-help"), "?");
		const groups = await js(
			`[...document.querySelectorAll(".gv-help-group")].map((el) => el.textContent)`,
		);
		eq(
			groups,
			[
				"Move",
				"Select",
				"PR",
				"Fold",
				"Snooze",
				"Filter",
				"Command",
				"Other",
				"Commands",
				"On the snooze line",
				"Filter words",
				"Columns",
				"Sections",
			],
			"parts",
		);
		await page.keys("<Escape>");
		ok(!(await exists(".gv-help")), "Escape closes");
		await page.keys("g?");
		ok(await exists(".gv-help"), "g?");
		const legend = await js(
			`[...document.querySelectorAll(".gv-inbox .legend .ex")].map((el) => el.getAttribute("data-tip"))`,
		);
		const help = await js(
			`[...document.querySelectorAll(".gv-help .ex")].map((el) => el.getAttribute("data-tip"))`,
		);
		for (const text of legend.filter((t) => !t.startsWith("The ")))
			ok(help.includes(text), `help explains: ${text}`);
		await js(`document.querySelector(".gv-help").scrollTop = 99999; true`);
		const help_tip = await tip(".gv-help .ex[data-tip^='Can be merged']");
		eq(
			help_tip?.text,
			"Can be merged now: approved, required checks passed, no conflicts.",
			"tooltip in the help",
		);
		ok(help_tip?.inside, "inside the window");
		eq(
			await tip('.gv-inbox .ln.cols [data-col="merge"]'),
			null,
			"no tooltip from behind the help",
		);
		await page.keys("g?");
		ok(!(await exists(".gv-help")), "g? closes");
		await page.keys("R");
		ok(
			(await text(".gv-statusline-right")).includes("reading GitHub…"),
			"R reads GitHub again",
		);
		eq((await rows()).length, 26, "the list stays meanwhile");
		await wait(1000);
		ok(!(await text(".gv-statusline-right")).includes("reading"), "done");
		ok(/^Read GitHub at \d\d:\d\d$/.test(await message()), "says so");
	},
);

// The left edge of each header label and of its column's cell on the first
// PR row.
const columns = () =>
	js(`(() => {
		const cells = { ref: "rf", title: "ttl", author: "au", reviews: "revs", ci: "ci", merge: "mg", doc: "dc", size: "sz", age: "ag" };
		const row = document.querySelector(".gv-inbox .ln.pr");
		const out = {};
		for (const [col, cls] of Object.entries(cells)) {
			const head = document.querySelector('.gv-inbox .ln.cols [data-col="' + col + '"]');
			const cell = row.querySelector("." + cls);
			if (!head.getClientRects().length) continue;
			const a = head.getBoundingClientRect(), b = cell.getBoundingClientRect();
			out[col] = Math.abs(a.left - b.left) <= 1 && Math.abs(a.right - b.right) <= 1;
		}
		return out;
	})()`);

check(
	"inbox: header labels line up with their columns at 1440 and 900 px",
	async () => {
		for (const width of [1440, 900]) {
			// Short enough to scroll, for the pinned header.
			await page.size(width, 500);
			await inbox();
			const lined = await columns();
			const expected = Object.fromEntries(
				Object.keys(lined).map((k) => [k, true]),
			);
			eq(lined, expected, `columns at ${width}`);
			eq(
				Object.keys(lined).length,
				width === 900 ? 7 : 9,
				`columns shown at ${width}`,
			);
			await page.keys("4j");
			await js("scrollTo(0, 400)");
			const pinned = await js(
				`document.querySelector(".gv-inbox .ln.cols").getBoundingClientRect().top`,
			);
			eq(pinned, 0, `header pinned at ${width}`);
		}
		await page.size(1280);
	},
);

check(
	"inbox: the block is centred at 1440 and 1920 px; nothing overflows at 900",
	async () => {
		for (const width of [1440, 1920, 900]) {
			await page.size(width);
			await inbox();
			const box = await js(`(() => {
			const r = document.querySelector(".gv-inbox-buf").getBoundingClientRect();
			const w = document.documentElement.clientWidth;
			const lines = [...document.querySelectorAll(".gv-inbox .ln")];
			return {
				centred: Math.abs(r.left - (w - r.right)) <= 1,
				wide: document.documentElement.scrollWidth > w,
				spill: lines.filter((el) => el.scrollWidth > el.clientWidth + 1).length,
			};
		})()`);
			eq(box, { centred: true, wide: false, spill: 0 }, `at ${width}`);
			await page.screenshot(join(shots, `inbox-${width}.png`));
		}
		await page.size(1280);
	},
);

check(
	"inbox: rows are one height; titles sit on the monospace baseline",
	async () => {
		await inbox();
		await page.keys("zR");
		const measured = await js(`(() => {
		const lines = [...document.querySelectorAll(".gv-inbox .ln.pr, .gv-inbox .ln.head, .gv-inbox .ln.cols, .gv-inbox .ln.note, .gv-inbox .ln.blank")];
		const heights = [...new Set(lines.map((el) => el.getBoundingClientRect().height))];
		const baseline = (el) => {
			const probe = document.createElement("span");
			probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
			el.append(probe);
			const y = probe.getBoundingClientRect().top;
			probe.remove();
			return y;
		};
		let worst = 0;
		for (const row of document.querySelectorAll(".gv-inbox .ln.pr")) {
			const mono = baseline(row.querySelector(".rf .rp"));
			const title = row.querySelector(".ttl .tt") ?? row.querySelector(".ttl");
			worst = Math.max(worst, Math.abs(baseline(title) - mono));
			const why = row.querySelector(".why");
			if (why) worst = Math.max(worst, Math.abs(baseline(why) - mono));
		}
		return { heights, worst };
	})()`);
		eq(measured.heights, [22], "one row height");
		ok(measured.worst <= 1, `baseline off by ${measured.worst}px`);
		const fonts = await js(
			`[".ttl", ".rf"].map((s) => getComputedStyle(document.querySelector(".gv-inbox " + s)).fontFamily)`,
		);
		ok(
			fonts[0].startsWith("system-ui") && fonts[1].startsWith("ui-monospace"),
			`title ${fonts[0]}, the rest ${fonts[1]}`,
		);
	},
);

for (const theme of ["light", "dark"])
	check(
		`inbox: tooltips say what a mark means, inside the window (${theme})`,
		async () => {
			await page.size(1440);
			await inbox("inbox--default", { theme });
			for (const [selector, expected] of [
				[
					'.ln.cols [data-col="merge"]',
					"Merge: ◆ ready to merge, ↓ behind the base branch, ⊘ blocked, ⚑ conflicts, ◌ draft",
				],
				[
					'.ln.cols [data-col="age"]',
					"Updated: time since the last activity (when it wakes, for Snoozed)",
				],
				[
					'[data-vim-key="pr:acme/api#418"] .mg',
					"Blocked: changes requested by June Okafor (june)",
				],
				[
					'[data-vim-key="pr:acme/docs#55"] .mg',
					"Behind release/3.2: update the branch first",
				],
				[
					'[data-vim-key="pr:acme/api#420"] .mg',
					"GitHub has not worked out yet whether this can be merged",
				],
				[
					'[data-vim-key="pr:acme/web#1172"] .revs [data-state]',
					"Frontend (acme/frontend): review requested",
				],
				['[data-vim-key="pr:acme/api#415"] .au', "Mira Castell (mira)"],
				['[data-vim-key="pr:acme/web#1185"] .rf', "acme/web#1185"],
				[
					'[data-vim-key="pr:acme/mobile#233"] .tag',
					"Snoozed until new activity; Kai Lindqvist (kai) commented",
				],
				[
					'[data-vim-key="pr:acme/mobile#233"] .sg',
					"Back from snooze: Kai Lindqvist (kai) commented",
				],
				[
					'[data-vim-key="pr:acme/api#412"] .sg',
					"New activity since you last looked",
				],
				['[data-vim-key="pr:acme/infra#77"] .dr', "Draft"],
				['[data-vim-key="pr:acme/docs#58"] .ci', "no checks"],
				[
					'[data-vim-key="pr:acme/api#418"] .dc',
					"Review doc stale: written, but the PR changed since",
				],
				[
					'[data-vim-key="sec:requested"] .h [data-tip]',
					"PRs by others where you are asked to review and have not reviewed since.",
				],
				[
					".legend .ex[data-tip^='No conflicts, but the branch is behind']",
					"No conflicts, but the branch is behind the base branch and must be updated before merging.",
				],
				[
					".legend .ex[data-tip^='This PR was snoozed']",
					"This PR was snoozed and has come back, because its time was up or there was new activity.",
				],
			]) {
				const shown = await tip(`.gv-inbox ${selector}`);
				eq(shown?.text, expected, selector);
				ok(shown.inside, `${selector} inside the window`);
			}
			await page.size(900);
			await inbox("inbox--default", { theme });
			for (const selector of [
				'.ln.cols [data-col="age"]',
				".legend .ex[data-tip^='No conflicts, but GitHub']",
			]) {
				const shown = await tip(`.gv-inbox ${selector}`);
				ok(shown?.inside, `${selector} inside at 900 px`);
			}
			await page.screenshot(join(shots, `inbox-tip-${theme}.png`));
			await page.size(1280);
		},
	);

check(
	"inbox: reviewers that do not fit are behind +N, none cut, at 1440 and 900 px",
	async () => {
		for (const width of [1440, 900]) {
			await page.size(width);
			await inbox();
			const clipped =
				await js(`[...document.querySelectorAll(".gv-inbox .ln.pr .revs")]
				.filter((revs) => {
					const edge = revs.getBoundingClientRect().right + 0.5;
					return revs.scrollWidth > revs.clientWidth ||
						[...revs.children].some((mark) => mark.getBoundingClientRect().right > edge);
				})
				.map((revs) => revs.closest(".ln").getAttribute("data-vim-key"))`);
			eq(clipped, [], `no clipped mark at ${width}`);
			const row = '[data-vim-key="pr:acme/web#1160"] .revs';
			eq(
				await text(row),
				"~me +ola !mira +4",
				`three shown, then +4 at ${width}`,
			);
			eq(
				await tip(`${row} [data-state="approved"]`),
				{ text: "Ola Brandt (ola) approved", inside: true },
				"a shown reviewer keeps its tooltip",
			);
			eq(
				await tip(`${row} .more`),
				{
					text: "Kai Lindqvist (kai) approved\nJune Okafor (june) commented\nnoor: review requested\nDev Ramaswami (dev) approved",
					inside: true,
				},
				`+4 lists the hidden reviewers at ${width}`,
			);
			ok(
				await js(
					`document.querySelector(".gv-tip").getBoundingClientRect().height > 60`,
				),
				"one per line",
			);
		}
		await page.size(1280);
	},
);

check(
	"inbox: the legend is at the bottom, never a stop; no comment markers",
	async () => {
		await inbox();
		await page.keys("zRG");
		eq(await row(), "pr:acme/infra#74", "G stops before the legend");
		const legend = await js(`(() => {
		const lines = [...document.querySelectorAll(".gv-inbox-buf > .ln")];
		const last = lines.slice(-2);
		return {
			last: last.every((el) => el.classList.contains("legend")),
			stops: document.querySelectorAll(".legend[data-vim-stop], .legend [data-vim-stop]").length,
		};
	})()`);
		eq(legend, { last: true, stops: 0 }, "legend");
		await page.keys("?");
		ok(
			!(await text(".gv-inbox")).includes('"'),
			'no " in the buffer or the help',
		);
		ok(!(await text(".gv-inbox")).includes("inbox for"), "no inbox-for line");
	},
);

// Against the cursor row, or (selected) a selected row the cursor is not on.
const contrast = (selected = false) =>
	js(`(() => {
		// Colours as the page resolves them: a probe takes the value, the
		// computed style gives it back in rgb.
		const probe = document.createElement("div");
		document.querySelector(".gv-inbox").append(probe);
		const resolve = (value) => {
			probe.style.color = value;
			const s = getComputedStyle(probe).color;
			const n = s.match(/[\\d.]+/g).map(Number);
			// color-mix() comes back as color(srgb r g b / a), in 0 to 1.
			return s.startsWith("color(") ? [n[0] * 255, n[1] * 255, n[2] * 255, n[3] ?? 1] : [n[0], n[1], n[2], n[3] ?? 1];
		};
		const over = ([r, g, b, a], [R, G, B]) => [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a), 1];
		const luminance = ([r, g, b]) => {
			const c = [r, g, b].map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
			return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
		};
		const ratio = (x, y) => { const [a, b] = [luminance(x), luminance(y)].sort((p, q) => q - p); return (a + 0.05) / (b + 0.05); };
		const bg = resolve("var(--gv-bg)");
		const cursorRow = over(resolve(${selected} ? "var(--gv-selected)" : "var(--gv-cursor)"), bg);
		const color = (el) => over(resolve(getComputedStyle(el).color), cursorRow);
		const row = document.querySelector(${selected} ? ".gv-inbox [data-visual]:not([data-cursor])" : ".gv-inbox [data-cursor]");
		const tag = row.querySelector(".tag");
		const tagBg = over(resolve(getComputedStyle(tag).backgroundColor), cursorRow);
		const out = {
			text: ratio(color(row.querySelector(".rf")), cursorRow),
			title: ratio(color(row.querySelector(".tt")), cursorRow),
			added: ratio(color(row.querySelector(".sz .a")), cursorRow),
			removed: ratio(color(row.querySelector(".sz .d")), cursorRow),
			tag: ratio(over(resolve(getComputedStyle(tag).color), tagBg), tagBg),
			reason: ratio(color(row.querySelector(".why")), cursorRow),
		};
		probe.remove();
		return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Math.round(v * 100) / 100]));
	})()`);

for (const theme of ["light", "dark"])
	check(
		`inbox: cursor-row text, counts and woke tag reach 4.5:1 (${theme})`,
		async () => {
			await inbox("inbox--default", { theme });
			const ratios = await contrast();
			console.log(`     contrast ${theme}: ${JSON.stringify(ratios)}`);
			for (const [what, value] of Object.entries(ratios))
				ok(value >= 4.5, `${what} ${value}`);
		},
	);

for (const theme of ["light", "dark"])
	check(
		`inbox: selected-row text, counts and woke tag reach 4.5:1 (${theme})`,
		async () => {
			await inbox("inbox--default", { theme });
			await page.keys("Vj");
			const ratios = await contrast(true);
			console.log(`     selected contrast ${theme}: ${JSON.stringify(ratios)}`);
			for (const [what, value] of Object.entries(ratios))
				ok(value >= 4.5, `${what} ${value}`);
		},
	);

check(
	"inbox: every story renders; failure, unreachable, truncated, loading",
	async () => {
		await inbox("inbox--empty-section");
		eq(
			await text('[data-vim-key="sec:approved"]'),
			"-Approved (0)",
			"empty section heading",
		);
		eq(
			await text('[data-vim-key="sec:approved"] + .note'),
			"nothing here",
			"nothing here",
		);
		await inbox("inbox--failure");
		eq(
			await text(".gv-inbox-failure"),
			"GitHub: gh: could not reach api.github.com",
			"failure in the status line",
		);
		eq((await rows()).length, 26, "with the list on screen");
		await page.open("inbox--unreachable", {
			ready: ".gv-inbox .note.is-error",
		});
		eq(
			await text(".gv-inbox .note.is-error"),
			"Could not read your pull requests from GitHub: gh: could not reach api.github.com R tries again.",
			"unreachable",
		);
		ok(await exists(".gv-inbox .ln.cols"), "header line there");
		await inbox("inbox--truncated");
		ok(
			(await text(".gv-inbox-buf")).includes(
				"GitHub sent only part of the list: some of your open pull requests are not shown.",
			),
			"truncated",
		);
		await page.open("inbox--loading", { ready: ".gv-inbox .ln.note" });
		eq(
			await text(".gv-inbox .ln.note"),
			"Reading your open pull requests from GitHub…",
			"loading",
		);
		ok(await exists(".gv-inbox .ln.cols"), "frame at once");
		ok(
			(await text(".gv-statusline-right")).includes("reading GitHub…"),
			"status line",
		);
		await page.keys("jkG");
	},
);

check(
	"inbox: a reload brings back the cursor, the folds and the filter",
	async () => {
		await inbox();
		await page.keys("]]za]]j/api<Enter>");
		const before = { row: await row(), rows: await rows() };
		await page.reload({ ready: inboxReady });
		eq({ row: await row(), rows: await rows() }, before, "after a reload");
	},
);

// Keys from a config file (stories built with the app's own checks)

const helpKeys = () =>
	js(
		`[...document.querySelectorAll(".gv-help kbd")].map((el) => el.textContent)`,
	);

check(
	"config keys, inbox: a rebound key works, the one it replaced does not, the help and messages name it",
	async () => {
		await inbox("inbox--keys");
		ok(!(await exists(".gv-keys-error")), "no error box");
		const first = await row();
		await page.keys("j");
		eq(await row(), first, "j no longer moves");
		await page.keys("J");
		ok((await row()) !== first, "J moves down");
		await page.keys("?g?");
		ok(!(await exists(".gv-help")), "? and g? no longer open the help");
		await page.keys("H");
		ok(await exists(".gv-help"), "H opens the help");
		const listed = await helpKeys();
		for (const key of ["J", "H", "k", "Escape"])
			ok(listed.includes(key), `help lists ${key}`);
		for (const key of ["j", "?", "g?", "u"])
			ok(!listed.includes(key), `help does not list ${key}`);
		await page.keys("<Escape>");
		ok(!(await exists(".gv-help")), "Escape closes it");
		// Undo is unbound, so the snooze message names no key for it.
		await page.keys("s");
		await page.type("tomorrow");
		await page.keys("<Enter>");
		await answered();
		ok(
			/^Snoozed acme\/\S+ until .*09:00\.$/.test(await message()),
			`snoozed: ${await message()}`,
		);
	},
);

check(
	"config keys, inbox: a wrong file shows why, and every key is the default",
	async () => {
		await inbox("inbox--keys-wrong");
		eq(
			await text(".gv-keys-error span"),
			'/home/rin/.config/graphvim/config.json: keys.inbox["inbox.hlep"]: not a command of inbox. Every key is the default.',
			"the message",
		);
		const box = await js(`(() => {
			const r = document.querySelector(".gv-keys-error").getBoundingClientRect();
			const status = document.querySelector(".gv-statusline").getBoundingClientRect().top;
			return r.bottom <= status && r.right <= document.documentElement.clientWidth && r.height < 80;
		})()`);
		ok(box, "a small box above the status line");
		const first = await row();
		await page.keys("J");
		eq(await row(), first, "J does nothing");
		await page.keys("j");
		ok((await row()) !== first, "j moves");
		await page.click(".gv-keys-error button");
		ok(!(await exists(".gv-keys-error")), "× closes it");
	},
);

check(
	"config keys, PR page: rebound keys work, the ones they replaced do not, the help and tab bar show them",
	async () => {
		await page.open("review--keys");
		ok(!(await exists(".gv-keys-error")), "no error box");
		eq(
			await js(
				`[...document.querySelectorAll(".gv-tabbar button")].map((b) => b.textContent)`,
			),
			["Overview", "Review", "Risks"],
			"tab bar",
		);
		const release = await page.holdMeta();
		await wait(250);
		eq(
			await js(
				`[...document.querySelectorAll(".gv-tabbar button")].map((b) => b.dataset.key ?? null)`,
			),
			[null, null, "3"],
			"holding ⌘ shows only the key still held with it",
		);
		await release();
		await page.keys("<M-2>");
		eq(await activeTab(), "Overview", "⌘2 no longer picks a tab");
		await page.keys("<A-2>");
		eq(await activeTab(), "Review", "Alt-2 does");
		await page.keys("<M-1>");
		eq(await activeTab(), "Review", "tab 1 has no key");
		await page.keys("]u");
		await page.keys("x");
		eq(await count(".gv-hunk.is-reviewed"), 0, "x no longer marks");
		await page.keys("X");
		eq(await count(".gv-hunk.is-reviewed"), 1, "X marks the hunk reviewed");
		await page.keys("g?");
		ok(!(await exists(".gv-help")), "g? no longer opens the help");
		await page.keys("H");
		const listed = await helpKeys();
		for (const key of ["X", "H", "Alt-2", "Home", "Meta-3"])
			ok(listed.includes(key), `help lists ${key}`);
		for (const key of ["x", "g?", "gg", "Meta-1", "Ctrl-1", "Meta-2"])
			ok(!listed.includes(key), `help does not list ${key}`);
		await page.keys("<Escape>");
		await page.keys("5j<Home>");
		eq(await index(), 0, "Home goes to the first row");
	},
);

check(
	"config keys, PR page: a wrong file shows why, and every key is the default",
	async () => {
		await page.open("review--keys-wrong");
		const error = await text(".gv-keys-error span");
		ok(
			error.startsWith(
				'/home/rin/.config/graphvim/config.json: keys.review["ui.help"] "g": runs at once, so "gg" (vim move.first) could never be typed',
			) && error.endsWith(". Every key is the default."),
			`the message: ${error}`,
		);
		const release = await page.holdMeta();
		await wait(250);
		eq(
			await js(`document.querySelector(".gv-tabbar button").dataset.key`),
			"1",
			"defaults in the tab bar",
		);
		await release();
		await page.keys("g?");
		ok(await exists(".gv-help"), "g? opens the help");
	},
);

// The html block: the author's markup in a sandboxed frame.

// Asks the fixture's script inside the frame what the sandbox let it do;
// with grow, it first adds 300 px of content.
const probe = (grow = false) =>
	js(`new Promise((resolve) => {
		const frame = document.querySelector(".gv-html iframe");
		const on = (event) => {
			if (event.source !== frame.contentWindow || !event.data?.probe) return;
			removeEventListener("message", on);
			resolve(event.data.probe);
		};
		addEventListener("message", on);
		frame.contentWindow.postMessage({ probe: true, grow: ${grow} }, "*");
	})`);
const frameHeight = () =>
	js(
		`document.querySelector(".gv-html iframe").getBoundingClientRect().height`,
	);

check(
	"html block: no network, no page, no storage; the page's theme",
	async () => {
		await page.open("blocks-html--default");
		eq(
			await js(
				`document.querySelector(".gv-html iframe").getAttribute("sandbox")`,
			),
			"allow-scripts",
			"sandbox",
		);
		const light = await probe();
		eq(light.fetch, "blocked", "fetch");
		eq(light.parent, "blocked", "parent.document");
		eq(light.storage, "blocked", "localStorage");
		eq(light.scheme, "light", "light scheme");
		eq(light.background, "rgb(34, 91, 206)", "--gv-accent in light");
		await js(`document.documentElement.dataset.theme = "dark"`);
		await wait(100);
		const dark = await probe();
		eq(dark.scheme, "dark", "dark scheme after the switch");
		eq(dark.background, "rgb(82, 168, 255)", "--gv-accent in dark");
	},
);

check(
	"html block: the frame follows its content's height, up to 70% of the window",
	async () => {
		await page.open("blocks-html--default");
		await wait(200);
		const before = await frameHeight();
		ok(before > 120 && before < 260, `fits the chart: ${before}`);
		await probe(true);
		await wait(200);
		const after = await frameHeight();
		ok(
			Math.abs(after - before - 300) < 4,
			`grew by 300 px: ${before} -> ${after}`,
		);
		await page.open("blocks-html--fixed-height");
		await wait(200);
		eq(await frameHeight(), 300, "the height it asks for");
	},
);

check(
	"html block: Enter on its head focuses the frame, Escape gives the keys back",
	async () => {
		await page.open("blocks-html--default");
		eq(await at(), "story/delays:head", "cursor on the head");
		await page.keys("<Enter>");
		eq(await focused(), "iframe.gv-html-frame", "the frame has focus");
		eq(
			await message(),
			"HTML: Esc to leave",
			"the status line says how to leave",
		);
		await page.keys("g?");
		ok(!(await exists(".gv-help")), "g? goes to the frame, not the page");
		await page.keys("<Escape>");
		ok((await focused()) !== "iframe.gv-html-frame", "the frame lost focus");
		eq(await at(), "story/delays:head", "cursor back on the head");
		await page.keys("g?");
		ok(await exists(".gv-help"), "g? reaches the page again");
	},
);

// The agent chat, with a scripted agent (fixtures/chat.ts).

const chatSent = () => js("window.graphvimChat.sent");
const chatAnswered = (n) =>
	page.waitFor(
		`document.querySelectorAll(".gv-chat-turn[data-status=completed], .gv-chat-turn[data-status=failed], .gv-chat-turn[data-status=interrupted]").length >= ${n}`,
		5000,
	);
const cursorLine = () =>
	js(`(() => {
		const el = document.querySelector(".gv-main [data-cursor]");
		return el && { path: el.getAttribute("data-path"), line: Number(el.getAttribute("data-line")) };
	})()`);

check(
	"chat: gc opens it on the composer, a message carries the cursor's place, the answer streams in with its tool, blocks and citation",
	async () => {
		await page.open("chat--default");
		await page.keys("<M-2>");
		await page.keys("4j");
		const line = await cursorLine();
		ok(line?.path, `the cursor is on a diff line: ${JSON.stringify(line)}`);
		ok(!(await exists(".gv-chat")), "closed at first");
		await page.keys("gc");
		ok(await exists(".gv-chat[data-mode=panel]"), "gc opens the panel");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		await page.type("does it retry on 429? table cite");
		await page.keys("<Enter>");
		eq(
			await js(`document.querySelector(".gv-chat-input").value`),
			"",
			"Enter sends and clears",
		);
		await chatAnswered(1);
		const [sent] = await chatSent();
		eq(sent.text, "does it retry on 429? table cite", "the text");
		eq(
			[sent.context.tab, sent.context.path, sent.context.lines],
			["review", line.path, [line.line, line.line]],
			"the cursor's tab and line",
		);
		eq(
			await text(".gv-chat-you"),
			"does it retry on 429? table cite",
			"the message",
		);
		eq(
			(await text(".gv-chat-tool summary")).trim(),
			"Read src/server/upload.ts",
			"the tool row",
		);
		ok((await text(".gv-chat-text")).includes("429"), "the answer's text");
		ok(
			await exists(".gv-chat-text strong"),
			"rendered as markdown once complete",
		);
		ok(
			await exists(".gv-chat-blocks .gv-block[data-block=table]"),
			"the table block, through the review's view",
		);
		eq(
			(await text(".gv-chat-cites button")).trim(),
			"upload.ts:20 ↗",
			"the citation",
		);
		ok(
			await js(
				`document.querySelector(".gv-review").getBoundingClientRect().right <= document.querySelector(".gv-chat").getBoundingClientRect().left + 1`,
			),
			"the page makes room for the panel",
		);
	},
);

check(
	"chat: Esc and Ctrl-h go back to the page, Ctrl-l comes back, go jumps to the cited line, gc closes it",
	async () => {
		await page.open("chat--default");
		await page.keys("<M-2>gc");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		await page.type("cite it");
		await page.keys("<Enter>");
		await chatAnswered(1);
		await page.keys("<Escape>");
		ok(
			(await focused()) !== "textarea.gv-chat-input",
			"Esc leaves the composer",
		);
		ok(await exists(".gv-chat"), "the panel stays open");
		const before = await index();
		await page.keys("j");
		eq(await index(), before + 1, "j moves the page's cursor");
		await page.keys("<C-l>");
		eq(
			await focused(),
			"textarea.gv-chat-input",
			"Ctrl-l focuses the composer",
		);
		await page.keys("<C-h>");
		ok((await focused()) !== "textarea.gv-chat-input", "Ctrl-h leaves it");
		await page.keys("go");
		eq(
			await cursorLine(),
			{ path: "src/server/upload.ts", line: 20 },
			"go jumps to the cited line",
		);
		eq(await message(), "src/server/upload.ts:20", "and says where");
		await page.keys("gc");
		ok(!(await exists(".gv-chat")), "gc closes the panel");
		await page.keys("<C-l>");
		ok(
			(await focused()) !== "textarea.gv-chat-input",
			"Ctrl-l does nothing while closed",
		);
	},
);

check(
	"chat: Ctrl-c stops a turn, a failed turn says why, the harness picker changes the agent",
	async () => {
		await page.open("chat--default");
		await page.keys("gc");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		await page.type("slow one");
		await page.keys("<Enter>");
		await page.waitFor(`document.querySelector(".gv-chat-stop")`);
		ok(await exists(".gv-chat-working"), "says it is working");
		await page.keys("<C-c>");
		await chatAnswered(1);
		eq(await text(".gv-chat-stopped"), "stopped", "the turn is marked stopped");
		ok(!(await exists(".gv-chat-stop")), "no stop button once stopped");
		await page.type("this will fail");
		await page.keys("<Enter>");
		await chatAnswered(2);
		ok(
			(await text(".gv-chat-failed")).includes(
				"claude-agent-acp exited: not signed in",
			),
			"the harness's error",
		);
		await page.click(".gv-model-trigger");
		await page.click(".gv-providers [aria-label=codex]");
		ok(
			(await text(".gv-model-trigger")).includes("GPT 6.3 Astra High"),
			"the new provider's model and reasoning",
		);
	},
);

check(
	"chat: a message sent while the agent works is queued: it can be sent now, edited or removed",
	async () => {
		await page.open("chat--default");
		await page.keys("gc");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		const queued = () =>
			js(
				`[...document.querySelectorAll(".gv-chat-turn[data-status=queued] .gv-chat-you")].map((el) => el.textContent)`,
			);
		for (const text of ["slow one", "second", "third", "fourth"]) {
			await page.type(text);
			await page.keys("<Enter>");
		}
		eq(await queued(), ["second", "third", "fourth"], "in the order sent");
		ok(
			/^\d\d:\d\d$/.test(await text(".gv-chat-queued time")),
			"says when it was sent",
		);
		ok(
			!(await exists(".gv-chat-wait")),
			"only a running turn shows as working",
		);
		await page.click(".gv-chat-queued [aria-label=Remove]");
		eq(await queued(), ["third", "fourth"], "removed");
		await page.type("and more");
		await page.click(".gv-chat-queued [aria-label=Edit]");
		await page.waitFor(
			`document.querySelector(".gv-chat-input").value === "third\\n\\nand more"`,
		);
		eq(await queued(), ["fourth"], "the edited one left the queue");
		await page.click(".gv-chat-queued button");
		await chatAnswered(2);
		eq(
			await js(
				`[...document.querySelectorAll(".gv-chat-turn")].map((el) => [el.querySelector(".gv-chat-you").textContent, el.dataset.status])`,
			),
			[
				["slow one", "interrupted"],
				["fourth", "completed"],
			],
			"sent now, in place of the running turn",
		);
	},
);

check(
	"chat: search, favorite and pick a model and reasoning level without losing the draft",
	async () => {
		await page.open("chat--default");
		await page.keys("gC");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		await page.type("check the tests");
		await page.click(".gv-model-trigger");
		ok(
			!(await exists(".gv-levels")),
			"no reasoning control without provider support",
		);
		await page.click(".gv-providers [aria-label=codex]");
		await page.type("sol");
		eq(await count(".gv-model-name"), 2, "matching models");
		await page.click(".gv-model-star");
		await page.click(".gv-providers [aria-label=Favorites]");
		eq(await count(".gv-model-name"), 1, "only the starred model");
		await page.keys("<ArrowDown><Enter>");
		await page.click(".gv-levels button:nth-of-type(2)");
		ok(
			(await text(".gv-model-trigger")).includes("GPT 6.2 Sol Medium"),
			"the chosen model and level",
		);
		await page.click(".gv-model-trigger");
		await page.keys("<Escape>");
		ok(
			!(await exists(".gv-model-menu")) &&
				(await exists(".gv-chat[data-mode=full]")),
			"Escape closes only the picker",
		);
		eq(
			await js(`document.querySelector(".gv-chat-input").value`),
			"check the tests",
			"the draft",
		);
		await page.click(".gv-chat-send");
		await chatAnswered(1);
		eq((await chatSent())[0].text, "check the tests", "the send button");
	},
);

check(
	"chat: gC is the whole page and holds the page's keys back; Esc goes back",
	async () => {
		await page.open("chat--default");
		const before = await index();
		await page.keys("gC");
		ok(await exists(".gv-chat[data-mode=full]"), "full screen");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		await js(`document.activeElement.blur()`);
		await page.keys("j");
		eq(await index(), before, "j does not move the hidden page");
		eq(
			await focused(),
			"textarea.gv-chat-input",
			"a key typed goes to the composer",
		);
		await page.keys("<Escape>");
		ok(await exists(".gv-chat[data-mode=panel]"), "Esc goes back to the panel");
		ok((await focused()) !== "textarea.gv-chat-input", "with the page focused");
		await page.keys("j");
		eq(await index(), before + 1, "the page's keys work again");
	},
);

check(
	"chat: in full screen the tab bar stays, and gC, gt and the tab keys leave it",
	async () => {
		await page.open("chat--default");
		await page.keys("gC");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		ok(
			await js(
				`document.querySelector(".gv-tabbar").getBoundingClientRect().bottom <= document.querySelector(".gv-chat").getBoundingClientRect().top + 1`,
			),
			"the tab bar shows above the chat",
		);
		await js(`document.activeElement.blur()`);
		await page.keys("gC");
		ok(await exists(".gv-chat[data-mode=panel]"), "gC goes back to the panel");
		await page.keys("gC");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		await js(`document.activeElement.blur()`);
		eq(await activeTab(), "Description", "on the first tab");
		await page.keys("gt");
		ok(await exists(".gv-chat[data-mode=panel]"), "gt leaves full screen");
		eq(await activeTab(), "Review", "and shows the next tab");
		await page.keys("gC");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		await js(`document.activeElement.blur()`);
		await page.keys("<M-1>");
		eq(await activeTab(), "Description", "a tab key shows that tab");
		ok(await exists(".gv-chat[data-mode=panel]"), "out of full screen");
		await page.keys("gC");
		await page.click(".gv-tabbar button:nth-child(2)");
		ok(
			await exists(".gv-chat[data-mode=panel]"),
			"a click on a tab leaves it too",
		);
		await page.keys("gC");
		await js(`document.activeElement.blur()`);
		await page.keys("gc");
		ok(!(await exists(".gv-chat")), "gc closes the chat");
	},
);

check("chat: a failed checkout says the agent has none, and why", async () => {
	await page.open("chat--default");
	await page.keys("gc");
	ok(!(await exists(".gv-chat-note")), "no note with no failure");
	await page.open("chat--no-checkout");
	await page.keys("gc");
	ok(
		(await text(".gv-chat-note")).startsWith(
			"No checkout of this PR (gh repo clone acme/files",
		),
		"the note",
	);
});

check("chat: ⌘K and the page's ⌘ keys work from the composer", async () => {
	await page.open("chat--default");
	await page.keys("gc");
	await page.waitFor(
		`document.activeElement?.classList.contains("gv-chat-input")`,
	);
	await page.keys("<M-k>");
	ok(await exists(".gv-palette"), "⌘K opens the palette");
	await page.keys("<Escape>");
	await page.keys("<C-l>");
	await page.keys("<C-k>");
	ok(!(await exists(".gv-palette")), "Ctrl-k stays in the composer");
	await page.waitFor(
		`document.activeElement?.classList.contains("gv-chat-input")`,
	);
	await page.keys("<M-2>");
	eq(await activeTab(), "Review", "⌘2 goes to the second tab");
	ok((await focused()) !== "textarea.gv-chat-input", "and leaves the composer");
	await page.keys("gC");
	await page.waitFor(
		`document.activeElement?.classList.contains("gv-chat-input")`,
	);
	await page.keys("<M-k>");
	ok(
		await exists(".gv-chat[data-mode=panel]"),
		"from full screen, back to the panel",
	);
	ok(await exists(".gv-palette"), "with the palette open");
});

check(
	"chat: it opens at its end; Ctrl-d and Ctrl-u scroll it half a page",
	async () => {
		await page.open("chat--long");
		await page.keys("gc");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		const log = `document.querySelector(".gv-chat-log")`;
		ok(
			await js(`${log}.scrollHeight > ${log}.clientHeight * 1.5`),
			"the chat is taller than the panel",
		);
		const end = `${log}.scrollTop + ${log}.clientHeight >= ${log}.scrollHeight - 1`;
		await page.waitFor(end);
		await page.keys("<Escape>");
		await page.keys("gc");
		await page.keys("gc");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		ok(await js(end), "it opens at its end, every time");
		await js(`${log}.scrollTop = 0`);
		const half = await js(`Math.round(${log}.clientHeight / 2)`);
		await page.keys("<C-d>");
		await page.waitFor(`Math.abs(${log}.scrollTop - ${half}) <= 1`);
		ok(
			await js(`document.activeElement?.classList.contains("gv-chat-input")`),
			"from the composer, which keeps focus",
		);
		await page.keys("<C-u>");
		await page.waitFor(`${log}.scrollTop === 0`);
		await page.keys("<Escape>");
		await page.keys("gC");
		await page.waitFor(`document.querySelector(".gv-chat[data-mode=full]")`);
		await js(`document.activeElement.blur()`);
		await js(`${log}.scrollTop = 0`);
		await page.keys("<C-d>");
		await page.waitFor(`${log}.scrollTop > 0`);
		ok(
			await exists(".gv-chat[data-mode=full]"),
			"and in full screen outside the composer, staying there",
		);
	},
);

check(
	"chat: it follows an answer as it streams, and sending goes back to the end",
	async () => {
		await page.open("chat--long");
		await page.keys("gc");
		await page.waitFor(
			`document.activeElement?.classList.contains("gv-chat-input")`,
		);
		const log = `document.querySelector(".gv-chat-log")`;
		const end = `${log}.scrollTop + ${log}.clientHeight >= ${log}.scrollHeight - 1`;
		await page.waitFor(end);
		const sendText = async (text) => {
			const turns = await js(
				`document.querySelectorAll(".gv-chat-turn").length`,
			);
			await page.type(text);
			await page.keys("<Enter>");
			await chatAnswered(turns + 1);
			// The last answer's blocks render a frame after it ends.
			await page.waitFor(end, 1000).catch(() => {});
		};
		await sendText("show me a table and cite it");
		ok(await js(end), "the answer's end shows");
		await page.keys("<C-u>");
		await page.waitFor(`!(${end})`);
		await sendText("and the test file");
		ok(await js(end), "sending from higher up goes back to the end");
		await page.keys("<C-u>");
		const top = await js(`${log}.scrollTop`);
		await page.type("slow table");
		ok(await js(`${log}.scrollTop === ${top}`), "typing does not move it");
	},
);

check(
	"chat: the page tells the agent what it shows, a graph's nodes too",
	async () => {
		await page.open("chat--recipes");
		const last = `window.graphvimChat.screens.at(-1)`;
		await js(
			`[...document.querySelectorAll(".gv-tabbar button")].find((b) => b.textContent.includes("Architecture")).click()`,
		);
		await page.waitFor(`${last}?.graphs?.[0]?.nodes?.length > 0`);
		const screen = await js(last);
		eq(screen.chat, "closed", "with the chat closed");
		eq(screen.blocks, ["architecture"], "the graph block is in view");
		eq(
			screen.graphs[0].block,
			"architecture",
			"the graph is named by its block",
		);
		ok(screen.graphs[0].nodes.includes("client"), "its nodes in view");
		await page.keys("gc");
		await page.waitFor(`${last}?.chat === "panel"`);
		await page.keys("<Escape>");
		await page.keys("gC");
		await page.waitFor(
			`${last}?.chat === "full" && ${last}.graphs.length === 0`,
		);
		const sent = await js("window.graphvimChat.screens.length");
		await page.keys("<Escape>");
		await page.keys("<Escape>");
		await page.waitFor(`${last}?.chat === "panel"`);
		await js(`window.dispatchEvent(new Event("resize"))`);
		await wait(500);
		eq(
			await js("window.graphvimChat.screens.length"),
			sent + 1,
			"an unchanged page is not told again",
		);
	},
);

check("chat: go opens the folds around a cited line", async () => {
	await page.open("chat--default");
	await page.keys("<M-2>");
	ok(
		await exists(
			'[data-fold="review/diff/src/server/limits.test.ts:h7"][data-folded]',
		),
		"the test file starts folded",
	);
	await page.keys("gc");
	await page.waitFor(
		`document.activeElement?.classList.contains("gv-chat-input")`,
	);
	await page.type("where does the test file check the wait?");
	await page.keys("<Enter>");
	await chatAnswered(1);
	await page.keys("<Escape>");
	const from = await at();
	await page.keys("go");
	eq(
		await cursorLine(),
		{ path: "src/server/limits.test.ts", line: 7 },
		"the cursor is on the cited line",
	);
	ok(
		!(await exists(
			'[data-fold="review/diff/src/server/limits.test.ts:h7"][data-folded]',
		)),
		"its fold opened",
	);
	await page.keys("<C-o>");
	eq(await at(), from, "Ctrl-o goes back to where the jump started");
});

check("chat: @ completes a file and sends it as a mention", async () => {
	await page.open("chat--default");
	await page.keys("gc");
	await page.waitFor(
		`document.activeElement?.classList.contains("gv-chat-input")`,
	);
	await page.type("what calls @limi");
	ok(await exists(".gv-chat-mentions button"), "the list opens");
	eq(
		await js(
			`document.querySelector(".gv-chat-mentions button[aria-current] span").textContent`,
		),
		"src/server/limits.ts",
		"the first match",
	);
	await page.keys("<Tab>");
	eq(
		await js(`document.querySelector(".gv-chat-input").value`),
		"what calls @src/server/limits.ts ",
		"Tab picks it",
	);
	ok(!(await exists(".gv-chat-mentions")), "the list closes");
	await page.keys("<Enter>");
	await chatAnswered(1);
	eq(
		(await chatSent())[0].context.mentions,
		["src/server/limits.ts"],
		"sent as a mention",
	);
});

check("chat: gP pins the newest answer as a tab", async () => {
	await page.open("chat--answered");
	await page.keys("gP");
	await wait(50);
	const [tab] = await js("window.graphvimChat.pinned");
	eq(
		[tab.title, tab.blocks.map((b) => [b.type, b.id])],
		["what does this PR change?", [["graph", ""]]],
		"its blocks, with no id, so the tab's write gives new ones",
	);
	ok((await message()).startsWith("Pinned as the tab"), "says so");
	await page.keys("gc");
	ok(
		await exists(".gv-chat-blocks .gv-block[data-block=graph]"),
		"a replayed answer shows its graph",
	);
});

check(
	"tab history: u, Ctrl-r and gb step through an agent's changes",
	async () => {
		await page.open("review--history");
		eq(
			(await text(".gv-history span")).replace(/\s+/g, " "),
			"Change 2 of 2 · 1 block changed",
			"the bar",
		);
		eq(
			await js(
				`[...document.querySelectorAll(".gv-tab:not([hidden]) .gv-block[data-changed]")].map((b) => b.getAttribute("data-block-id"))`,
			),
			["how"],
			"the changed block is marked",
		);
		await page.keys("gb");
		ok(
			(await text(".gv-history span")).startsWith("Before change 2"),
			"gb shows the version before",
		);
		eq(
			await count(".gv-tab:not([hidden]) .gv-block[data-block=section]"),
			0,
			"without the section",
		);
		await page.keys("gb");
		await page.keys("u");
		await wait(50);
		await page.settle();
		ok(
			(await text(".gv-history span")).startsWith("Change 1 of 2"),
			"u undoes a change",
		);
		eq(
			await count(".gv-tab:not([hidden]) .gv-block[data-block=section]"),
			0,
			"the section is gone",
		);
		await page.keys("u");
		await wait(50);
		await page.settle();
		ok(
			(await text(".gv-history span")).includes("before the first change"),
			"and the first",
		);
		await page.keys("u");
		eq(await message(), "Nothing to undo on this tab", "no further");
		await page.keys("<C-r><C-r>");
		await wait(50);
		await page.settle();
		ok(
			(await text(".gv-history span")).startsWith("Change 2 of 2"),
			"Ctrl-r redoes them",
		);
		eq(
			await count(".gv-tab:not([hidden]) .gv-block[data-block=section]"),
			1,
			"the section is back",
		);
	},
);

check(
	"html block: a key the frame was not given is not pressed on the page",
	async () => {
		await page.open("blocks-html--default");
		await js(
			`document.querySelector(".gv-html iframe").contentWindow.postMessage({ probe: true, key: "Ctrl-k" }, "*")`,
		);
		await wait(200);
		ok(
			!(await exists(".gv-palette")),
			"Ctrl-k from the frame does not open the palette",
		);
		await page.keys("<C-k>");
		ok(await exists(".gv-palette"), "Ctrl-k typed on the page does");
	},
);

const server = await serve(root, 6121);
const browser = await launch(9221);
let failed = 0;
try {
	// E2E_ONLY=text runs only the checks whose name holds it.
	const only = process.env.E2E_ONLY;
	for (const [i, { name, run }] of checks.entries()) {
		if (only && !name.includes(only)) continue;
		page = await openPage(browser.cdp, base);
		try {
			await run();
			eq(page.errors, [], "uncaught and console errors");
			console.log(`ok   ${name}`);
		} catch (err) {
			failed++;
			console.log(`FAIL ${name}\n     ${err.message}`);
			await page.screenshot(join(shots, `failed-${i + 1}.png`));
		}
		await page.close();
	}
} finally {
	await browser.close();
	server.close();
}
console.log(
	`\n${checks.length - failed}/${checks.length} checks passed; screenshots in ${shots}`,
);
process.exitCode = failed ? 1 : 0;
