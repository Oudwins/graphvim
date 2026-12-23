import type { GraphLayout } from "@graphvim/graph";
import type {
	AddCommentInput,
	AddReplyInput,
	AddThreadInput,
	Checkout,
	CloseInput,
	DeleteCommentInput,
	Live,
	MergeInput,
	Outbox,
	ResolveThreadInput,
	Snapshot,
	SubmitReviewInput,
	ViewState,
} from "@graphvim/protocol";
import type { Keymap } from "@graphvim/vim";
import type { FileRules } from "./files.ts";

// Markdown, highlighting, graph layout and signature diffs, computed outside
// the surface (a worker when live, a precomputed table in an exported file).
export type Engines = {
	// Raw markdown in, HTML out. Raw HTML in the source comes back escaped.
	markdown(input: { text: string }): Promise<string>;
	// One HTML string per line of `text`; spans carry --shiki-light/--shiki-dark.
	highlight(input: { path: string; text: string }): Promise<string[]>;
	layout(input: {
		nodes: {
			id: string;
			label: string;
			kind?: string;
			tier?: string;
			group?: string;
			signature?: string;
			types?: { id: string }[];
		}[];
		edges: { from: string; to: string; label?: string }[];
	}): Promise<GraphLayout>;
	signature(input: {
		signature: string;
		previous?: string;
		path: string;
	}): Promise<
		(
			| { text: string; html: string }
			| { t: " " | "+" | "-"; text: string; html: string }
		)[]
	>;
};

// Writes to GitHub, each under an id the page makes. The page shows each at
// once (see outbox.ts). Each resolves once the daemon keeps it in its
// outbox, which `outbox` shows by then; GitHub's answer comes later, through
// `outbox` and `live`. A rejection's message is shown to the user.
export type Mutations = {
	addThread(input: AddThreadInput): Promise<void>;
	addReply(threadId: string, input: AddReplyInput): Promise<void>;
	resolveThread(threadId: string, input: ResolveThreadInput): Promise<void>;
	deleteComment(commentId: string, input: DeleteCommentInput): Promise<void>;
	addComment(input: AddCommentInput): Promise<void>;
	submitReview(input: SubmitReviewInput): Promise<void>;
	// Merges the PR, or adds it to its base branch's merge queue.
	merge(input: MergeInput): Promise<void>;
	// Closes the PR without merging it.
	close(input: CloseInput): Promise<void>;
	// Drops a failed write from the outbox, or sends it again.
	dismiss(id: string): Promise<void>;
	retry(id: string): Promise<void>;
	// Uploads a pasted or dropped file; resolves to the markdown to insert
	// (`![name](url)` for an image).
	attach(file: File): Promise<string>;
	// Puts a version of a tab's history back (undo, redo); the document
	// arrives through `snapshot`.
	showVersion(tab: string, version: number): Promise<void>;
};

// Per-PR UI state the surface keeps between visits, as the daemon keeps it
// (doc.ViewState): hunk id → reviewed, for hunks the user marked (any other
// hunk follows its file's rule, see files.ts; the server keeps a hunk's id
// while its content stays the same and never reuses one, so a mark lasts
// until the hunk changes); fold key → folded, for folds the user changed;
// the active tab id; tab id → cursor stop key; graph id → zoom; suggestion id
// → what the user decided of it, and → the body they gave it in place of its
// own; reply id → their reply to a suggestion.
export type UiState = Required<ViewState>;

export type Storage = {
	get<K extends keyof UiState>(key: K): UiState[K] | undefined;
	set<K extends keyof UiState>(key: K, value: UiState[K]): void;
	// Calls back when the stored state changed under the page (another page
	// on the PR wrote it). Returns an unsubscribe. Absent when nothing else
	// can write it.
	onChange?(listener: () => void): () => void;
};

// "gone": GitHub says the PR or its repository does not exist (or gh cannot
// see it), so the page stopped following it.
export type ConnectionState = "connecting" | "live" | "offline" | "gone";

// Everything the surface needs from outside itself, for one PR. The accessors
// are expected to be reactive (Solid signals or memos).
export type Host = {
	snapshot(): Snapshot;
	// Live GitHub state; undefined until the first one arrives, or forever
	// in an exported file.
	live(): Live | undefined;
	// The daemon's checkout of the PR, which excerpts and the agent's
	// worktree need; undefined until the daemon says, or forever in an
	// exported file.
	checkout?(): Checkout | undefined;
	// The PR's writes to GitHub not yet in `live`: being sent, done, or
	// failed with GitHub's message. Absent with no daemon.
	outbox?(): Outbox | undefined;
	connection(): ConnectionState;
	engines: Engines;
	storage: Storage;
	// What the app keeps of the page while the user is on another one, as vim
	// does of a hidden buffer: each tab's scroll position, and, by draft key,
	// the comments begun and not sent and the placeholders of their image
	// uploads still running. Absent: gone with the page.
	buffer?: {
		scrolls: Map<string, number>;
		drafts: Map<string, string>;
		uploading: Map<string, Set<string>>;
	};
	// Absent: the page is read-only and says so.
	mutations?: Mutations;
	// Background failures (e.g. a review submitting after the request returned).
	// A listener may return what takes its message down again; the host calls
	// it once the failure is over (a reload that succeeds after failing).
	// Returns an unsubscribe.
	onFailure?(
		listener: (message: string) => (() => void) | undefined,
	): () => void;
	// Saves the review as one self-contained file.
	download?(): void;
	// Goes to the home page, the inbox (`gi`). Absent where there is none.
	home?(): void;
	// Opens the page of another PR of this one's repository, the one up or
	// down its GitHub stack (`]s`, `[s`). Absent where there is none.
	openPr?(number: number): void;
	// The keys from the config file, by group (vim, review, graph), and why
	// they were not used. Absent: every key is the default (an exported file).
	keys?: Keymap;
	// The config file's rules for this PR's files. Absent: only the built-in
	// one, which folds test files.
	files?: FileRules;
};
