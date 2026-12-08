import type { Snapshot } from "@graphvim/protocol";
import { createViewStorage } from "@graphvim/review";
import * as api from "../api/client.ts";

// The page's view state of one PR, kept by the daemon (see
// createViewStorage). A write the daemon refuses is dropped: one for another
// generation of the PR (the document of the new one follows) or for a PR it
// no longer has (the page says "gone") silently, any other with a message.
// A write that does not get through is tried again, and reported once until
// one does. `listen` sends what waits as the page goes away (pagehide), and
// once more when it stops listening.
export function createPrStorage(
	initial: Pick<Snapshot, "pr" | "view">,
	fail: (message: string) => ((() => void) | undefined)[],
) {
	const pr = initial.pr.key;
	let withdraw: ReturnType<typeof fail> | undefined;
	const view = createViewStorage(initial, async (input, keepalive) => {
		try {
			const written = await api.patchView(pr, input, keepalive);
			for (const take of withdraw?.splice(0) ?? []) take?.();
			withdraw = undefined;
			return written;
		} catch (err) {
			const message = `could not save the view: ${err instanceof Error ? err.message : err}`;
			if (err instanceof api.ApiError && err.status < 500) {
				if (err.status !== 404 && err.status !== 409) fail(message);
				return undefined;
			}
			withdraw ??= fail(message);
			throw err;
		}
	});
	const hide = () => view.flush(true);
	const listen = () => {
		window.addEventListener("pagehide", hide);
		return () => {
			window.removeEventListener("pagehide", hide);
			hide();
		};
	};
	return { ...view, listen };
}
