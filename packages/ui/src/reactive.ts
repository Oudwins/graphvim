import type { Engine, EngineEvent } from "@graphvim/vim";
import { createMemo, createSignal, onCleanup } from "solid-js";

// Drives a Solid accessor off one or more engine events. `read` runs once at
// subscription time, then after every event fires.
export function fromEngine<T>(
	engine: Engine,
	events: readonly EngineEvent[],
	read: () => T,
) {
	const [tick, setTick] = createSignal(0, { equals: false });
	const unsubs = events.map((event) =>
		engine.on(event, () => setTick((t) => t + 1)),
	);
	onCleanup(() => {
		for (const u of unsubs) u();
	});
	return createMemo(() => {
		tick();
		return read();
	});
}
