import type { Block, Screen, TurnInput } from "@graphvim/protocol";
import { createSignal, runWithOwner } from "solid-js";
import type { ChatView } from "./reducer.ts";

// An image pasted or dropped in the composer: its type, its bytes in
// base64, and both as a data URL to preview it.
export type Attachment = { mimeType: string; data: string; url: string };

export type Mode = "closed" | "panel" | "full";

// How a PR's chat shows, and the message begun and not sent. The app keeps
// one per PR, so they outlive the page: owned by no computation.
export const createChatBuffer = () =>
	runWithOwner(null, () => {
		const [mode, setMode] = createSignal<Mode>("closed");
		const [draft, setDraft] = createSignal("");
		const [attached, setAttached] = createSignal<readonly Attachment[]>([]);
		return { mode, setMode, draft, setDraft, attached, setAttached };
	});
export type ChatBuffer = ReturnType<typeof createChatBuffer>;

// Everything the chat needs from outside itself, for one PR's chat. The
// accessors are expected to be reactive.
export type ChatHost = {
	// The chat, folded from the daemon's events.
	view(): ChatView;
	// The harnesses the config names, the default first.
	harnesses(): readonly string[];
	// Whether the chat's event stream is open.
	connection(): "connecting" | "live" | "offline";
	// Each resolves once the daemon took it; what follows arrives in view.
	// A message's id, the page's, is its turn's.
	send(turn: TurnInput): Promise<void>;
	// A queued message, by its turn's id: taken back, or run now, ahead of
	// the others, which stops the running turn. Refused once its turn came.
	unqueue(turn: string): Promise<void>;
	sendNow(turn: string): Promise<void>;
	// The URL of an image sent in the chat, by its id.
	image(id: string): string;
	interrupt(): Promise<void>;
	// Starts the agent ahead of the first message, so its models show.
	warm(): Promise<void>;
	setAgent(harness: string, model: string, reasoning?: string): Promise<void>;
	// Absent: the chat starts closed and empty at every visit.
	buffer?: ChatBuffer;
	// Tells the daemon what the page shows, for the agent's screen tool.
	screen(screen: Screen): Promise<void>;
	// Puts blocks as a new tab of the review document (gP).
	pin(tab: {
		id: string;
		title: string;
		blocks: readonly Block[];
	}): Promise<void>;
};
