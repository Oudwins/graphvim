import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatHost } from "./host.ts";
import { Picker } from "./Picker.tsx";
import { type ChatView, emptyChat } from "./reducer.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const fn of cleanups.splice(0)) fn();
});

const settle = async () => {
	for (let i = 0; i < 5; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		flush();
	}
};

// A picker on a chat whose setAgent is held until the test answers it.
const mount = () => {
	const [view, setView] = createSignal<ChatView>({
		...emptyChat,
		chat: {
			harness: "claude",
			status: "idle",
			model: "opus",
			models: [
				{ id: "opus", name: "Opus" },
				{ id: "sonnet", name: "Sonnet" },
			],
		},
	});
	let answer = { resolve: () => {}, reject: (_: Error) => {} };
	const setAgent = vi.fn(
		() =>
			new Promise<void>((resolve, reject) => {
				answer = { resolve, reject };
			}),
	);
	const host: ChatHost = {
		view,
		harnesses: () => ["claude"],
		connection: () => "live",
		send: async () => {},
		unqueue: async () => {},
		sendNow: async () => {},
		image: () => "",
		interrupt: async () => {},
		warm: async () => {},
		setAgent,
		screen: async () => {},
		pin: async () => {},
	};
	const onError = vi.fn();
	const root = document.createElement("div");
	document.body.append(root);
	const dispose = render(
		() => <Picker host={host} focusComposer={() => {}} onError={onError} />,
		root,
	);
	cleanups.push(() => {
		dispose();
		root.remove();
	});
	const label = () =>
		root.querySelector(".gv-model-trigger span:last-child")?.textContent;
	const choose = async (name: string) => {
		root.querySelector<HTMLButtonElement>(".gv-model-trigger")?.click();
		await settle();
		[...root.querySelectorAll<HTMLButtonElement>(".gv-model-name")]
			.find((el) => el.textContent?.includes(name))
			?.click();
		await settle();
	};
	return {
		view,
		setView,
		setAgent,
		onError,
		label,
		choose,
		answer: () => answer,
	};
};

describe("Picker", () => {
	it("shows a chosen model at once, and keeps it once the chat has it", async () => {
		const { view, setView, setAgent, label, choose, answer } = mount();
		await settle();
		expect(label()).toBe("Opus");
		await choose("Sonnet");
		expect(label()).toBe("Sonnet");
		expect(setAgent).toHaveBeenCalledWith("claude", "sonnet", undefined);
		setView({ ...view(), chat: { ...view().chat, model: "sonnet" } });
		answer().resolve();
		await settle();
		expect(label()).toBe("Sonnet");
	});

	it("keeps a model chosen back before the first choice reached the chat", async () => {
		const { view, setView, label, choose } = mount();
		await settle();
		await choose("Sonnet");
		// The menu is still open: Opus is picked from it.
		[...document.querySelectorAll<HTMLButtonElement>(".gv-model-name")]
			.find((el) => el.textContent?.includes("Opus"))
			?.click();
		await settle();
		expect(label()).toBe("Opus");
		// The chat takes Sonnet, then Opus.
		setView({ ...view(), chat: { ...view().chat, model: "sonnet" } });
		await settle();
		expect(label()).toBe("Opus");
		setView({ ...view(), chat: { ...view().chat, model: "opus" } });
		await settle();
		expect(label()).toBe("Opus");
	});

	it("goes back to the chat's model and says why when the daemon refuses", async () => {
		const { label, choose, onError, answer } = mount();
		await settle();
		await choose("Sonnet");
		expect(label()).toBe("Sonnet");
		answer().reject(new Error("no such model"));
		await settle();
		expect(label()).toBe("Opus");
		expect(onError).toHaveBeenCalledWith("no such model");
	});
});
