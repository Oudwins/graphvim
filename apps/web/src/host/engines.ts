import { createWorkerEngines } from "@graphvim/engines/live";
import EnginesWorker from "@graphvim/engines/worker?worker";

let engines: ReturnType<typeof createWorkerEngines> | undefined;

// One worker for the whole app, so results are cached across PRs. The export
// renders through it too, so answers it already has come back at once; the
// file keeps only the results its own pre-render asked for.
export const liveEngines = () => {
	engines ??= createWorkerEngines({ worker: new EnginesWorker() });
	return engines;
};
