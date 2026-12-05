import { escapeHtml } from "./escape";
import { key } from "./key";
import type { Engines, EngineTable } from "./types";

export function createStaticEngines(table: EngineTable): Engines {
	return {
		markdown: async (input) =>
			table.markdown[key("markdown", input)] ??
			`<p>${escapeHtml(input.text)}</p>`,
		highlight: async (input) =>
			table.highlight[key("highlight", input)] ??
			input.text.split("\n").map(escapeHtml),
		layout: async (input) =>
			table.layout[key("layout", input)] ?? {
				width: 0,
				height: 0,
				nodes: Object.fromEntries(
					input.nodes.map((n) => [
						n.id,
						{ x: 0, y: 0, width: 0, height: 0, lines: 0 },
					]),
				),
				groups: [],
				edges: input.edges.map(() => ({ points: [] })),
			},
		signature: async (input) =>
			table.signature[key("signature", input)] ??
			input.signature
				.split("\n")
				.map((text) => ({ text, html: escapeHtml(text) })),
	};
}
