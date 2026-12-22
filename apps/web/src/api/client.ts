import type {
	AddCommentInput,
	AddReplyInput,
	AddThreadInput,
	AgentInput,
	Agents,
	CloseInput,
	Config,
	DeleteCommentInput,
	Health,
	Inbox,
	MergeInput,
	Outbox,
	PinInput,
	ResolveThreadInput,
	Screen,
	Snapshot,
	SnoozeInput,
	SubmitReviewInput,
	TurnInput,
	ValidationError,
	VersionInput,
	View,
	ViewInput,
} from "@graphvim/protocol";

// A PR's coordinates, as in every /api/pr/... route.
type PrRef = { owner: string; repo: string; number: number | string };

// A non-2xx answer: the server's message, and its validation issues when it
// sent them.
export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly validation?: ValidationError,
	) {
		super(message);
	}
}

const failure = async (res: Response) => {
	const text = (await res.text()).trim();
	if (res.headers.get("Content-Type")?.startsWith("application/json")) {
		try {
			const body: ValidationError = JSON.parse(text);
			if (Array.isArray(body.issues))
				return new ApiError(
					res.status,
					body.issues.map((issue) => issue.message).join("; ") ||
						res.statusText,
					body,
				);
		} catch {}
	}
	return new ApiError(res.status, text || res.statusText);
};

const request = async (path: string, init?: RequestInit) => {
	const res = await fetch(path, init);
	if (!res.ok) throw await failure(res);
	return res;
};

const get = async <T>(path: string): Promise<T> => (await request(path)).json();

// Writes carry a JSON body (the daemon's guard requires the content type,
// DELETE included) and answer 204 or 202, or 200 with JSON for writeJSON.
const send = (method: string, path: string, body: unknown) =>
	request(path, {
		method,
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

const write = async (method: string, path: string, body: unknown) => {
	await send(method, path, body);
};

const writeJSON = async <T>(
	method: string,
	path: string,
	body: unknown,
): Promise<T> => (await send(method, path, body)).json();

// A PR's route with the segments after it. Each segment is escaped, so no
// value (owner, repo, number, thread or comment id) can add a segment, a
// query or a fragment.
const prRoute = (pr: PrRef, ...rest: string[]) =>
	`/api/${["pr", pr.owner, pr.repo, pr.number, ...rest].map(encodeURIComponent).join("/")}`;

export const health = () => get<Health>("/api/health");
// The user's config file, read by the daemon at this request.
export const config = () => get<Config>("/api/config");
// The inbox; fresh asks the daemon for a new read of GitHub.
export const inbox = (fresh = false) =>
	get<Inbox>(fresh ? "/api/inbox?fresh=1" : "/api/inbox");
// The inbox's stream: "inbox" events with the whole inbox, "failure" ones
// with why there is none to show.
export const inboxEventsUrl = "/api/inbox/events";
// The PR's document, which the daemon builds first when it has none.
export const doc = async (pr: PrRef, signal?: AbortSignal): Promise<Snapshot> =>
	(await request(prRoute(pr, "doc"), { signal })).json();
export const eventsUrl = (pr: PrRef) => prRoute(pr, "events");
// Writes the changed entries of the page's view state, and answers with the
// view written, once it is on disk (a `view` event tells the other pages).
// keepalive lets the write finish after the page is gone.
export const patchView = async (
	pr: PrRef,
	input: ViewInput,
	keepalive = false,
) => {
	const res = await request(prRoute(pr, "view"), {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input),
		keepalive,
	});
	const view: View = await res.json();
	return view;
};

// Writes to GitHub, each under the page's id: the daemon keeps it in its
// outbox and answers 202 with the PR's outbox, the write in it. GitHub's
// answer comes later, as `outbox` and `snapshot` events.
export const addThread = (pr: PrRef, input: AddThreadInput) =>
	writeJSON<Outbox>("POST", prRoute(pr, "threads"), input);
export const addReply = (pr: PrRef, thread: string, input: AddReplyInput) =>
	writeJSON<Outbox>("POST", prRoute(pr, "threads", thread, "replies"), input);
export const resolveThread = (
	pr: PrRef,
	thread: string,
	input: ResolveThreadInput,
) =>
	writeJSON<Outbox>("POST", prRoute(pr, "threads", thread, "resolve"), input);
export const deleteComment = (
	pr: PrRef,
	comment: string,
	input: DeleteCommentInput,
) => writeJSON<Outbox>("DELETE", prRoute(pr, "comments", comment), input);
export const addComment = (pr: PrRef, input: AddCommentInput) =>
	writeJSON<Outbox>("POST", prRoute(pr, "comments"), input);
export const submitReview = (pr: PrRef, input: SubmitReviewInput) =>
	writeJSON<Outbox>("POST", prRoute(pr, "review"), input);
export const merge = (pr: PrRef, input: MergeInput) =>
	writeJSON<Outbox>("POST", prRoute(pr, "merge"), input);
// Closes the PR from its page, whether or not the inbox lists it.
export const closePr = (pr: PrRef, input: CloseInput) =>
	writeJSON<Outbox>("PUT", prRoute(pr, "closed"), input);
// A failed write dropped from the outbox, or sent again; both answer with
// the PR's outbox.
export const dismissWrite = (pr: PrRef, id: string) =>
	writeJSON<Outbox>("DELETE", prRoute(pr, "outbox", id), {});
export const retryWrite = (pr: PrRef, id: string) =>
	writeJSON<Outbox>("POST", prRoute(pr, "outbox", id, "retry"), {});

// Both answer with the inbox, the PR moved.
export const snooze = (pr: PrRef, input: SnoozeInput) =>
	writeJSON<Inbox>("PUT", prRoute(pr, "snooze"), input);
export const wake = (pr: PrRef) =>
	writeJSON<Inbox>("DELETE", prRoute(pr, "snooze"), {});
// Writes to GitHub: close a PR in the inbox, or reopen one the daemon closed.
export const close = (pr: PrRef) =>
	writeJSON<Inbox>("POST", prRoute(pr, "close"), {});
export const reopen = (pr: PrRef) =>
	writeJSON<Inbox>("POST", prRoute(pr, "reopen"), {});

// Uploads a file to GitHub's user attachments; the daemon passes GitHub's
// answer through, of which only the asset URL is used.
export const attach = async (pr: PrRef, file: File) => {
	const res = await request(
		`${prRoute(pr, "attachments")}?name=${encodeURIComponent(file.name)}`,
		{ method: "POST", headers: { "Content-Type": file.type }, body: file },
	);
	const { url }: { url: string } = await res.json();
	return url;
};

// Doc writes: an answer of the chat put as a tab (gP), and a version of a
// tab's history put back (undo, redo). The document arrives as a `doc`
// event.
export const pin = (pr: PrRef, tab: string, input: PinInput) =>
	write("PUT", prRoute(pr, "chat", "pins", tab), input);
export const showVersion = (pr: PrRef, tab: string, input: VersionInput) =>
	write("PUT", prRoute(pr, "tabs", tab, "version"), input);

// The agent chat: the harnesses the config names, the chat's event stream,
// and its writes, which answer at once (what follows comes as events).
export const agents = () => get<Agents>("/api/agents");
export const chatEventsUrl = (pr: PrRef) => prRoute(pr, "chat", "events");
export const chatImageUrl = (pr: PrRef, id: string) =>
	prRoute(pr, "chat", "images", id);
export const sendTurn = (pr: PrRef, input: TurnInput) =>
	write("POST", prRoute(pr, "chat", "turns"), input);
// A message that waits for its turn: taken back, or run now in place of the
// running turn.
export const unqueueTurn = (pr: PrRef, turn: string) =>
	write("DELETE", prRoute(pr, "chat", "turns", turn), {});
export const sendTurnNow = (pr: PrRef, turn: string) =>
	write("POST", prRoute(pr, "chat", "turns", turn, "now"), {});
export const interrupt = (pr: PrRef) =>
	write("POST", prRoute(pr, "chat", "interrupt"), {});
// Starts the agent ahead of the first message, so its models show.
export const warmChat = (pr: PrRef) =>
	write("POST", prRoute(pr, "chat", "warm"), {});
export const setAgent = (pr: PrRef, input: AgentInput) =>
	write("PUT", prRoute(pr, "chat", "agent"), input);
export const putScreen = (pr: PrRef, screen: Screen) =>
	write("PUT", prRoute(pr, "chat", "screen"), screen);
