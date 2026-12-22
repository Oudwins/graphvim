import type { Block, Screen, TurnInput } from "@graphvim/protocol";
import type { ChatView } from "./reducer.ts";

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
	// Tells the daemon what the page shows, for the agent's screen tool.
	screen(screen: Screen): Promise<void>;
	// Puts blocks as a new tab of the review document (gP).
	pin(tab: {
		id: string;
		title: string;
		blocks: readonly Block[];
	}): Promise<void>;
};
