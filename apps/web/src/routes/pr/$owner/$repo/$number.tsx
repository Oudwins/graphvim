import { Chat } from "@graphvim/chat";
import type { Snapshot } from "@graphvim/protocol";
import { Review } from "@graphvim/review";
import type { Engine } from "@graphvim/vim";
import { Show } from "@solidjs/web";
import {
	createFileRoute,
	getRouteApi,
	useLocation,
	useNavigate,
} from "@tanstack/solid-router";
import { createEffect, createSignal, onSettled, untrack } from "solid-js";
import { Page } from "../../../../components/Page.tsx";
import type { ExportStatus } from "../../../../export/download.ts";
import { createLiveChatHost } from "../../../../host/chat.ts";
import * as docs from "../../../../host/docs.ts";
import { createLiveHost } from "../../../../host/live.ts";

export const Route = createFileRoute("/pr/$owner/$repo/$number")({
	// The page builds its host from a document it reads once per visit and
	// keeps it current from there, so each visit reads the document anew and
	// a visit in progress never reloads it behind the host's back. The route
	// has no loader: the frame shows at once, whatever the daemon takes.
	remountDeps: ({ params }) => params,
	component: PrPage,
});

const root = getRouteApi("__root__");

// How long the frame waits for the document before it says "Loading…": a
// PR the daemon has stored (every PR the inbox lists, once prepared) answers
// well within it, so its page never shows the loading state.
const LOADING_AFTER_MS = 300;

// The PR's frame, from the inbox row it was opened from when there is one,
// until the document is in; then its page.
function PrPage() {
	const params = Route.useParams();
	const row = useLocation({ select: (location) => location.state.pr });
	// The document the inbox warmed shows at once; else it is read now.
	const warmed = docs.take(untrack(params));
	const [doc, setDoc] = createSignal<Snapshot | undefined>(warmed.doc);
	const [failure, setFailure] = createSignal<Error>();
	const [slow, setSlow] = createSignal(false);
	if (!warmed.doc) warmed.read.then(setDoc, setFailure);
	onSettled(() => {
		const timer = setTimeout(() => setSlow(true), LOADING_AFTER_MS);
		return () => clearTimeout(timer);
	});
	const name = () => {
		const pr = row() ?? params();
		return `${pr.owner}/${pr.repo}#${pr.number}`;
	};
	document.title = untrack(() => {
		const title = row()?.title;
		return title ? `${title} · ${name()}` : name();
	});
	return (
		<Show
			when={doc()}
			fallback={
				<Show
					when={failure()}
					fallback={
						<div class="gv-review" data-pr-frame>
							<div class="gv-top">
								<header class="gv-header">
									<div class="gv-strip">
										<span class="gv-ref">{name()}</span>
									</div>
									<div class="gv-header-main">
										<div class="gv-lead">
											<h1 class="gv-title">{row()?.title}</h1>
										</div>
									</div>
								</header>
							</div>
							<main class="gv-main">
								<Show when={slow()}>
									<p>Loading…</p>
								</Show>
							</main>
						</div>
					}
				>
					{(error) => (
						<Page title={`Could not open ${name()}`}>
							<p>{error().message}</p>
						</Page>
					)}
				</Show>
			}
		>
			{(initial) => <PrView initial={initial()} />}
		</Show>
	);
}

function PrView(props: { initial: Snapshot }) {
	// The export's message: a brief one goes after a few seconds, any can be
	// closed with its button or Escape.
	const [exporting, setExporting] = createSignal("");
	let fade: ReturnType<typeof setTimeout> | undefined;
	const onExport: ExportStatus = (text, brief) => {
		clearTimeout(fade);
		setExporting(text);
		if (brief) fade = setTimeout(() => setExporting(""), 4000);
	};
	const navigate = useNavigate();
	// A PR up or down the stack is in this repository, addressed as this one.
	const key = untrack(() => props.initial.pr.key);
	const { host, connect } = createLiveHost(
		untrack(() => props.initial),
		onExport,
		() => navigate({ to: "/" }),
		(number) =>
			navigate({
				to: "/pr/$owner/$repo/$number",
				params: { owner: key.owner, repo: key.repo, number: String(number) },
				// Its frame shows its title from the stack at once.
				state: {
					pr: {
						owner: key.owner,
						repo: key.repo,
						number,
						title:
							host
								.snapshot()
								.pr.stack?.entries.find((entry) => entry.number === number)
								?.title ?? "",
					},
				},
			}),
		untrack(root.useLoaderData()),
	);
	onSettled(connect);
	onSettled(() => {
		const onKey = (ev: KeyboardEvent) => {
			if (ev.key === "Escape") setExporting("");
		};
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("keydown", onKey);
			clearTimeout(fade);
		};
	});

	// The agent chat, on the page's engine once the surface has one.
	const chat = createLiveChatHost(untrack(() => props.initial.pr.key));
	onSettled(chat.connect);
	const [engine, setEngine] = createSignal<Engine>();

	createEffect(
		() => host.snapshot().pr,
		(pr) => {
			document.title = `${pr.title} · ${pr.owner}/${pr.repo}#${pr.number}`;
		},
	);

	return (
		<>
			<Review
				host={host}
				onEngine={(e) => {
					setEngine(() => e);
					return () => setEngine(undefined);
				}}
			/>
			<Chat
				host={chat.host}
				page={host}
				engine={engine()}
				bindings={host.keys?.groups.chat}
			/>
			<Show when={exporting()}>
				<div class="fixed right-4 bottom-10 z-10 flex items-start gap-3 rounded border border-[var(--gv-border)] bg-[var(--gv-bg-raised)] px-3 py-2 text-sm shadow">
					<output>{exporting()}</output>
					<button
						type="button"
						aria-label="Close"
						onClick={() => setExporting("")}
					>
						×
					</button>
				</div>
			</Show>
		</>
	);
}
