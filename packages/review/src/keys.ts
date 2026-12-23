import type { MergeInput, SubmitReviewInput } from "@graphvim/protocol";
import { keysOf, type PaletteAction } from "@graphvim/ui";
import {
	type Binding,
	type Command,
	type Engine,
	matchTarget,
	type Stop,
} from "@graphvim/vim";
import { flush } from "solid-js";
import type { ReviewState } from "./context.ts";
import type { Mutations } from "./host.ts";
import { isQueued } from "./outbox.ts";
import { isEscaped } from "./path.ts";
import { neighbour } from "./stack.tsx";
import {
	anchorKey,
	commitOid,
	ownPending,
	pickThread,
} from "./threads/logic.ts";
import {
	type Decision,
	suggestionKey,
	threadInput,
	toggled,
} from "./threads/suggestions.ts";
import { yankText } from "./yank.ts";

// What a diff or excerpt row says about its line (see `LineRow`).
export function lineAt(el: Element) {
	const path = el.getAttribute("data-path");
	const line = Number(el.getAttribute("data-line"));
	if (path === null || !line) return undefined;
	return {
		path,
		num: line,
		side: el.getAttribute("data-side") === "LEFT" ? "LEFT" : "RIGHT",
		unchanged: el.hasAttribute("data-unchanged"),
	} as const;
}

// The surface around the engine that commands drive.
type Controls = {
	tabs(): readonly { id: string; title: string }[];
	activeTab(): number;
	showTab(index: number): void;
	toggleHelp(): void;
	togglePalette(): void;
	closeOverlays(): boolean;
	// Re-reads the stops after a DOM change, keeping the cursor on its row
	// (or the nearest one that is left).
	rebuild(): void;
};

export const errorText = (err: unknown) =>
	err instanceof Error ? err.message : String(err);

const reviewEvents: Record<string, SubmitReviewInput["event"]> = {
	comment: "COMMENT",
	approve: "APPROVE",
	changes: "REQUEST_CHANGES",
};

const mergeMethods: Record<string, MergeInput["method"]> = {
	merge: "MERGE",
	squash: "SQUASH",
	rebase: "REBASE",
};

// The tabs with a key of their own: tab.1 to tab.9.
const TABS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

const bind = (
	sequence: string,
	command: string,
	group: string,
	description: string,
): Binding => ({ sequence, command, group, description });

// The review surface's keys, beside the vim package's defaults. In a
// description, {key} is the binding's own sequence.
export const REVIEW_BINDINGS: Binding[] = [
	bind("]u", "review.nextUnreviewed", "Move", "Next unreviewed hunk"),
	bind("[u", "review.prevUnreviewed", "Move", "Previous unreviewed hunk"),
	bind("]c", "review.nextThread", "Move", "Next thread"),
	bind("[c", "review.prevThread", "Move", "Previous thread"),
	bind(
		"]s",
		"review.stackUp",
		"Move",
		"Up the GitHub stack: the PR on this one",
	),
	bind(
		"Ctrl-k",
		"review.stackUp",
		"Move",
		"Up the GitHub stack: the PR on this one",
	),
	bind(
		"[s",
		"review.stackDown",
		"Move",
		"Down the GitHub stack: the PR this one is on",
	),
	bind(
		"Ctrl-j",
		"review.stackDown",
		"Move",
		"Down the GitHub stack: the PR this one is on",
	),
	bind("}", "review.nextBlock", "Move", "Next block (hunk, excerpt, section)"),
	bind("{", "review.prevBlock", "Move", "Previous block"),
	bind("]]", "review.nextSection", "Move", "Next file or section"),
	bind("[[", "review.prevSection", "Move", "Previous file or section"),
	bind("gt", "tab.next", "Tabs", "Next tab ({n}{key}: tab n)"),
	bind("gT", "tab.prev", "Tabs", "Previous tab"),
	bind("za", "review.fold", "Review", "Fold or unfold"),
	bind("o", "review.fold", "Review", "Fold or unfold"),
	bind("Enter", "review.fold", "Review", "Fold or unfold"),
	bind("zM", "review.foldAll", "Review", "Fold everything"),
	bind("zR", "review.unfoldAll", "Review", "Unfold everything"),
	bind("x", "review.toggleReviewed", "Review", "Toggle hunk reviewed"),
	bind("Ctrl-y", "review.toggleReviewed", "Review", "Toggle hunk reviewed"),
	bind("y", "review.yank", "Review", "Yank path:lines, or the text"),
	bind("c", "review.comment", "Comments", "Comment on line or selection"),
	bind("r", "review.reply", "Comments", "Reply to thread"),
	bind("C", "review.prComment", "Comments", "General comment on the PR"),
	bind("t", "review.toggleThreads", "Comments", "Expand or collapse threads"),
	// On a suggested comment Ctrl-y accepts it, as it accepts a completion in
	// vim; anywhere else it marks the hunk reviewed (bound above).
	{
		...bind(
			"Ctrl-y",
			"suggestion.approve",
			"Suggestions",
			"Approve the suggested comment, or undo",
		),
		when: (stop) => Boolean(stop.el.closest("[data-suggestion]")),
	},
	{
		...bind(
			"dd",
			"suggestion.deny",
			"Suggestions",
			"Deny the suggested comment, or undo",
		),
		mode: "normal",
	},
	{
		...bind(
			"d",
			"suggestion.deny",
			"Suggestions",
			"In visual mode: deny the selected suggested comments, or undo",
		),
		mode: "visual",
	},
	bind(
		"e",
		"suggestion.edit",
		"Suggestions",
		"Edit the suggested comment, or your reply to it",
	),
	bind(
		"]d",
		"suggestion.next",
		"Suggestions",
		"Next suggested comment not approved or denied",
	),
	bind(
		"[d",
		"suggestion.prev",
		"Suggestions",
		"Previous suggested comment not approved or denied",
	),
	bind("gd", "types.inspect", "Types", "Inspect the contract's types"),
	bind("gp", "types.pin", "Types", "Pin or unpin the inspector"),
	bind("gq", "types.close", "Types", "Close the inspector"),
	bind("Meta-k", "ui.palette", "Other", "Command palette"),
	bind("g?", "ui.help", "Other", "Toggle this help"),
	bind("gi", "ui.home", "Other", "Go to the inbox"),
	bind("u", "tab.undo", "Tabs", "Undo the tab's last change"),
	bind("Ctrl-r", "tab.redo", "Tabs", "Redo a change undone"),
	bind(
		"gb",
		"tab.compare",
		"Tabs",
		"Show the tab before its last change, or back",
	),
	...TABS.flatMap((n) =>
		["Meta", "Ctrl"].map((mod) =>
			bind(`${mod}-${n}`, `tab.${n}`, "Tabs", `Go to tab ${n}`),
		),
	),
	...["Escape", "Ctrl-c"].map(
		(sequence): Binding => ({
			sequence,
			command: "ui.cancel",
			mode: "any",
			group: "Other",
			description: "Cancel; closes help and the palette",
		}),
	),
];

// What a write on a thread or comment GitHub does not have yet says.
const notYet = "Still being sent to GitHub: wait for it to get there";

// Defines the review commands, binds them and the ex commands, and returns the
// palette entries that have no key (tabs and ex commands), the commands the
// palette leaves out, and an undo.
export function registerReviewCommands(
	engine: Engine,
	review: ReviewState,
	controls: Controls,
) {
	const { host } = review;
	const undo: (() => void)[] = [];
	const flash = (text: string) => engine.flash(text);

	// ]s and [s: the page of the PR up or down the GitHub stack.
	const stack = (dir: 1 | -1) => {
		const step = neighbour(host.snapshot().pr, dir);
		if (step.next) return host.openPr?.(step.next.number);
		flash(step.why);
	};

	const mutate = (
		run: (mutations: Mutations) => Promise<unknown> | undefined,
	) => {
		const mutations = host.mutations;
		if (!mutations)
			return flash("Read-only: this page has no server to post to");
		run(mutations)?.catch((err: unknown) => flash(errorText(err)));
	};
	const oid = () => commitOid(host.snapshot().pr, host.live());

	// Puts the active tab's previous (-1) or next (1) version back.
	const version = (step: -1 | 1) => {
		const tab = controls.tabs()[controls.activeTab()];
		const history = tab && review.history(tab.id);
		const to = (history?.shown ?? 0) + step;
		// A version without the tab (before it was first written) is never
		// put back: the tab would leave the tab bar, and with it the way to
		// redo.
		if (!tab || !history || !history.versions[to]?.tab)
			return flash(
				step < 0
					? "Nothing to undo on this tab"
					: "Nothing to redo on this tab",
			);
		review.setComparing(null);
		mutate((mutations) =>
			review.showVersion(tab.id, to, () => mutations.showVersion(tab.id, to)),
		);
	};

	// The threads a row is about: the one it is in, or those under its line.
	const threadsAt = (stop: Stop | null) => {
		const el = stop?.el.closest("[data-thread]");
		const id = el?.getAttribute("data-thread");
		if (id) {
			const thread = review.thread(id);
			return thread ? [thread] : [];
		}
		const line = stop && lineAt(stop.el);
		return line ? review.threadsAt(line.side, line.num, line.path) : [];
	};

	// The suggested comment a row is in, if any.
	const suggestionsAt = (stop: Stop) => {
		const item = review.suggestion(
			stop.el.closest("[data-suggestion]")?.getAttribute("data-suggestion") ??
				"",
		);
		return item ? [item] : [];
	};

	// The suggested comments r, e, t and :delete are about, each with its
	// head's key: the one a row is in, or those under its line not sent yet.
	const draftsAt = (stop: Stop | null) => {
		if (!stop) return [];
		const at = stop.el.closest("[data-anchor]")?.getAttribute("data-anchor");
		const inside = suggestionsAt(stop);
		if (at && inside.length) return inside.map((item) => ({ item, at }));
		const { key } = stop;
		const line = lineAt(stop.el);
		if (!key || !line || line.unchanged) return [];
		return review
			.suggestionsAt(line.side, line.num, line.path)
			.filter((item) => review.decision(item.id) !== "sent")
			.map((item) => ({
				item: review.suggestion(item.id) ?? item,
				at: suggestionKey(key, item.id),
			}));
	};

	// The one of them to write to, unless the line has a thread, which goes
	// first: one not denied, if any.
	const draftAt = (stop: Stop | null) => {
		if (threadsAt(stop).length) return undefined;
		const drafts = draftsAt(stop);
		return (
			drafts.find(({ item }) => review.decision(item.id) !== "denied") ??
			drafts[0]
		);
	};
	// The user's reply to suggestion `id` a row is in, if any.
	const replyAt = (stop: Stop | null, id: string) => {
		const reply = stop?.el.closest("[data-reply]")?.getAttribute("data-reply");
		return review.repliesTo(id).find((r) => r.id === reply);
	};
	// While :send hands the suggestions over, they stay as it read them.
	let sending = false;
	const stillSending = "Still sending your suggested comments";
	// Why a suggestion takes no edit or reply now, if it does not.
	const closed = (id: string) =>
		sending
			? stillSending
			: {
					open: undefined,
					approved: undefined,
					denied: "This suggested comment is denied: take that back first",
					sent: "This suggested comment was sent already",
				}[review.decision(id)];

	// Opens an editor on a suggestion whose text `save` keeps with it. One
	// closed meanwhile takes no more: the editor says why, its text kept.
	const write = (
		draft: { item: { id: string }; at: string },
		editor: { draft: string; title: string; initial?: string },
		save: (body: string) => void,
	) => {
		const why = closed(draft.item.id);
		if (why) return flash(why);
		review.openEditor({
			...editor,
			at: draft.at,
			placeholder:
				"Markdown; paste images. ⌘↵ keeps it with the suggestion, to send or deny as one, Esc closes.",
			submit: async (body) => {
				const why = closed(draft.item.id);
				if (why) throw new Error(why);
				save(body);
			},
		});
	};

	const editDraft: Command = ({ stop }) =>
		mutate(() => {
			const draft = draftAt(stop);
			if (!draft) return void flash("No suggested comment to edit here");
			const { item } = draft;
			const reply = replyAt(stop, item.id);
			if (reply)
				return void write(
					draft,
					{
						draft: `suggestion-edit:${reply.id}`,
						title: "Edit your reply",
						initial: reply.body,
					},
					(body) => review.setReply(reply.id, body),
				);
			return void write(
				draft,
				{
					draft: `suggestion-edit:${item.id}`,
					title: `Edit "${item.title}"`,
					initial: item.body,
				},
				(body) => review.edit(item.id, body),
			);
		});

	// Ctrl-y and dd: the suggestions under the cursor or in the selection take
	// the decision, or go back to open when they all have it. A sent one is
	// GitHub's now.
	const decide =
		(to: Decision): Command =>
		({ selection }) => {
			if (sending) return flash(stillSending);
			const items = [...new Set(selection.flatMap(suggestionsAt))].filter(
				(item) => review.decision(item.id) !== "sent",
			);
			if (!items.length) return flash("No suggested comment to decide here");
			const next = toggled(
				items.map((item) => review.decision(item.id)),
				to,
			);
			review.decide(
				items.map((item) => item.id),
				next,
			);
			engine.clearVisual();
			flush();
			controls.rebuild();
			flash(
				`${items.length === 1 ? "Suggestion" : `${items.length} suggestions`} ${next === "open" ? "undecided" : next}`,
			);
		};

	// :send: every suggestion not denied or sent goes to GitHub as edited and
	// with the user's replies to it, those on lines as comments of the pending
	// review, those on the PR in the review's body, and the review is
	// submitted once the daemon has them all, after them in its outbox. A
	// second :send waits for the first, or it would send the same ones again.
	const send = (event: string | undefined, body: readonly string[]) =>
		mutate(async (mutations) => {
			const name = reviewEvents[event ?? "comment"];
			if (!name)
				return void flash("Usage: :send [comment|approve|changes] [body]");
			if (sending) return void flash(stillSending);
			const items = review
				.suggestions()
				.filter(
					(item) => !["denied", "sent"].includes(review.decision(item.id)),
				);
			if (!items.length)
				return void flash(
					"No suggested comment to send: each is denied or sent",
				);
			sending = true;
			try {
				const commit = oid();
				// Every one settles before a :send may start again; the review
				// goes only once they all reached the outbox.
				const queued = await Promise.allSettled(
					items.flatMap((item) => {
						const { path, side } = item;
						if (!path || !side) return [];
						const input = threadInput(
							{ ...item, path, side },
							review.repliesTo(item.id).map((reply) => reply.body),
							commit,
						);
						return [
							review
								.queue({ kind: "thread", ...input }, (id) =>
									mutations.addThread({ id, ...input }),
								)
								.then(() => review.decide([item.id], "sent")),
						];
					}),
				);
				for (const result of queued)
					if (result.status === "rejected") throw result.reason;
				const onPr = items.filter((item) => !item.path);
				const input = {
					commitOid: commit,
					event: name,
					body: [
						body.join(" "),
						...onPr.flatMap((item) => [
							item.body,
							...review.repliesTo(item.id).map((reply) => reply.body),
						]),
					]
						.filter(Boolean)
						.join("\n\n"),
				};
				await review.queue({ kind: "review", ...input }, (id) =>
					mutations.submitReview({ id, ...input }),
				);
				review.decide(
					onPr.map((item) => item.id),
					"sent",
				);
			} finally {
				sending = false;
			}
			flash(
				`Sending ${items.length} suggested comment${items.length === 1 ? "" : "s"} with your review in the background, safe to close`,
			);
		});

	const jumpTo = (token: string, dir: 1 | -1, count: number) => {
		const match = engine.findStop(
			engine.cursor(),
			dir,
			(stop) => matchTarget(stop, token),
			Math.max(1, count),
		);
		if (match) engine.setCursor(match);
		return match !== null;
	};
	const jump =
		(token: string, dir: 1 | -1, none: string): Command =>
		({ count }) => {
			if (!jumpTo(token, dir, count)) flash(none);
		};

	const foldOf = (el: Element | undefined) => el?.closest("[data-fold]");
	const setFold = (fold: Element, folded: boolean) => {
		const key = fold.getAttribute("data-fold");
		if (key) review.setFolded(key, folded);
	};
	const headOf = (fold: Element) => {
		const head = fold.firstElementChild;
		return head instanceof HTMLElement ? head : null;
	};
	// Folding hides the rows below the head, so the cursor goes to the head
	// first.
	const fold = (target: Element, folded: boolean) => {
		if (folded && target.contains(engine.cursor()?.el ?? null))
			engine.setCursor(headOf(target), { scroll: false });
		setFold(target, folded);
		flush();
		controls.rebuild();
	};

	const toggleReviewed: Command = ({ stop }) => {
		const el = stop?.el.closest(".gv-hunk");
		const hunk = review.hunk(el?.getAttribute("data-hunk") ?? "");
		const target = foldOf(el?.firstElementChild ?? undefined);
		if (!hunk || !target) return flash("Not on a hunk");
		const on = !review.isReviewed(hunk);
		review.setReviewed(hunk, on);
		// Marks every copy of the hunk, but only folds the one under the cursor.
		fold(target, on);
		if (on) jumpTo("kind:hunk-head", 1, 1);
	};

	const foldAll = (folded: boolean) => {
		const folds = [...engine.root.querySelectorAll("[data-fold]")];
		const cursor = engine.cursor()?.el ?? null;
		// The outermost fold around the cursor keeps it.
		const outer = folds.find((el) => el.contains(cursor));
		if (folded && outer) engine.setCursor(headOf(outer), { scroll: false });
		for (const el of folds) setFold(el, folded);
		flush();
		controls.rebuild();
	};

	// GitHub anchors a comment to diff lines within one hunk.
	const comment: Command = ({ selection }) =>
		mutate((mutations) => {
			// Threads and suggestions between the selected diff lines are skipped.
			const rows = selection.filter(
				(stop) => !stop.el.closest("[data-thread], [data-suggestion]"),
			);
			const lines = rows.flatMap((stop) => {
				const line = lineAt(stop.el);
				return line && !line.unchanged && stop.key
					? [{ ...line, key: stop.key, stop }]
					: [];
			});
			const first = lines[0];
			const last = lines.at(-1);
			if (!first || !last || lines.length !== rows.length)
				return void flash("Comments go on diff lines");
			if (
				new Set(lines.map((line) => line.stop.el.closest(".gv-hunk"))).size > 1
			)
				return void flash("A comment's lines must be in one hunk");
			if (isEscaped(last.path))
				return void flash(
					`No comments on ${last.path}: its name is shown escaped, not as GitHub knows it`,
				);
			const range = lines.length > 1 ? `${first.num}-${last.num}` : last.num;
			engine.clearVisual();
			engine.setCursor(last.stop, { scroll: false });
			review.openEditor({
				at: last.key,
				draft: `comment:${anchorKey(last.side, last.num, last.path)}`,
				title: `Comment on ${last.path}:${range}`,
				placeholder:
					"Markdown; paste images. ⌘↵ adds to your pending review, Esc closes.",
				submit: (body) => {
					const input = {
						commitOid: oid(),
						path: last.path,
						line: last.num,
						side: last.side,
						...(lines.length > 1
							? { startLine: first.num, startSide: first.side }
							: {}),
						body,
					};
					return review.queue({ kind: "thread", ...input }, (id) =>
						mutations.addThread({ id, ...input }),
					);
				},
			});
			return undefined;
		});

	const reply: Command = ({ stop }) =>
		mutate((mutations) => {
			const draft = draftAt(stop);
			if (draft)
				return void write(
					draft,
					{
						draft: `suggestion-reply:${draft.item.id}`,
						title: `Reply to "${draft.item.title}"`,
					},
					(body) => review.addReply(draft.item.id, body),
				);
			const thread = pickThread(threadsAt(stop));
			const at =
				stop?.el.closest("[data-anchor]")?.getAttribute("data-anchor") ??
				stop?.key;
			if (!thread || !at) return void flash("No thread on this line");
			if (isQueued(thread.id)) return void flash(notYet);
			review.openEditor({
				at,
				draft: `reply:${thread.id}`,
				title: `Reply to ${thread.comments.nodes[0]?.author?.login ?? "thread"}`,
				placeholder:
					"Markdown; paste images. ⌘↵ adds to your pending review, Esc closes.",
				submit: (body) => {
					const input = { commitOid: oid(), body };
					return review.queue(
						{ kind: "reply", thread: thread.id, ...input },
						(id) => mutations.addReply(thread.id, { id, ...input }),
					);
				},
			});
			return undefined;
		});

	const prComment: Command = () =>
		mutate((mutations) => {
			review.openEditor({
				at: null,
				draft: "general",
				title: `Comment on #${host.snapshot().pr.number}`,
				placeholder: "Markdown; paste images. ⌘↵ posts to the PR, Esc closes.",
				submit: (body) => {
					const sent = review.queue({ kind: "comment", body }, (id) =>
						mutations.addComment({ id, body }),
					);
					flash("Comment queued for the PR");
					return sent;
				},
			});
			return undefined;
		});

	// The contract a row is about: a graph node or its details, when it
	// references types. Rows of the inspector itself are not.
	const contractAt = (stop: Stop | null) => {
		if (!stop || stop.el.closest(".gv-inspector")) return undefined;
		const el =
			stop.el.closest("[data-types-node]") ??
			stop.el.querySelector("[data-types-node]");
		const block = el?.getAttribute("data-types-block");
		const node = el?.getAttribute("data-types-node");
		return block && node ? { block, node } : undefined;
	};
	const inInspector = () =>
		Boolean(engine.cursor()?.el.closest(".gv-inspector"));
	const closeInspector = () => {
		if (inInspector()) engine.jumpBack();
		review.closeInspector();
		flush();
		controls.rebuild();
	};
	// Esc leaves the inspector, then closes it unless pinned.
	const cancelInspector = () => {
		if (!review.inspected()) return false;
		if (inInspector() && review.pinned()) engine.jumpBack();
		else if (review.pinned()) return false;
		else closeInspector();
		return true;
	};
	// A pinned inspector follows the contract under the cursor.
	undo.push(
		engine.on("cursor", () => {
			const open = review.inspected();
			if (!open || !review.pinned()) return;
			const target = contractAt(engine.cursor());
			if (target && (target.block !== open.block || target.node !== open.node))
				review.inspect(target);
		}),
	);

	const toggleThreads: Command = ({ stop }) => {
		const ids = [
			...threadsAt(stop).map((thread) => thread.id),
			...draftsAt(stop).map(({ item }) => item.id),
		];
		if (!ids.length) return flash("No thread on this line");
		for (const id of ids) review.toggleThread(id);
		flush();
		controls.rebuild();
	};

	const yank: Command = ({ selection }) => {
		const { text, code } = yankText(
			selection.map((stop) => {
				const line = lineAt(stop.el);
				return {
					line: line && { path: line.path, num: line.num },
					text:
						(stop.el.querySelector(".gv-code") ?? stop.el).textContent ?? "",
				};
			}),
		);
		engine.clearVisual();
		navigator.clipboard.writeText(text).then(
			() =>
				flash(
					code
						? `Yanked ${text}`
						: `Yanked ${selection.length} line${selection.length === 1 ? "" : "s"}`,
				),
			() => flash("Could not write to the clipboard"),
		);
	};

	const submitReview = (event: string | undefined, body: readonly string[]) =>
		mutate((mutations) => {
			const name = reviewEvents[event ?? "comment"];
			if (!name)
				return void flash("Usage: :submit [comment|approve|changes] [body]");
			const input = { commitOid: oid(), event: name, body: body.join(" ") };
			const sent = review.queue({ kind: "review", ...input }, (id) =>
				mutations.submitReview({ id, ...input }),
			);
			flash("Review submitting in the background, safe to close");
			return sent;
		});

	const exCommands: Record<string, Command> = {
		resolve: ({ stop }) =>
			mutate((mutations) => {
				const thread = pickThread(threadsAt(stop));
				if (!thread) return void flash("No thread on this line");
				if (isQueued(thread.id)) return void flash(notYet);
				const resolved = !thread.isResolved;
				return review.queue(
					{ kind: "resolve", thread: thread.id, resolved },
					(id) => mutations.resolveThread(thread.id, { id, resolved }),
				);
			}),
		delete: ({ stop }) =>
			mutate((mutations) => {
				const draft = draftAt(stop);
				if (draft) {
					const why = closed(draft.item.id);
					const reply =
						replyAt(stop, draft.item.id) ??
						review.repliesTo(draft.item.id).at(-1);
					if (why || !reply)
						return void flash(why ?? "No reply of yours to delete here");
					review.setReply(reply.id, "");
					flush();
					return void controls.rebuild();
				}
				const mine = ownPending(
					pickThread(threadsAt(stop)),
					host.live()?.viewer ?? "",
				);
				if (!mine)
					return void flash("No pending comment of yours on this line");
				if (isQueued(mine.id)) return void flash(notYet);
				return review.queue({ kind: "delete", comment: mine.id }, (id) =>
					mutations.deleteComment(mine.id, { id }),
				);
			}),
		submit: ({ args }) => submitReview(args[0], args.slice(1)),
		send: ({ args }) => send(args[0], args.slice(1)),
		approve: ({ args }) => submitReview("approve", args),
		// Into the merge queue when the base branch has one, else merged at
		// once; GitHub refuses it once the PR's head is not the document's,
		// even a new head with the same diff.
		merge: ({ args }) =>
			mutate((mutations) => {
				const method = args[0] ? mergeMethods[args[0]] : undefined;
				if (args.length > 1 || (args[0] && !method))
					return void flash("Usage: :merge [merge|squash|rebase]");
				const input = { commitOid: host.snapshot().pr.headOid, method };
				const sent = review.queue({ kind: "merge", ...input }, (id) =>
					mutations.merge({ id, ...input }),
				);
				flash("Merging, or adding to the merge queue, in the background");
				return sent;
			}),
		close: ({ args }) =>
			mutate((mutations) => {
				if (args.length) return void flash("Usage: :close");
				const state = host.snapshot().pr.status.state;
				if (state !== "OPEN")
					return void flash(`Already ${state.toLowerCase()}`);
				const sent = review.queue({ kind: "close" }, (id) =>
					mutations.close({ id }),
				);
				flash("Closing the PR in the background");
				return sent;
			}),
		download: () =>
			host.download ? host.download() : flash("Nothing to download here"),
	};
	for (const [name, run] of Object.entries(exCommands))
		undo.push(engine.defineExCommand(name, run));

	const commands: Record<string, Command> = {
		"review.nextUnreviewed": jump(
			"group:unreviewed",
			1,
			"No unreviewed hunk below",
		),
		"review.prevUnreviewed": jump(
			"group:unreviewed",
			-1,
			"No unreviewed hunk above",
		),
		"review.nextThread": jump("group:thread", 1, "No thread below"),
		"review.prevThread": jump("group:thread", -1, "No thread above"),
		"review.nextBlock": jump("group:block", 1, "Last block"),
		"review.prevBlock": jump("group:block", -1, "First block"),
		"review.nextSection": jump("group:section", 1, "Last section"),
		"review.prevSection": jump("group:section", -1, "First section"),
		"review.toggleReviewed": toggleReviewed,
		"review.fold": ({ stop }) => {
			const target = foldOf(stop?.el);
			if (target) fold(target, !target.hasAttribute("data-folded"));
		},
		"review.foldAll": () => foldAll(true),
		"review.unfoldAll": () => foldAll(false),
		"review.comment": comment,
		"review.reply": reply,
		"review.prComment": prComment,
		"review.toggleThreads": toggleThreads,
		"review.yank": yank,
		"suggestion.approve": decide("approved"),
		"suggestion.deny": decide("denied"),
		"suggestion.edit": editDraft,
		"suggestion.next": jump(
			"group:undecided",
			1,
			"No suggested comment to decide below",
		),
		"suggestion.prev": jump(
			"group:undecided",
			-1,
			"No suggested comment to decide above",
		),
		"tab.next": ({ count }) => {
			const tabs = controls.tabs().length;
			controls.showTab(count ? count - 1 : (controls.activeTab() + 1) % tabs);
		},
		"tab.prev": () => {
			const tabs = controls.tabs().length;
			controls.showTab((controls.activeTab() - 1 + tabs) % tabs);
		},
		...Object.fromEntries(
			TABS.map((n): [string, Command] => [
				`tab.${n}`,
				() => controls.showTab(n - 1),
			]),
		),
		"tab.undo": () => version(-1),
		"tab.redo": () => version(1),
		"tab.compare": () => {
			const tab = controls.tabs()[controls.activeTab()];
			const history = tab && review.history(tab.id);
			if (!tab || !history || history.shown < 1)
				return flash("This tab has no earlier version to compare with");
			const on = review.comparing() !== tab.id;
			review.setComparing(on ? tab.id : null);
			flush();
			controls.rebuild();
			flash(on ? "Showing the tab before its last change" : "Showing the tab");
		},
		"ui.palette": () => controls.togglePalette(),
		"ui.help": () => controls.toggleHelp(),
		"ui.home": () => host.home?.(),
		"review.stackUp": () => stack(1),
		"review.stackDown": () => stack(-1),
		"ui.cancel": ({ engine }) => {
			if (!controls.closeOverlays() && !cancelInspector())
				engine.execute("cancel");
		},
		"types.inspect": ({ stop }) => {
			const target = contractAt(stop);
			if (!target) return flash("No referenced types here");
			review.inspect(target);
			flush();
			controls.rebuild();
			const head = engine.root.querySelector(".gv-inspector [data-vim-stop]");
			if (head instanceof HTMLElement)
				engine.setCursor(head, { pushJump: true });
		},
		"types.pin": () => {
			const on = !review.pinned();
			review.setPinned(on);
			flash(
				on ? "Inspector pinned: it follows the cursor" : "Inspector unpinned",
			);
		},
		"types.close": () =>
			review.inspected() ? closeInspector() : flash("No type inspector open"),
	};
	for (const [id, run] of Object.entries(commands))
		undo.push(engine.defineCommand(id, run));

	// gi only where there is a home page to go to, ]s and [s only where
	// another PR's page can open.
	const bindings = (host.keys?.groups.review ?? REVIEW_BINDINGS).filter(
		(binding) =>
			(host.home || binding.command !== "ui.home") &&
			(host.openPr || !binding.command.startsWith("review.stack")),
	);
	for (const binding of bindings) undo.push(engine.bind(binding));

	// A palette row for an ex command opens the command line with its full
	// name, so a write to GitHub runs only once Enter confirms it there.
	const exAction = (
		name: string,
		label: string,
		usage = "",
		run = () =>
			engine.openPrompt(
				":",
				(line) => engine.runLine(line),
				usage ? `${name} ` : name,
			),
	): PaletteAction => ({
		id: `ex.${name}`,
		label,
		keys: [`:${name}${usage}`],
		group: "Comments",
		run,
	});
	const palette = (): PaletteAction[] => [
		...controls.tabs().map((tab, i) => ({
			// Shares the id of its bindings, so the palette lists tabs once.
			id: `tab.${i + 1}`,
			label: `Go to tab: ${tab.title}`,
			keys: keysOf(engine, `tab.${i + 1}`),
			group: "Tabs",
			run: () => controls.showTab(i),
		})),
		exAction("resolve", "Comments: Resolve or unresolve thread"),
		exAction(
			"delete",
			"Comments: Delete your pending comment, or your reply to a suggested one",
		),
		exAction(
			"submit",
			"Comments: Submit pending review",
			" [comment|approve|changes] [body]",
		),
		exAction(
			"approve",
			"Comments: Approve the PR (with pending comments)",
			" [body]",
		),
		exAction(
			"send",
			"Comments: Send every suggested comment not denied, and submit the review",
			" [comment|approve|changes] [body]",
		),
		exAction(
			"merge",
			"Comments: Merge the PR, or add it to the merge queue",
			" [merge|squash|rebase]",
		),
		exAction("close", "Comments: Close the PR without merging"),
		...(host.download
			? [
					exAction("download", "Other: Download as one file", "", () =>
						engine.runLine("download"),
					),
				]
			: []),
	];

	return {
		palette,
		// The commands that write, left out of the palette on a page with nothing
		// to post to. Their keys and ex commands still answer that the page is
		// read-only, and the help still lists them. And the keys of tabs the
		// document does not have.
		omit: () => [
			...(host.mutations
				? []
				: [
						"review.comment",
						"review.reply",
						"review.prComment",
						"suggestion.edit",
						"ex.resolve",
						"ex.delete",
						"ex.submit",
						"ex.approve",
						"ex.send",
						"ex.merge",
						"ex.close",
					]),
			...TABS.filter((n) => n > controls.tabs().length).map((n) => `tab.${n}`),
		],
		dispose: () => {
			for (const fn of undo) fn();
		},
	};
}
