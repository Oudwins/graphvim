import type {
	BaseEvent,
	Checkout,
	DocEvent,
	Live,
	Outbox,
	View,
} from "@graphvim/protocol";
import type { ConnectionState } from "@graphvim/review";

type EventHandlers = {
	snapshot(live: Live): void;
	doc(event: DocEvent): void;
	base(event: BaseEvent): void;
	// The page's view state, written by this page or another one.
	view(view: View): void;
	failure(message: string): void;
	// The PR's checkout status: first when the stream opens, then at each
	// change.
	checkout(status: Checkout): void;
	// The PR's writes to GitHub: the first event of every stream, then one
	// per change.
	outbox(outbox: Outbox): void;
	connection(state: Exclude<ConnectionState, "live" | "gone">): void;
	// A stream opened: the first, or one after a drop, a failed attempt or
	// a hidden period. Whatever was written before it is not replayed.
	opened(): void;
	// The daemon answered the stream with an error, so it is not retried by
	// the browser; a new one opens after the backoff unless the caller stops
	// everything first.
	closed(): void;
};

const maxDelay = 30_000;

// Follows a PR's event stream. EventSource retries dropped connections by
// itself; when it gives up (the daemon answered with an error or was gone)
// this opens a new one with backoff. Browsers allow six connections per
// host and each page's stream holds one, so a hidden page lets its stream
// go and reopens it when shown. Returns a function that stops everything.
export function connectEvents(url: string, on: EventHandlers) {
	let source: EventSource | undefined;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let delay = 1000;

	const listen = <T>(s: EventSource, name: string, fn: (data: T) => void) =>
		s.addEventListener(name, (e) => {
			if (e instanceof MessageEvent) fn(JSON.parse(e.data));
		});

	const open = () => {
		clearTimeout(retry);
		on.connection("connecting");
		const s = new EventSource(url);
		source = s;
		s.addEventListener("open", () => {
			delay = 1000;
			on.opened();
		});
		s.addEventListener("error", () => {
			on.connection("offline");
			if (s.readyState !== EventSource.CLOSED) return;
			source = undefined;
			on.closed();
			retry = setTimeout(open, delay);
			delay = Math.min(delay * 2, maxDelay);
		});
		listen(s, "snapshot", on.snapshot);
		listen(s, "doc", on.doc);
		listen(s, "base", on.base);
		listen(s, "view", on.view);
		listen(s, "failure", on.failure);
		listen(s, "checkout", on.checkout);
		listen(s, "outbox", on.outbox);
	};

	const close = () => {
		clearTimeout(retry);
		source?.close();
		source = undefined;
	};

	const visibility = () => {
		if (document.hidden) {
			close();
			on.connection("offline");
		} else if (!source) open();
	};

	document.addEventListener("visibilitychange", visibility);
	if (document.hidden) on.connection("offline");
	else open();
	return () => {
		document.removeEventListener("visibilitychange", visibility);
		close();
	};
}
