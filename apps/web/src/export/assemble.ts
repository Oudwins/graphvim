import type { EngineTable } from "@graphvim/engines";
import type { Live, Snapshot } from "@graphvim/protocol";
import type { FileRule } from "@graphvim/review";

// What an exported page reads at start.
export type ExportData = {
	snapshot: Snapshot;
	live: Live | null;
	table: EngineTable;
	// The config file's rules for the PR's files, so the file folds and
	// counts reviewed hunks as the page did.
	files: readonly (readonly FileRule[])[];
};

export const dataId = "graphvim-data";

const escapeHtml = (text: string) =>
	text.replace(
		/[&<>"]/g,
		(c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c,
	);

// Inline script and style contents must not close their element early, nor
// open an HTML comment that changes how the parser finds the end.
export const inlineScript = (js: string) =>
	js.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
export const inlineStyle = (css: string) =>
	css.replace(/<\/(style)/gi, "<\\/$1");
// In JSON every "<" can be written as <, which JSON.parse reads back.
export const inlineJson = (value: unknown) =>
	JSON.stringify(value).replace(/</g, "\\u003c");

export const exportFileName = (pr: { repo: string; number: number }) =>
	`${pr.repo}-${pr.number}-review.html`;

export const assembleExport = (parts: {
	title: string;
	css: string;
	js: string;
	data: ExportData;
}) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(parts.title)}</title>
<style>${inlineStyle(parts.css)}</style>
</head>
<body>
<div id="app"></div>
<script type="application/json" id="${dataId}">${inlineJson(parts.data)}</script>
<script>${inlineScript(parts.js)}</script>
</body>
</html>
`;
