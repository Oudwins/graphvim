import {
	ago,
	CI,
	fitReviewers,
	hiddenReviewersTip,
	MERGE,
	mergeTip,
	REVIEW,
	reviewerShort,
	reviewerTip,
} from "@graphvim/inbox";
import type { Reviewer, SnapshotPr, Status } from "@graphvim/protocol";
import { For, type JSX, Show } from "@solidjs/web";

// The PR's state as the header names it: GitHub's, with a draft apart.
export const prState = (status: Status) => {
	if (status.state === "MERGED") return "merged";
	if (status.state === "CLOSED") return "closed";
	return status.isDraft ? "draft" : "open";
};

// GitHub's octicons for each state.
const ICONS = {
	open: "M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z",
	draft:
		"M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 14a2.25 2.25 0 1 1 0-4.5 2.25 2.25 0 0 1 0 4.5ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM14 7.5a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm0-4.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z",
	merged:
		"M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .001Z",
	closed:
		"M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.273a.75.75 0 0 1 1.06 0l.97.97.97-.97a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.97.97.97.97a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-.97-.97-.97.97a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l.97-.97-.97-.97a.75.75 0 0 1 0-1.06ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z",
};

// How long ago a merge or close was: "2d ago", "just now".
const since = (at: string | undefined) => {
	const short = at ? ago(at, Date.now()) : "";
	if (!short) return "";
	return short === "now" ? "just now" : `${short} ago`;
};

const sentence = (text: string) => text[0].toUpperCase() + text.slice(1);

const ciLine = (status: Status) =>
	`${CI[status.ci].mark} ${sentence(CI[status.ci].text)}`;

// The state pill's words and its tooltip, which spells out its marks.
const pill = (pr: SnapshotPr) => {
	const { status } = pr;
	const state = prState(status);
	if (state === "merged") {
		const sha = status.mergeCommit
			? ` as ${status.mergeCommit.slice(0, 7)}`
			: "";
		return {
			text: ["merged", since(status.mergedAt)].filter(Boolean).join(" · "),
			tip: `Merged into ${pr.baseRefName} ${since(status.mergedAt)}${sha}`,
		};
	}
	if (state === "closed")
		return {
			text: ["closed", since(status.closedAt)].filter(Boolean).join(" · "),
			tip: `Closed without merging ${since(status.closedAt)}`,
		};
	if (state === "draft")
		return {
			text: "draft",
			tip: `Draft: not ready for review\n${ciLine(status)}`,
		};
	return {
		text: "open",
		tip: `Open\n${ciLine(status)}\n${MERGE[status.merge].mark} ${mergeTip({ ...status, blocked: status.blocked ?? null, baseRefName: pr.baseRefName })}`,
	};
};

// The state at the start of the header's strip. An open PR's pill holds the
// inbox's CI and merge marks; its tooltip says what they mean.
export function StatePill(props: { pr: SnapshotPr }) {
	const status = () => props.pr.status;
	const state = () => prState(status());
	return (
		<span class="gv-state" data-state={state()} data-tip={pill(props.pr).tip}>
			<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
				<path d={ICONS[state()]} />
			</svg>
			{pill(props.pr).text}
			<Show when={state() === "open"}>
				<span class="gv-marks">
					<span data-ci={status().ci}>{CI[status().ci].mark}</span>
					<span data-m={status().merge}>{MERGE[status().merge].mark}</span>
				</span>
			</Show>
		</span>
	);
}

// The viewer among the PR's reviewers, if they are one.
export const viewerReviewer = (
	reviewers: Reviewer[],
	viewer: string | undefined,
) => reviewers.find((r) => r.kind === "user" && r.login === viewer);

// How many characters of reviewers the header shows before "+N".
const REVIEWERS_WIDTH = 48;

// Under the title: the reviewers as the inbox's reviews column shows them
// (+approved, !changes requested, ~commented, ?requested; the viewer is
// "me", first), `approve` right after the viewer's own mark (first when they
// are not a reviewer), then CI on a draft, whose pill has no marks.
export function Signals(props: {
	status: Status;
	reviewers: Reviewer[];
	viewer: string | undefined;
	approve: () => JSX.Element;
}) {
	const viewer = () => ({ login: props.viewer ?? "" });
	const me = () => viewerReviewer(props.reviewers, props.viewer);
	// The viewer first, so their mark and Approve never fall off the row.
	const ordered = () => {
		const mine = me();
		return mine
			? [mine, ...props.reviewers.filter((r) => r !== mine)]
			: props.reviewers;
	};
	const fit = () => fitReviewers(ordered(), viewer(), REVIEWERS_WIDTH);
	return (
		<div class="gv-signals">
			<span class="gv-reviewers">
				<Show when={!me()}>{props.approve()}</Show>
				<For each={fit().shown}>
					{(reviewer, i) => (
						<>
							<span
								data-state={reviewer.state}
								data-tip={reviewerTip(reviewer)}
							>
								{REVIEW[reviewer.state].mark}
								{reviewerShort(reviewer, viewer())}
							</span>
							<Show when={i() === 0 && me()}>{props.approve()}</Show>
						</>
					)}
				</For>
				<Show when={fit().hidden.length}>
					{(n) => (
						<span class="gv-more" data-tip={hiddenReviewersTip(fit().hidden)}>
							+{n()}
						</span>
					)}
				</Show>
				<Show when={!props.reviewers.length}>
					<span class="gv-no-reviewers">no reviewers</span>
				</Show>
			</span>
			<Show when={prState(props.status) === "draft"}>
				<span class="gv-dot" aria-hidden="true">
					·
				</span>
				<span data-ci={props.status.ci} data-tip={CI[props.status.ci].text}>
					{CI[props.status.ci].mark}{" "}
					{CI[props.status.ci].text.replace("checks ", "")}
				</span>
			</Show>
		</div>
	);
}
