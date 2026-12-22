import {
	type ChatBuffer,
	type ChatHost,
	createChatBuffer,
	emptyChat,
	reduce,
} from "@graphvim/chat";
import type { ChatEvent, PrKey } from "@graphvim/protocol";
import { createSignal } from "solid-js";
import * as api from "../api/client.ts";
import { prId } from "./store.ts";

// What each PR's chat keeps while the app is open (see ChatHost.buffer).
const buffers = new Map<string, ChatBuffer>();

// The chat host for one PR against the daemon: its event stream, replayed
// from the start, then followed. EventSource reconnects by itself and sends
// the last seq it saw as Last-Event-ID, so the daemon sends only what was
// missed; the reducer drops an event it has. `connect` opens the stream and
// returns the function that closes it.
export function createLiveChatHost(pr: PrKey) {
	const buffer = buffers.get(prId(pr)) ?? createChatBuffer();
	buffers.set(prId(pr), buffer);
	const [view, setView] = createSignal(emptyChat);
	const [harnesses, setHarnesses] = createSignal<readonly string[]>([]);
	const [connection, setConnection] =
		createSignal<ReturnType<ChatHost["connection"]>>("connecting");

	const connect = () => {
		api.agents().then(
			(answer) => setHarnesses(answer.harnesses),
			() => {},
		);
		const source = new EventSource(api.chatEventsUrl(pr));
		source.addEventListener("open", () => setConnection("live"));
		source.addEventListener("error", () => setConnection("offline"));
		source.addEventListener("chat", (e) => {
			if (!(e instanceof MessageEvent)) return;
			const event: ChatEvent = JSON.parse(e.data);
			setView((current) => reduce(current, event));
		});
		return () => source.close();
	};

	const host: ChatHost = {
		view,
		harnesses,
		connection,
		send: (turn) => api.sendTurn(pr, turn),
		unqueue: (turn) => api.unqueueTurn(pr, turn),
		sendNow: (turn) => api.sendTurnNow(pr, turn),
		image: (id) => api.chatImageUrl(pr, id),
		interrupt: () => api.interrupt(pr),
		warm: () => api.warmChat(pr),
		setAgent: (harness, model, reasoning) =>
			api.setAgent(pr, { harness, model, reasoning }),
		buffer,
		screen: (screen) => api.putScreen(pr, screen),
		pin: (tab) =>
			api.pin(pr, tab.id, { title: tab.title, blocks: [...tab.blocks] }),
	};
	return { host, connect };
}
