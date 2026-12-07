// PROTOTYPE (agent chat in the review). A fake agent harness: no Claude
// Code, no Codex, no daemon, no network. Each prompt replays a scripted turn
// with timers (streamed text, tool calls, an approval, an edit with a diff,
// sometimes an error), shaped after the events a real harness adapter would
// emit (see NOTES.md). The transcript text is invented and generic; it only
// names the current PR's files and title, read at runtime.
import type { Block, Snapshot } from "@graphvim/protocol";
import { createSignal, onCleanup } from "solid-js";
import {
	type Cite,
	citesFor,
	dataFlowTab,
	reviewSection,
	richAnswer,
} from "./authoring.ts";

export const HARNESSES = [
	{ id: "claude", name: "Claude Code", models: ["Opus", "Sonnet", "Haiku"] },
	{ id: "codex", name: "Codex", models: ["gpt-codex", "gpt-codex-mini"] },
	{ id: "acp", name: "Other harness (ACP)", models: ["default"] },
] as const;

export type HarnessId = (typeof HARNESSES)[number]["id"];

export const harnessName = (id: HarnessId) =>
	HARNESSES.find((h) => h.id === id)?.name ?? id;

// A value with a signal beside it. Solid 2 batches writes until the next
// flush, so the plain value is what the script reads back; the signal only
// tells readers it changed.
function box<T>(initial: T) {
	let value = initial;
	const [version, bump] = createSignal(0);
	return {
		get: () => {
			version();
			return value;
		},
		peek: () => value,
		set: (next: T) => {
			value = next;
			bump((n) => n + 1);
		},
	};
}

// What the user pointed the agent at: the PR, the tab, the block under the
// cursor (and its file), the files and hunks @-mentioned. Built by
// pr-context.tsx.
export type AgentContext = {
	pr: string;
	tab: string;
	block?: string;
	path?: string;
	mentions?: string[];
};

export type ToolKind = "read" | "search" | "run" | "edit";
export type ToolStatus = "running" | "done" | "denied" | "stopped";
export type DiffLine = { t: "+" | "-" | " "; text: string };
export type Decision = "approve" | "always" | "deny";
export type Status =
	| "idle"
	| "running"
	| "approval"
	| "input"
	| "done"
	| "error"
	| "interrupted";

let ids = 0;
const nextId = (prefix: string) => `${prefix}${++ids}`;

const userItem = (text: string, context?: AgentContext) => ({
	kind: "user" as const,
	id: nextId("u"),
	text,
	context,
});

const assistantItem = () => ({
	kind: "assistant" as const,
	id: nextId("m"),
	text: box(""),
	streaming: box(true),
	// An edit the agent proposes but did not write: Apply / Comment.
	// Rich content in the document's block format (diagrams, tables, code),
	// rendered with the review's own block views; and lines in the diff the
	// answer cites.
	blocks: box<Block[]>([]),
	cites: box<Cite[]>([]),
	// A quick answer: short, shown where it was asked.
	quick: box(false),
	suggestion: box<{ path: string; line: number; diff: DiffLine[] } | undefined>(
		undefined,
	),
});

const toolItem = (tool: ToolKind, title: string, target: string) => ({
	kind: "tool" as const,
	id: nextId("t"),
	tool,
	title,
	target,
	status: box<ToolStatus>("running"),
	output: box(""),
	diff: box<DiffLine[]>([]),
	started: Date.now(),
});

// An approval: a command to run, or (plan mode) the plan to go ahead with.
const approvalItem = (title: string, command: string, plan = false) => ({
	kind: "approval" as const,
	id: nextId("a"),
	title,
	command,
	plan,
	// "auto": allowed without asking, after "Always allow this session".
	state: box<"pending" | Decision | "stopped" | "auto">("pending"),
});

// The agent asks the user something and waits (t3code's "Awaiting input").
const inputItem = (question: string, options: string[]) => ({
	kind: "input" as const,
	id: nextId("q"),
	question,
	options,
	choice: box<number | "pending" | "stopped">("pending"),
});

const planItem = (steps: string[]) => ({
	kind: "plan" as const,
	id: nextId("p"),
	steps: steps.map((text) => ({
		text,
		status: box<"pending" | "active" | "done">("pending"),
	})),
});

const noteItem = (tone: "error" | "interrupted" | "info", text: string) => ({
	kind: "note" as const,
	id: nextId("n"),
	tone,
	text,
});

export type UserItem = ReturnType<typeof userItem>;
export type AssistantItem = ReturnType<typeof assistantItem>;
export type ToolItem = ReturnType<typeof toolItem>;
export type ApprovalItem = ReturnType<typeof approvalItem>;
export type PlanItem = ReturnType<typeof planItem>;
export type NoteItem = ReturnType<typeof noteItem>;
export type InputItem = ReturnType<typeof inputItem>;
export type Item =
	| UserItem
	| AssistantItem
	| ToolItem
	| ApprovalItem
	| PlanItem
	| InputItem
	| NoteItem;

class Interrupted extends Error {}

// Which script a prompt gets, from its words.
// The round-1 scripts (a full turn with tools, approval, edit, error).
type Classic = "explain" | "bugs" | "review" | "error";
export type Script =
	| Classic
	| "pr"
	| "intuition"
	| "author-new"
	| "author-retry"
	| "author-short"
	| "author-section"
	| "rich";
// The three jobs first: quick questions, writing tabs, rich answers.
export const jobFor = (text: string): Script | undefined =>
	/add (a )?section|section to/i.test(text)
		? "author-section"
		: /\b(make|change|add|fix|update|redraw)\b.*\b(diagram|retry path)\b/i.test(
					text,
				)
			? "author-retry"
			: /shorter|bullet/i.test(text)
				? "author-short"
				: /\b(make|create|write)\b.*\btab\b|new tab/i.test(text)
					? "author-new"
					: /intuition|am i right|is it right|right that|correct that|i think/i.test(
								text,
							)
						? "intuition"
						: /what (is|does) (this|the) pr|pr doing|in one line/i.test(text)
							? "pr"
							: /\bshow\b|visuali|at a glance|overview/i.test(text)
								? "rich"
								: undefined;
const scriptFor = (text: string): Classic =>
	/fail|error|crash|ci\b/i.test(text)
		? "error"
		: /bug|risk|wrong|edge/i.test(text)
			? "bugs"
			: /review|summar|write|draft/i.test(text)
				? "review"
				: "explain";

export type Session = ReturnType<typeof createSession>;

export function createSession(options: {
	doc: () => Snapshot;
	title?: string;
	harness?: HarnessId;
	model?: string;
	plan?: boolean;
	// Where tabs the agent writes go (the variant's drafts). Absent: the
	// agent says it cannot write tabs here.
	author?: {
		create(title: string, blocks: Block[], note: string): void;
		revise(blocks: Block[], note: string): boolean;
		section(block: Block, note: string): string | undefined;
	};
}) {
	const items = box<readonly Item[]>([]);
	const status = box<Status>("idle");
	const title = box(options.title ?? "New thread");
	const harness = box<HarnessId>(options.harness ?? "claude");
	const model = box(
		options.model ??
			HARNESSES.find((h) => h.id === harness.peek())?.models[0] ??
			"",
	);
	const plan = box(options.plan ?? false);
	// When the turn running now started, for "Working 4s".
	const startedAt = box(0);
	// Set when a finished turn has not been looked at (D's "needs attention").
	const unseen = box(false);

	let run = 0;
	let timers = new Set<ReturnType<typeof setTimeout>>();
	// The approval or question waiting: how to answer it, and how to give up.
	let answer: ((decision: Decision) => void) | undefined;
	let choose: ((option: number) => boolean) | undefined;
	let abandon: (() => void) | undefined;
	// "Always allow this session" holds for the session's later commands.
	let allowAll = false;
	// The question whose turn failed last, for Retry (a queued one may have
	// started since).
	let failed: { text: string; context?: AgentContext } | undefined;
	const queue = box<readonly { text: string; context?: AgentContext }[]>([]);

	const push = (item: Item) => items.set([...items.peek(), item]);
	const wait = (ms: number, mine: number) =>
		new Promise<void>((resolve, reject) => {
			if (mine !== run) return reject(new Interrupted());
			const timer = setTimeout(() => {
				timers.delete(timer);
				mine === run ? resolve() : reject(new Interrupted());
			}, ms);
			timers.add(timer);
		});
	// Token-ish chunks: one to three words at a time.
	const stream = async (item: AssistantItem, text: string, mine: number) => {
		const words = text.split(/(?<=\s)/);
		for (let i = 0; i < words.length; ) {
			const n = 1 + Math.floor(Math.random() * 3);
			item.text.set(item.text.peek() + words.slice(i, i + n).join(""));
			i += n;
			await wait(18 + Math.random() * 40, mine);
		}
	};
	const tool = async (
		mine: number,
		kind: ToolKind,
		title: string,
		target: string,
		output: string,
		ms = 500,
	) => {
		const item = toolItem(kind, title, target);
		push(item);
		await wait(ms, mine);
		item.output.set(output);
		item.status.set("done");
		return item;
	};
	const ask = (
		mine: number,
		title: string,
		command: string,
		isPlan = false,
	) => {
		const item = approvalItem(title, command, isPlan);
		push(item);
		if (allowAll && !isPlan) {
			item.state.set("auto");
			return Promise.resolve<Decision>("approve");
		}
		status.set("approval");
		return new Promise<Decision>((resolve, reject) => {
			abandon = () => reject(new Interrupted());
			answer = (decision) => {
				answer = undefined;
				abandon = undefined;
				if (mine !== run) return reject(new Interrupted());
				// A plan is gone ahead with once; only commands are always allowed.
				const taken = isPlan && decision === "always" ? "approve" : decision;
				if (taken === "always") allowAll = true;
				item.state.set(taken);
				status.set("running");
				resolve(decision);
			};
		});
	};
	const question = (mine: number, text: string, options: string[]) => {
		const item = inputItem(text, options);
		push(item);
		status.set("input");
		return new Promise<number>((resolve, reject) => {
			abandon = () => reject(new Interrupted());
			// False when the option is not one of the question's.
			choose = (option) => {
				if (!Number.isInteger(option) || option < 0 || option >= options.length)
					return false;
				choose = undefined;
				abandon = undefined;
				if (mine !== run) {
					reject(new Interrupted());
					return true;
				}
				item.choice.set(option);
				status.set("running");
				resolve(option);
				return true;
			};
		});
	};

	// The three jobs. Quick answers are short and cite the diff; tab
	// writing goes through options.author; rich answers carry blocks.
	const job = async (
		script: Script,
		mine: number,
		context?: AgentContext,
		quick = false,
	) => {
		const doc = options.doc();
		const about =
			context?.path ?? doc.files.find((f) => f.status !== "deleted")?.path;
		const say = async (text: string) => {
			const item = assistantItem();
			item.quick.set(quick);
			push(item);
			await stream(item, text, mine);
			item.streaming.set(false);
			return item;
		};
		const read = (path = about ?? "the PR") =>
			tool(mine, "read", "Read", path, `${60 + path.length * 2} lines`, 280);
		switch (script) {
			case "pr": {
				await read();
				await say(
					`It ${doc.pr.title.charAt(0).toLowerCase()}${doc.pr.title.slice(1)}: ${doc.files.length} files change, mostly ${about ?? "one file"}, with tests beside it. Nothing outside these files is touched.`,
				);
				return;
			}
			case "intuition": {
				await read();
				await tool(
					mine,
					"search",
					"Searched",
					"where the value is checked",
					"2 places",
					380,
				);
				const item = await say(
					"**Partly.** You are right that the value is read before anything checks it, but it is checked a few lines later, so the risk is only on the path that returns early. The second place handles it again.",
				);
				item.cites.set(citesFor(doc, context?.path));
				return;
			}
			case "author-new":
			case "author-retry":
			case "author-short":
			case "author-section": {
				const author = options.author;
				if (!author) {
					await say("I can't write tabs here.");
					return;
				}
				await read();
				if (script === "author-section") {
					const tab = author.section(
						reviewSection(doc),
						"Added a section: two findings with their lines",
					);
					const t = toolItem("edit", "Edited tab", tab ?? "Review");
					push(t);
					await wait(400, mine);
					t.output.set("+1 section, not saved");
					t.status.set("done");
					await say(
						`I added a section, **Agent: things to check**, to the ${tab ?? "Review"} tab. It is highlighted there; keep it or undo it.`,
					);
					return;
				}
				const blocks = dataFlowTab(
					doc,
					script === "author-new"
						? "first"
						: script === "author-retry"
							? "retry"
							: "short",
				);
				const note = {
					"author-new": "First version: intro, diagram, steps, entry code",
					"author-retry": "The diagram shows the retry path",
					"author-short": "Shorter: bullet points, no steps table",
				}[script];
				const t = toolItem("edit", "Wrote tab", "Data flow");
				push(t);
				await wait(500, mine);
				if (script === "author-new") author.create("Data flow", blocks, note);
				else if (!author.revise(blocks, note))
					author.create("Data flow", blocks, note);
				t.output.set(`${note}, not saved`);
				t.status.set("done");
				await say(
					{
						"author-new":
							"I wrote a draft tab, **Data flow**: a short intro, a diagram of the path through the changed files, a table of the steps and the entry code. It is open now; ask for changes, or keep it.",
						"author-retry":
							"The diagram now has the retry path: a refused call waits and comes back to the start. Only the diagram changed (highlighted).",
						"author-short":
							"Shorter: the intro is now bullet points and the steps table is gone (the diagram covers it).",
					}[script],
				);
				return;
			}
			case "rich": {
				await read();
				await tool(
					mine,
					"search",
					"Searched",
					"the changed files",
					`${doc.files.length} files`,
					300,
				);
				const item = await say(
					"The change at a glance: the flow through the changed files, what each one does, the entry code, and the riskiest hunk.",
				);
				item.blocks.set(richAnswer(doc));
				return;
			}
		}
		// A quick question about a block: a short answer about it.
		await read();
		const item = await say(
			context?.block
				? `This ${context.block.split(" ")[0]} is where the new behaviour starts: it reads the value, checks it, and hands it on. The rest of the PR builds on it.`
				: "Short answer: the change is contained, and the tests cover the new path.",
		);
		item.cites.set(citesFor(doc, context?.path).slice(0, 1));
	};

	// The turn's script. File names and the title come from the document.
	// The file asked about (the block's, or the first mentioned) comes first.
	const play = async (
		script: Classic,
		mine: number,
		context?: AgentContext,
	) => {
		const doc = options.doc();
		// Removed files have nothing to guard, so they are never the subject.
		const files = doc.files
			.filter((f) => !f.binary && f.status !== "deleted")
			.map((f) => f.path);
		// A mention is a path, or a path#range naming one hunk.
		const mentioned = (context?.mentions ?? []).map((m) => {
			const [path = "", range] = m.split("#");
			return { path, range };
		});
		const asked = [context?.path, ...mentioned.map((m) => m.path)].find(
			(p) => p && files.includes(p),
		);
		const removed =
			context?.path && !files.includes(context.path) ? context.path : undefined;
		const first = asked ?? files[0] ?? "src/index.ts";
		const second = files.find((f) => f !== first) ?? first;
		const test = files.find((f) => /test|spec/.test(f)) ?? second;
		const changed = (h: { lines: { t: string }[] }) =>
			h.lines.some((l) => l.t === "+");
		const range = mentioned.find((m) => m.path === first)?.range;
		const hunk =
			doc.hunks.find(
				(h) =>
					h.path === first &&
					range !== undefined &&
					h.header.replace(/\s+/g, "").includes(range),
			) ?? doc.hunks.find((h) => h.path === first && changed(h));
		// The value the answers are about: the first plain identifier on an
		// added line of code (not a keyword, not a comment); the guard goes
		// after that line.
		const keywords =
			/^(export|import|class|const|let|var|function|return|private|public|protected|readonly|async|await|new|string|number|boolean|from|type|interface|extends|implements|static|this)$/;
		const candidates = (hunk?.lines ?? []).flatMap((l) => {
			if (l.t !== "+" || !l.text.trim() || /^\s*(\/\/|#|\*|\/\*)/.test(l.text))
				return [];
			const name = (l.text.match(/\b[a-z][A-Za-z0-9_]{3,}\b/g) ?? []).find(
				(w) => !keywords.test(w),
			);
			return name ? [{ line: l, name }] : [];
		});
		const added = candidates[0]?.line ?? hunk?.lines.find((l) => l.t === "+");
		const word =
			candidates[0]?.name ?? first.split("/").pop()?.split(".")[0] ?? "handler";
		const steps = {
			explain: ["Read the changed files", "Trace the call sites", "Summarise"],
			bugs: [
				"Read the changed files",
				"Look for unhandled edge cases",
				"Run the tests",
				"Propose a fix",
			],
			review: ["Read the diff", "Run the tests", "Draft the review"],
			error: ["Read the changed files", "Reproduce the failure"],
		}[script];
		const planned = plan.peek() ? planItem(steps) : undefined;
		if (planned) {
			push(planned);
			// Plan mode: the plan waits for a go-ahead before anything runs.
			await wait(400, mine);
			const go = await ask(
				mine,
				"Plan ready",
				`${steps.length} steps: ${steps.join(" → ")}`,
				true,
			);
			if (go === "deny") {
				const no = assistantItem();
				push(no);
				await stream(
					no,
					"Plan declined; nothing was run. Tell me what to change.",
					mine,
				);
				no.streaming.set(false);
				return;
			}
		}
		// Ticks the plan to the step named (or past the last one).
		const at = (name: string) => {
			const i = steps.indexOf(name);
			step(i < 0 ? steps.length : i);
		};
		const step = (i: number) => {
			if (!planned) return;
			planned.steps.forEach((s, j) => {
				s.status.set(j < i ? "done" : j === i ? "active" : "pending");
			});
		};

		step(0);
		await wait(350, mine);
		await tool(mine, "read", "Read", first, `${80 + first.length * 3} lines`);
		await tool(mine, "read", "Read", second, `${40 + second.length * 2} lines`);
		at(
			{
				explain: "Trace the call sites",
				bugs: "Look for unhandled edge cases",
				review: "Read the diff",
				error: "Reproduce the failure",
			}[script],
		);
		await tool(
			mine,
			"search",
			"Searched",
			`"${word}"`,
			`${3 + (word.length % 5)} matches in ${2 + (word.length % 3)} files`,
			650,
		);

		const intro = assistantItem();
		push(intro);
		if (script === "error") {
			await stream(
				intro,
				`Reproducing the failure around \`${word}\` in ${first}. Starting the test runner with a clean cache… `,
				mine,
			);
			await wait(700, mine);
			intro.streaming.set(false);
			throw new Error(
				"Harness exited (mock): the provider answered 529 overloaded. The turn can be retried.",
			);
		}
		await stream(
			intro,
			{
				explain: `${removed ? `${removed} is removed by this PR; its callers move to ${first}. ` : ""}This PR, "${doc.pr.title}", mostly changes ${first}. The new \`${word}\` path is called from ${second}, so callers now go through one place instead of repeating the check. `,
				bugs: `${removed ? `${removed} is deleted here, so the risk moves to ${first}. ` : ""}Two things stand out in ${first}. First, \`${word}\` is read before it is checked, so an empty value slips through. Second, ${second} retries without a limit. I want to confirm the first with the tests. `,
				review: `I read the diff of "${doc.pr.title}". The change is small and well contained; before drafting I want the tests to run. `,
			}[script],
			mine,
		);
		intro.streaming.set(false);

		at(script === "explain" ? "Summarise" : "Run the tests");
		let denied = false;
		if (script !== "explain") {
			const command = `pnpm vitest run ${test}`;
			const decision = await ask(
				mine,
				`${harnessName(harness.peek())} wants to run a command`,
				command,
			);
			const ran = toolItem("run", "Ran", command);
			push(ran);
			denied = decision === "deny";
			if (denied) {
				ran.status.set("denied");
			} else {
				for (const line of [
					`> vitest run ${test}`,
					"",
					` ✓ ${test} (11 tests) 214ms`,
					script === "bugs"
						? ` × ${test} > rejects an empty ${word} 3ms`
						: ` ✓ ${second} (4 tests) 38ms`,
					"",
					script === "bugs"
						? " Tests  1 failed | 14 passed (15)"
						: " Tests  15 passed (15)",
				]) {
					ran.output.set(`${ran.output.peek()}${line}\n`);
					await wait(160, mine);
				}
				ran.status.set("done");
			}
		}

		// The review asks how it should read before drafting.
		let short = false;
		if (script === "review")
			short =
				(await question(mine, "How should the review read?", [
					"Short: blocking issues only",
					"Full: nits and questions too",
				])) === 0;

		step(steps.length - 1);
		let suggestion:
			| { path: string; line: number; diff: DiffLine[] }
			| undefined;
		if (script !== "explain" && hunk && added) {
			const line = added.n ?? 1;
			const indent = added.text.match(/^\s*/)?.[0] ?? "";
			const diff: DiffLine[] = [
				{ t: " ", text: added.text },
				{ t: "+", text: `${indent}if (!${word}) return; // guard, proposed` },
			];
			const edit = toolItem("edit", "Proposed edit", `${hunk.path}:${line}`);
			push(edit);
			await wait(450, mine);
			edit.diff.set(diff);
			edit.output.set("+1 −0, not written");
			edit.status.set("done");
			suggestion = { path: hunk.path, line, diff };
		}

		const outro = assistantItem();
		push(outro);
		await stream(
			outro,
			{
				explain: `In short:\n- ${first}: the core of the change.\n- ${second}: adapts to the new \`${word}\`.\n- Nothing else depends on the old behaviour, as far as the search shows.\nAsk about a hunk to go deeper.`,
				bugs: denied
					? `Unconfirmed (the test run was denied): an empty \`${word}\` looks accepted from reading ${first}. I proposed a one-line guard above (not written). The retry loop in ${second} is a judgement call; worth a question to the author.`
					: `Confirmed by the failing test: an empty \`${word}\` is accepted. I proposed a one-line guard above (not written). The retry loop in ${second} is a judgement call; worth a question to the author.`,
				review: `Draft review:\n- ${denied ? "Tests not run (denied); reviewed by reading only." : "Looks good overall; the tests pass."}\n- Blocking: an empty \`${word}\` slips through in ${first}.${short ? "" : `\n- Nit: \`${word}\` could use a short comment on why it is checked here.\n- Question: is ${second} meant to keep its old fallback?`}\nI can turn any of these into review comments.`,
			}[script],
			mine,
		);
		outro.suggestion.set(suggestion);
		outro.streaming.set(false);
		step(steps.length);
	};

	const busy = () => ["running", "approval", "input"].includes(status.peek());
	// A message sent while a turn runs waits for it, as in t3code.
	// quick: a quick question (short answer, no long scripts).
	const send = (text: string, context?: AgentContext, quick = false) => {
		if (busy()) {
			queue.set([...queue.peek(), { text, context }]);
			return;
		}
		const mine = ++run;
		push(userItem(text, context));
		if (title.peek() === "New thread")
			title.set(text.length > 40 ? `${text.slice(0, 39)}…` : text);
		status.set("running");
		startedAt.set(Date.now());
		// The queue drains in order, right after the turn ends however it ended.
		const next = () => {
			const [first, ...rest] = queue.peek();
			if (!first) return;
			queue.set(rest);
			send(first.text, first.context);
		};
		const jobScript = jobFor(text);
		const turn =
			jobScript || quick
				? job(jobScript ?? "explain", mine, context, quick)
				: play(scriptFor(text), mine, context);
		turn.then(
			() => {
				if (mine !== run) return;
				status.set("done");
				unseen.set(true);
				next();
			},
			(err: unknown) => {
				if (err instanceof Interrupted || mine !== run) return;
				failed = { text, context };
				push(noteItem("error", err instanceof Error ? err.message : `${err}`));
				status.set("error");
				unseen.set(true);
				next();
			},
		);
	};

	// Stops the turn: timers cleared, what was running marked stopped.
	const interrupt = () => {
		if (!busy()) return;
		run++;
		for (const timer of timers) clearTimeout(timer);
		timers = new Set();
		abandon?.();
		answer = undefined;
		choose = undefined;
		abandon = undefined;
		queue.set([]);
		for (const item of items.peek()) {
			if (item.kind === "tool" && item.status.peek() === "running")
				item.status.set("stopped");
			if (item.kind === "assistant") item.streaming.set(false);
			if (item.kind === "approval" && item.state.peek() === "pending")
				item.state.set("stopped");
			if (item.kind === "input" && item.choice.peek() === "pending")
				item.choice.set("stopped");
		}
		push(noteItem("interrupted", "Interrupted"));
		status.set("interrupted");
	};

	const setHarness = (id: HarnessId, nextModel?: string) => {
		const h = HARNESSES.find((x) => x.id === id);
		if (!h) return;
		harness.set(id);
		model.set(nextModel ?? h.models[0]);
		if (items.peek().length)
			push(noteItem("info", `Switched to ${h.name} · ${model.peek()}`));
	};

	return {
		id: nextId("s"),
		items: items.get,
		status: status.get,
		title: title.get,
		harness: harness.get,
		model: model.get,
		plan: plan.get,
		startedAt: startedAt.get,
		unseen: unseen.get,
		seen: () => unseen.set(false),
		setPlan: (on: boolean) => plan.set(on),
		setModel: (m: string) => model.set(m),
		setHarness,
		send,
		interrupt,
		queued: queue.get,
		// Takes in items from another session (a quick exchange promoted into
		// the full chat).
		adopt: (more: readonly Item[]) => items.set([...items.peek(), ...more]),
		// Takes a queued message back out before it is sent.
		unqueue: (i: number) => queue.set(queue.peek().filter((_, j) => j !== i)),
		// Sends the last question again, with what it was about.
		retry: () => {
			const last = items
				.peek()
				.filter((item) => item.kind === "user")
				.at(-1);
			const again = failed ?? last;
			failed = undefined;
			if (again) send(again.text, again.context);
		},
		// The question waiting's answer; false when none is waiting.
		choose: (option: number) => choose?.(option) ?? false,
		asking: () =>
			items
				.get()
				.filter((item) => item.kind === "input")
				.find((item) => item.choice.get() === "pending"),
		// The pending approval's answer; false when none is waiting.
		decide: (decision: Decision) => {
			if (!answer) return false;
			answer(decision);
			return true;
		},
		pending: () =>
			items
				.get()
				.filter((item) => item.kind === "approval")
				.find((item) => item.state.get() === "pending"),
		dispose: () => {
			run++;
			abandon?.();
			for (const timer of timers) clearTimeout(timer);
		},
	};
}

// "4s" since a time, ticking once a second while the owner lives.
export function useElapsed() {
	const [now, setNow] = createSignal(Date.now());
	const timer = setInterval(() => setNow(Date.now()), 1000);
	onCleanup(() => clearInterval(timer));
	return (start: number) =>
		`${Math.max(0, Math.round((now() - start) / 1000))}s`;
}
