import type {
	ChatEvent,
	ChatImage,
	ChatItem,
	ChatState,
	TurnContext,
} from "@graphvim/protocol";

// One message and what the agent did with it. "queued": it waits for the
// running turn to end. "removed": taken back while queued, so not shown.
// "waiting": its turn began, nothing back yet (the agent starting).
export type Turn = {
	readonly id: string;
	readonly text: string;
	readonly context: TurnContext;
	// The images sent with it, as the daemon keeps them; a message the
	// daemon has not brought back yet shows its own as previews (data URLs).
	readonly images: readonly ChatImage[];
	readonly previews?: readonly string[];
	readonly items: readonly ChatItem[];
	readonly status:
		| "queued"
		| "removed"
		| "waiting"
		| "running"
		| NonNullable<ChatEvent["status"]>;
	readonly error?: string;
	// When the daemon queued it; until it says so, nothing can be done to it.
	readonly sent?: number;
	readonly started?: number;
	readonly duration?: number;
	// The ids of its items whose text is still arriving.
	readonly streaming: ReadonlySet<string>;
};

// The chat as the page shows it: the daemon's events folded, in order.
export type ChatView = {
	readonly chat: ChatState;
	readonly turns: readonly Turn[];
	// The last event folded; an event at or before it was seen already.
	readonly seq: number;
};

export const emptyChat: ChatView = {
	chat: { harness: "", status: "idle" },
	turns: [],
	seq: 0,
};

const changeTurn = (
	view: ChatView,
	id: string | undefined,
	change: (turn: Turn) => Turn,
) => ({
	...view,
	turns: view.turns.map((turn) => (turn.id === id ? change(turn) : turn)),
});

const without = (set: ReadonlySet<string>, id: string) => {
	if (!set.has(id)) return set;
	const next = new Set(set);
	next.delete(id);
	return next;
};

// Puts item in the turn: replacing the one with its id, else last.
const putItem = (turn: Turn, item: ChatItem): Turn => {
	const at = turn.items.findIndex((i) => i.id === item.id);
	const items =
		at < 0
			? [...turn.items, item]
			: turn.items.map((i, n) => (n === at ? item : i));
	return { ...turn, items, status: running(turn) };
};

const running = (turn: Turn) =>
	turn.status === "waiting" ? "running" : turn.status;

// The message a turn.queued or turn.started carries.
const sentTurn = (e: ChatEvent) => ({
	id: e.turn ?? "",
	text: e.text ?? "",
	context: e.context ?? {},
	images: e.images ?? [],
	items: [],
	streaming: new Set<string>(),
});

// Folds one event into the view. Events come in seq order; one already
// folded (sent again after a reconnect) changes nothing.
export function reduce(view: ChatView, e: ChatEvent): ChatView {
	if (e.seq <= view.seq) return view;
	const next = { ...view, seq: e.seq };
	switch (e.type) {
		case "chat.updated":
			return e.chat ? { ...next, chat: e.chat } : next;
		case "turn.queued":
			return {
				...next,
				turns: [
					...view.turns,
					{ ...sentTurn(e), status: "queued", sent: Date.parse(e.at) },
				],
			};
		case "turn.removed":
			return changeTurn(next, e.turn, (turn) => ({
				...turn,
				status: "removed",
			}));
		case "turn.started": {
			// The queued ones stay last, in case it was sent ahead of them.
			const others = view.turns.filter((turn) => turn.id !== e.turn);
			return {
				...next,
				turns: [
					...others.filter((turn) => turn.status !== "queued"),
					{ ...sentTurn(e), status: "waiting" },
					...others.filter((turn) => turn.status === "queued"),
				],
			};
		}
		case "turn.ended":
			return changeTurn(next, e.turn, (turn) => ({
				...turn,
				status: e.status || "completed",
				error: e.error,
				duration: turn.started
					? Math.max(0, Math.floor((Date.parse(e.at) - turn.started) / 1000))
					: undefined,
				streaming: new Set(),
			}));
		case "item.started": {
			const item = e.item;
			if (!item) return next;
			return changeTurn(next, e.turn, (turn) => {
				// The agent can take a while to start before its first activity.
				const put = putItem(
					{ ...turn, started: turn.started ?? Date.parse(e.at) },
					item,
				);
				return item.kind === "text" || item.kind === "reasoning"
					? { ...put, streaming: new Set(turn.streaming).add(item.id) }
					: put;
			});
		}
		case "item.delta":
			return changeTurn(next, e.turn, (turn) => {
				const id = e.itemId ?? "";
				const item = turn.items.find((i) => i.id === id) ?? {
					id,
					kind: "text",
				};
				return {
					...putItem(turn, { ...item, text: (item.text ?? "") + e.text }),
					streaming: new Set(turn.streaming).add(id),
				};
			});
		case "item.updated": {
			const item = e.item;
			if (!item) return next;
			return changeTurn(next, e.turn, (turn) => putItem(turn, item));
		}
		case "item.completed": {
			const item = e.item;
			if (!item) return next;
			return changeTurn(next, e.turn, (turn) => ({
				...putItem(turn, item),
				streaming: without(turn.streaming, item.id),
			}));
		}
	}
	return next;
}

// The newest answer's citations and blocks: what go jumps to and gP pins.
export function newest(view: ChatView) {
	for (const turn of [...view.turns].reverse()) {
		const cites = turn.items.flatMap((item) => item.refs ?? []);
		const blocks = turn.items.flatMap((item) => item.blocks ?? []);
		const sources = Object.assign(
			{},
			...turn.items.map((item) => item.sources ?? {}),
		);
		const text = turn.items
			.filter((item) => item.kind === "text")
			.map((item) => item.text ?? "")
			.join("\n\n");
		if (cites.length || blocks.length || text)
			return { turn, cites, blocks, sources, text };
	}
	return undefined;
}

// Whether the agent is answering: a turn not ended yet.
export const busy = (view: ChatView) =>
	view.turns.some(
		(turn) =>
			turn.status === "queued" ||
			turn.status === "waiting" ||
			turn.status === "running",
	);
