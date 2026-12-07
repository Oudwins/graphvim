// The script of an exported review. Built on its own (vite.export.config.ts)
// so it carries the surface and static engines only: no highlighter,
// markdown or layout library.
import type { EngineTable } from "@graphvim/engines";
import { createStaticEngines } from "@graphvim/engines/static";
import { fileRules, Review } from "@graphvim/review";
import { render } from "@solidjs/web";
import { createStorage, storageKey } from "../host/storage.ts";
import { dataId, type ExportData } from "./assemble.ts";
import "@graphvim/ui/theme.css";
import "@graphvim/graph/graph.css";
import "@graphvim/review/review.css";
import "../base.css";

// Every lookup that finds nothing is logged: the view shows plain text
// instead, which means the export missed a request.
const reportMisses = (table: EngineTable): EngineTable => {
	const watch = <T,>(method: string, results: Record<string, T>) =>
		new Proxy(results, {
			get(target, key) {
				const value = Reflect.get(target, key);
				if (value === undefined && typeof key === "string")
					console.warn(`graphvim: no ${method} result for ${key}`);
				return value;
			},
		});
	return {
		markdown: watch("markdown", table.markdown),
		highlight: watch("highlight", table.highlight),
		layout: watch("layout", table.layout),
		signature: watch("signature", table.signature),
	};
};

const text = document.getElementById(dataId)?.textContent;
const root = document.getElementById("app");
if (text && root) {
	const data: ExportData = JSON.parse(text);
	render(
		() => (
			<Review
				host={{
					snapshot: () => data.snapshot,
					live: () => data.live ?? undefined,
					connection: () => "offline",
					engines: createStaticEngines(reportMisses(data.table)),
					storage: createStorage(storageKey(data.snapshot.pr)),
					files: fileRules(data.files),
				}}
			/>
		),
		root,
	);
}
