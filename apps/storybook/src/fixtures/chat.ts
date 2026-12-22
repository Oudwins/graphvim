import { type ChatHost, emptyChat, reduce } from "@graphvim/chat";
import type {
	ChatEvent,
	ChatItem,
	ChatState,
	Screen,
	TurnContext,
	TurnInput,
} from "@graphvim/protocol";
import { createSignal } from "solid-js";

type Step = Omit<ChatEvent, "seq" | "at" | "turn">;

// What the scripted agent answers. Every message gets a tool call, then
// streamed text; "table" adds blocks, "cite" a citation of the 429 branch,
// "fail" ends the turn failed and "slow" waits until stopped.
const answer = (text: string): Step[] => {
	const steps: Step[] = [
		{
			type: "item.started",
			item: {
				id: "read",
				kind: "tool",
				tool: "read",
				title: "Read src/server/upload.ts",
				status: "in_progress",
			},
		},
		{
			type: "item.completed",
			item: {
				id: "read",
				kind: "tool",
				tool: "read",
				title: "Read src/server/upload.ts",
				status: "completed",
				input: '{"path":"src/server/upload.ts"}',
				output: "upload.post(...)",
			},
		},
		{ type: "item.started", item: { id: "a", kind: "text" } },
		{ type: "item.delta", itemId: "a", text: "Yes: a full bucket " },
		{
			type: "item.delta",
			itemId: "a",
			text: "answers **429** with `Retry-After`.",
		},
		{
			type: "item.completed",
			item: {
				id: "a",
				kind: "text",
				text: "Yes: a full bucket answers **429** with `Retry-After`.",
			},
		},
	];
	if (text.includes("table"))
		steps.push({
			type: "item.completed",
			item: {
				id: "blocks",
				kind: "blocks",
				blocks: [
					{
						id: "codes",
						type: "table",
						columns: ["Status", "When"],
						rows: [
							["401", "no user"],
							["429", "the bucket is empty"],
						],
					},
				],
			},
		});
	if (text.includes("test file"))
		steps.push({
			type: "item.completed",
			item: {
				id: "cite-test",
				kind: "cite",
				refs: [
					{ path: "src/server/limits.test.ts", side: "RIGHT", lines: [7, 7] },
				],
			},
		});
	else if (text.includes("cite"))
		steps.push({
			type: "item.completed",
			item: {
				id: "cite",
				kind: "cite",
				refs: [
					{ path: "src/server/upload.ts", side: "RIGHT", lines: [20, 20] },
				],
			},
		});
	if (text.includes("fail"))
		steps.push({
			type: "turn.ended",
			status: "failed",
			error: "claude-agent-acp exited: not signed in",
		});
	else if (!text.includes("slow"))
		steps.push({ type: "turn.ended", status: "completed" });
	return steps;
};

// A chat host whose agent is the script above, run in memory: the events
// arrive as the daemon would send them, 40 ms apart. What the page sends
// is kept on window.graphvimChat for the e2e checks.
export function createFixtureChat(
	options: { history?: { text: string; items: ChatItem[] }[] } = {},
): ChatHost {
	let seq = 0;
	let turns = 0;
	const catalog = new Map([
		[
			"claude",
			[
				{ id: "sonnet", name: "Claude Sonnet 5.5" },
				{ id: "opus", name: "Claude Opus 5.5" },
			],
		],
		[
			"codex",
			[
				"6.3 Astra",
				"6.2 Sol",
				"6.2 Astra",
				"6.1 Terra",
				"6.1 Sol",
				"6.0 Astra",
				"6.0 Luna",
			].map((name) => ({
				id: `gpt-${name.toLowerCase().replace(" ", "-")}`,
				name: `GPT ${name}`,
			})),
		],
		["cursor", [{ id: "composer", name: "Composer 2.5" }]],
	]);
	const agent = (harness: string, model = "", reasoning?: string) => {
		const models = catalog.get(harness);
		const levels =
			harness === "codex"
				? ["Low", "Medium", "High", "Extra High", "Max", "Ultra"].map(
						(name) => ({ id: name.toLowerCase(), name }),
					)
				: undefined;
		return {
			harness,
			model: model || models?.[0]?.id,
			models,
			levels,
			reasoning: reasoning || (levels ? "high" : undefined),
		};
	};
	let chat: ChatState = { ...agent("claude"), status: "idle" };
	const event = (e: Omit<ChatEvent, "seq" | "at">): ChatEvent => ({
		...e,
		seq: ++seq,
		at: new Date().toISOString(),
	});
	// The chat so far, as a reload replays it, folded before the story
	// renders.
	const replay = [event({ type: "chat.updated", chat })];
	for (const past of options.history ?? []) {
		const turn = `past${++turns}`;
		replay.push(
			event({ type: "turn.started", turn, text: past.text, context: {} }),
			...past.items.map((item) =>
				event({ type: "item.completed", turn, item }),
			),
			event({ type: "turn.ended", turn, status: "completed" }),
		);
	}
	const [view, setView] = createSignal(replay.reduce(reduce, emptyChat));
	const push = (e: Omit<ChatEvent, "seq" | "at">) =>
		setView((v) => reduce(v, event(e)));
	const state = (change: Partial<ChatState>) => {
		chat = { ...chat, ...change };
		push({ type: "chat.updated", chat });
	};
	const sent: { text: string; context: TurnContext }[] = [];
	const pinned: unknown[] = [];
	const screens: Screen[] = [];
	Object.assign(window, { graphvimChat: { sent, pinned, screens } });
	let running: string | undefined;
	// The images sent, as data URLs by the ids the daemon would give them.
	const images = new Map<string, string>();
	// A message as its turn.queued and turn.started carry it.
	const message = ({ id, text, context, images: own = [] }: TurnInput) => ({
		turn: id,
		text,
		context,
		images: own.map(({ mimeType, data }) => {
			const image = `image${images.size + 1}`;
			images.set(image, `data:${mimeType};base64,${data}`);
			return { id: image, mimeType };
		}),
	});
	let queue: ReturnType<typeof message>[] = [];
	const run = async (sent: ReturnType<typeof message>) => {
		const { turn, text } = sent;
		running = turn;
		push({ type: "turn.started", ...sent });
		state({ status: "running" });
		for (const step of answer(text)) {
			await new Promise((resolve) => setTimeout(resolve, 40));
			if (running !== turn) return;
			push({ ...step, turn });
		}
		if (!text.includes("slow")) next(text.includes("fail") ? "failed" : "idle");
	};
	const next = (status: ChatState["status"]) => {
		running = undefined;
		const [first, ...rest] = queue;
		queue = rest;
		if (first) run(first);
		else state({ status });
	};
	const stop = () => {
		if (running)
			push({ type: "turn.ended", turn: running, status: "interrupted" });
		next("idle");
	};
	return {
		view,
		harnesses: () => [...catalog.keys()],
		connection: () => "live",
		send: async (input) => {
			sent.push({ text: input.text, context: input.context });
			const own = message(input);
			if (!running) return run(own);
			queue = [...queue, own];
			push({ type: "turn.queued", ...own });
		},
		unqueue: async (turn) => {
			queue = queue.filter((q) => q.turn !== turn);
			push({ type: "turn.removed", turn });
		},
		sendNow: async (turn) => {
			queue = [
				...queue.filter((q) => q.turn === turn),
				...queue.filter((q) => q.turn !== turn),
			];
			stop();
		},
		image: (id) => images.get(id) ?? "",
		interrupt: async () => {
			for (const { turn } of queue)
				push({ type: "turn.ended", turn, status: "interrupted" });
			queue = [];
			stop();
		},
		setAgent: async (harness, model, reasoning) =>
			state(agent(harness, model, reasoning)),
		// The script's agent is there from the start.
		warm: async () => {},
		screen: async (screen) => {
			screens.push(screen);
		},
		pin: async (tab) => {
			pinned.push(tab);
		},
	};
}
