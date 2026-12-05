import { input } from "./key";
import type {
	EngineInputs,
	EngineMethod,
	EngineOutputs,
	Engines,
} from "./types";

type Invoke = <M extends EngineMethod>(
	method: M,
	args: EngineInputs[M],
) => Promise<EngineOutputs[M]>;

// One call per distinct input: the promise is kept, keyed by the exact input,
// so later calls share its answer. A call that fails is dropped, so the next
// call with that input tries again.
export function makeCached(invoke: Invoke): Engines {
	const results: {
		[M in EngineMethod]: Map<string, Promise<EngineOutputs[M]>>;
	} = {
		markdown: new Map(),
		highlight: new Map(),
		layout: new Map(),
		signature: new Map(),
	};
	const run = <M extends EngineMethod>(method: M, args: EngineInputs[M]) => {
		const slot = results[method];
		const k = input(method, args);
		const cached = slot.get(k);
		if (cached) return cached;
		const p = invoke(method, args);
		slot.set(k, p);
		p.catch(() => slot.delete(k));
		return p;
	};
	return {
		markdown: (input) => run("markdown", input),
		highlight: (input) => run("highlight", input),
		layout: (input) => run("layout", input),
		signature: (input) => run("signature", input),
	};
}
