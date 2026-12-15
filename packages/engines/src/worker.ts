import { highlight, warmHighlighter } from "./core/highlight";
import { layout } from "./core/layout";
import { markdown } from "./core/markdown";
import { signature } from "./core/signature";
import type { WorkerRequest } from "./types";

const handlers = { markdown, highlight, layout, signature };

// The worker starts before a page needs it (see the app's main): the
// highlighter gets ready meanwhile.
warmHighlighter();

declare const self: {
	postMessage(data: unknown): void;
	addEventListener(
		type: "message",
		handler: (e: MessageEvent<WorkerRequest>) => void,
	): void;
};

self.addEventListener("message", async (e) => {
	const { id, method, args } = e.data;
	try {
		const result = await handlers[method](args as never);
		self.postMessage({ id, result });
	} catch (err) {
		self.postMessage({
			id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
});
