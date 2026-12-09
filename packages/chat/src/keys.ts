import type { Binding } from "@graphvim/vim";

const bind = (
	sequence: string,
	command: string,
	description: string,
): Binding => ({ sequence, command, group: "Chat", description });

// The chat's keys, a group of the config file like the review's. The
// composer's keys work while typing a message, read by its own listener
// (the engine sees no keys in a text field); the others are the page's.
export const CHAT_BINDINGS: Binding[] = [
	bind("gc", "chat.open", "Open the agent chat, or close it"),
	bind("gC", "chat.full", "Full-screen chat, or back"),
	bind("Ctrl-l", "chat.focusRight", "Go to the chat's composer"),
	bind("Ctrl-h", "chat.focusLeft", "In the composer: back to the page"),
	bind("Escape", "chat.leave", "In the composer: back to the page"),
	bind("Ctrl-c", "chat.stop", "In the composer: stop the agent"),
	bind("Ctrl-d", "chat.scrollDown", "In the chat: scroll half a page down"),
	bind("Ctrl-u", "chat.scrollUp", "In the chat: scroll half a page up"),
	bind("go", "chat.jumpCite", "Go to the next line the newest answer cites"),
	bind("gP", "chat.pin", "Make the newest answer a tab"),
];

// The commands whose keys the composer reads.
export const COMPOSER = new Set([
	"chat.focusLeft",
	"chat.leave",
	"chat.stop",
	"chat.scrollDown",
	"chat.scrollUp",
]);
