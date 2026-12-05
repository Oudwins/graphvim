import { makeCached } from "./cache";
import { highlight } from "./core/highlight";
import { layout } from "./core/layout";
import { markdown } from "./core/markdown";
import { signature } from "./core/signature";
import type {
	EngineInputs,
	EngineMethod,
	EngineOutputs,
	WorkerResponse,
} from "./types";

const handlers = { markdown, highlight, layout, signature };

export function createInlineEngines() {
	return makeCached(
		<M extends EngineMethod>(method: M, args: EngineInputs[M]) =>
			handlers[method](args as never) as Promise<EngineOutputs[M]>,
	);
}

// A worker that reports an error or a message it cannot read is taken as
// broken: every call waiting on it fails, and so does every later call.
export function createWorkerEngines({ worker }: { worker: Worker }) {
	let nextId = 0;
	let broken: Error | undefined;
	const pending = new Map<
		number,
		{ resolve: (v: unknown) => void; reject: (e: Error) => void }
	>();
	worker.addEventListener("message", (e: MessageEvent<WorkerResponse>) => {
		const slot = pending.get(e.data.id);
		if (!slot) return;
		pending.delete(e.data.id);
		if ("error" in e.data) slot.reject(new Error(e.data.error));
		else slot.resolve(e.data.result);
	});
	const fail = (e: Event) => {
		broken = new Error(`engines worker failed (${e.type})`);
		worker.terminate();
		for (const slot of pending.values()) slot.reject(broken);
		pending.clear();
	};
	worker.addEventListener("error", fail);
	worker.addEventListener("messageerror", fail);
	const invoke = <M extends EngineMethod>(method: M, args: EngineInputs[M]) =>
		new Promise<EngineOutputs[M]>((resolve, reject) => {
			if (broken) return reject(broken);
			const id = nextId++;
			pending.set(id, {
				resolve: resolve as (v: unknown) => void,
				reject,
			});
			worker.postMessage({ id, method, args });
		});
	return makeCached(invoke);
}
