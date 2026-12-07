import { Inbox } from "@graphvim/inbox";
import {
	createFileRoute,
	getRouteApi,
	useNavigate,
} from "@tanstack/solid-router";
import { untrack } from "solid-js";
import { createInboxHost } from "../host/inbox.ts";

export const Route = createFileRoute("/")({ component: Home });

const root = getRouteApi("__root__");

// The inbox of the viewer's open PRs. A PR opens on its own page, addressed
// by its key, in this tab, with its row for the page's frame.
function Home() {
	const navigate = useNavigate();
	document.title = "graphvim";
	const host = createInboxHost(
		(pr) =>
			navigate({
				to: "/pr/$owner/$repo/$number",
				params: {
					owner: pr.key.owner,
					repo: pr.key.repo,
					number: String(pr.key.number),
				},
				state: { pr },
			}),
		untrack(root.useLoaderData()).keys,
	);
	return <Inbox host={host} />;
}
