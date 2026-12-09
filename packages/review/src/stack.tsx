import type { Live, StackEntry } from "@graphvim/protocol";
import { keysOf } from "@graphvim/ui";
import type { Engine } from "@graphvim/vim";
import { For, Show } from "@solidjs/web";
import type { Host } from "./host.ts";

// The PR's place in its GitHub stack, from the live state: the stack, and
// the index of the PR among its entries (base first). Undefined when the PR
// is in no stack, or before the live state came.
export const place = (live: Live | undefined, number: number) => {
	const stack = live?.stack;
	const at = stack?.entries.findIndex((entry) => entry.number === number);
	return stack && at !== undefined && at >= 0 ? { stack, at } : undefined;
};

// The PR `dir` places up the stack (1, towards its top) or down (-1,
// towards its base), or why there is none.
export const neighbour = (
	live: Live | undefined,
	number: number,
	dir: 1 | -1,
) => {
	const p = place(live, number);
	if (!p) return { why: "This PR is in no GitHub stack" };
	const next = p.stack.entries[p.at + dir];
	if (next) return { next };
	return {
		why:
			dir > 0
				? `#${number} is the top of its stack`
				: `#${number} is the base of its stack, on ${p.stack.baseRefName}`,
	};
};

const key = (engine: Engine | undefined, command: string) => {
	const first = engine && keysOf(engine, command)[0];
	return first ? ` (${first})` : "";
};

// Next to the PR's number: its place in the stack, and links to the PRs
// below and above it.
export function StackLine(props: {
	host: Host;
	engine: Engine | undefined;
	number: number;
}) {
	const p = () => place(props.host.live(), props.number);
	const step = (entry: StackEntry | undefined, dir: 1 | -1, base: string) => {
		const arrow = dir > 0 ? "↑" : "↓";
		if (!entry)
			return (
				<span class="is-end">
					{arrow}
					{dir > 0 ? "top" : base}
				</span>
			);
		const command = dir > 0 ? "review.stackUp" : "review.stackDown";
		return (
			<Show
				when={props.host.openPr}
				fallback={
					<span>
						{arrow}#{entry.number}
					</span>
				}
			>
				{(open) => (
					<button
						type="button"
						title={`${dir > 0 ? "Up" : "Down"} the stack to #${entry.number}: ${entry.title}${key(props.engine, command)}`}
						onClick={(ev) => {
							ev.currentTarget.blur();
							open()(entry.number);
						}}
					>
						{arrow}#{entry.number}
					</button>
				)}
			</Show>
		);
	};
	return (
		<Show when={p()}>
			{(p) => (
				<span class="gv-stack">
					<span
						title={`Its place in GitHub stack ${p().stack.number}, counting from ${p().stack.baseRefName}`}
					>
						{p().stack.entries[p().at]?.position}/{p().stack.size}
					</span>{" "}
					{step(p().stack.entries[p().at - 1], -1, p().stack.baseRefName)}{" "}
					{step(p().stack.entries[p().at + 1], 1, p().stack.baseRefName)}
				</span>
			)}
		</Show>
	);
}

// A stack entry's state, as the ladder says it.
const state = (entry: StackEntry) => {
	if (entry.state === "MERGED") return { text: "merged", tone: "merged" };
	if (entry.state === "CLOSED") return { text: "closed", tone: "muted" };
	if (entry.isDraft) return { text: "◌ draft", tone: "muted" };
	switch (entry.reviewDecision) {
		case "APPROVED":
			return { text: "approved", tone: "live" };
		case "CHANGES_REQUESTED":
			return { text: "changes requested", tone: "danger" };
		case "REVIEW_REQUIRED":
			return { text: "review required", tone: "muted" };
	}
	return { text: "open", tone: "muted" };
};

const CHECKS: Record<StackEntry["checks"], { mark: string; tone: string }> = {
	"": { mark: "", tone: "muted" },
	SUCCESS: { mark: "✓", tone: "live" },
	FAILURE: { mark: "✕", tone: "danger" },
	ERROR: { mark: "✕", tone: "danger" },
	PENDING: { mark: "●", tone: "pending" },
	EXPECTED: { mark: "●", tone: "pending" },
};

// The whole stack beside the description, top first down to its base
// branch: each PR's place, number, title, state and checks. A click opens
// that PR.
export function StackLadder(props: { host: Host; number: number }) {
	const p = () => place(props.host.live(), props.number);
	return (
		<Show when={p()}>
			{(p) => {
				return (
					<aside class="gv-ladder" aria-label="GitHub stack">
						<div class="gv-ladder-head">
							stack · {p().stack.entries[p().at]?.position}/{p().stack.size}
						</div>
						<ol>
							<For each={[...p().stack.entries].reverse()}>
								{(entry) => {
									const s = state(entry);
									const on = entry.number === props.number;
									return (
										<li
											class={{
												"is-on": on,
												"is-merged": entry.state === "MERGED",
												"is-draft": entry.isDraft,
											}}
										>
											<button
												type="button"
												title={entry.title}
												disabled={on || !props.host.openPr}
												onClick={(ev) => {
													ev.currentTarget.blur();
													props.host.openPr?.(entry.number);
												}}
											>
												<span class="gv-ladder-pr">
													<span class="pos">
														{entry.position}/{p().stack.size}
													</span>{" "}
													<span class="n">#{entry.number}</span>{" "}
													<span class="tt">{entry.title}</span>
												</span>
												<span class="gv-ladder-state">
													<span data-tone={s.tone}>{s.text}</span>
													<Show when={CHECKS[entry.checks].mark}>
														{(mark) => (
															<>
																{" "}
																<span data-tone={CHECKS[entry.checks].tone}>
																	{mark()}
																</span>
															</>
														)}
													</Show>
												</span>
											</button>
										</li>
									);
								}}
							</For>
							<li class="is-base">
								<span class="gv-ladder-pr">{p().stack.baseRefName}</span>
							</li>
						</ol>
					</aside>
				);
			}}
		</Show>
	);
}
