import { createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { engineResult } from "./async.ts";

// An engine whose answers the test gives, in any order.
const controlled = () => {
	const answers = new Map<string, (out: string) => void>();
	const run = (input: string) =>
		new Promise<string>((resolve) => answers.set(input, resolve));
	return { run, answer: (input: string) => answers.get(input)?.(input) };
};
const settle = async () => {
	await Promise.resolve();
	flush();
};

describe("engineResult", () => {
	it("keeps the answer for the latest input when an older one lands later", async () => {
		const engine = controlled();
		const [input, setInput] = createSignal("a");
		const { value } = createRoot(() => ({
			value: engineResult(input, engine.run),
		}));
		flush();
		setInput("b");
		flush();
		engine.answer("b");
		await settle();
		engine.answer("a");
		await settle();
		expect(value()).toBe("b");
	});

	it("writes nothing once its owner is gone", async () => {
		const engine = controlled();
		const { value, dispose } = createRoot((dispose) => ({
			value: engineResult(() => "a", engine.run),
			dispose,
		}));
		flush();
		dispose();
		engine.answer("a");
		await settle();
		expect(value()).toBeUndefined();
	});
});
