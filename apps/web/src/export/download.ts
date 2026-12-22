import type { EngineTable } from "@graphvim/engines";
import type { Engines, Host } from "@graphvim/review";
import { assembleExport, exportFileName } from "./assemble.ts";
import { prerender } from "./prerender.tsx";

const fetchText = async (path: string) => {
	const res = await fetch(path);
	if (!res.ok) throw new Error(`${path}: ${res.status} ${res.statusText}`);
	return res.text();
};

const save = (html: string, name: string) => {
	const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

// The images and videos the daemon keeps for the PR, in rendered markdown,
// without a fragment (`#t=5`), which the data URL then keeps.
const MEDIA = /(?<= src=")\/api\/pr\/[^"]+\/media\/[^"#]+/g;

const dataUrl = async (path: string) => {
	const res = await fetch(path);
	// Missing on the page too: it does not hold up the file.
	if (!res.ok) return path;
	const blob = await res.blob();
	return new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
};

// The file has no daemon to load media from, so it holds them.
const inlineMedia = async (markdown: EngineTable["markdown"]) => {
	for (const [key, html] of Object.entries(markdown)) {
		const urls = new Map<string, string>();
		for (const path of new Set(html.match(MEDIA)))
			urls.set(path, await dataUrl(path));
		markdown[key] = html.replace(MEDIA, (path) => urls.get(path) ?? path);
	}
};

let running = false;

// What an export says as it goes. A `brief` message (a clean save) goes away
// by itself; the others stay until the next one or until closed.
export type ExportStatus = (text: string, brief?: boolean) => void;

// Saves the review as one HTML file that works with no server: the export
// bundle built next to the app, the snapshot, the live threads as they are
// now, and every engine result the tabs need. `status` gets progress, then
// the file's name when saved, what is missing when saved without every
// result, or the failure.
export async function exportReview(
	host: Host,
	engines: Engines,
	status: ExportStatus,
) {
	if (running) return;
	running = true;
	try {
		status("Exporting: loading the page bundle…");
		const [js, css] = await Promise.all([
			fetchText("/export/review.js"),
			fetchText("/export/review.css"),
		]);
		// The document and threads as they are now: an update that arrives
		// while the tabs render is left out, so the file holds only what was
		// rendered.
		// The tabs' history stays on this machine: the file holds the tabs.
		const { history: _, ...snapshot } = host.snapshot();
		const live = host.live();
		const { table, late } = await prerender(
			{ ...host, snapshot: () => snapshot, live: () => live },
			engines,
			(done, total) =>
				status(
					`Exporting: rendering tab ${Math.min(done + 1, total)} of ${total}…`,
				),
		);
		await inlineMedia(table.markdown);
		const { pr } = snapshot;
		const name = exportFileName(pr);
		save(
			assembleExport({
				title: `${pr.title} · ${pr.owner}/${pr.repo}#${pr.number}`,
				css,
				js,
				data: {
					snapshot,
					live: live ?? null,
					table,
					files: host.files?.layers ?? [],
				},
			}),
			name,
		);
		if (late.length)
			status(
				`Saved, but ${late.map((title) => `"${title}"`).join(", ")} did not finish rendering in 30 s; some of it shows as plain text in the file.`,
			);
		else status(`Saved ${name}`, true);
	} catch (err) {
		status(
			`Export failed: ${err instanceof Error ? err.message : String(err)}`,
		);
	} finally {
		running = false;
	}
}
