import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import type { LayoutInput, LayoutNode, LayoutResult } from "../types";

const card = {
	maxLines: 12,
	maxChars: 72,
	indent: 4,
	labelChar: 7.8,
	kindChar: 6.6,
	codeChar: 7.1,
	codeLine: 17,
	head: 36,
};

const rows = (line: string) =>
	line.length <= card.maxChars
		? 1
		: 1 +
			Math.ceil((line.length - card.maxChars) / (card.maxChars - card.indent));

function nodeSize(node: LayoutNode) {
	const lines = node.signature?.split("\n").slice(0, card.maxLines) ?? [];
	const badges = [node.kind, node.tier].reduce(
		(width, text) => width + (text ? text.length * card.kindChar + 26 : 0),
		0,
	);
	const head =
		node.label.length * card.labelChar +
		badges +
		28 +
		(node.types?.length ? 48 : 0);
	const code =
		Math.min(Math.max(0, ...lines.map((line) => line.length)), card.maxChars) *
			card.codeChar +
		40;
	return {
		width: Math.max(head, lines.length ? code : 0),
		height:
			card.head +
			(lines.length
				? lines.reduce((sum, line) => sum + rows(line), 0) * card.codeLine + 10
				: 0),
		lines: lines.length,
	};
}

// The document's node ids are prefixed in the layout, so none can be taken
// for one of the layout's own ids (`root`, `group:<n>`, `edge:<n>`).
const nodeId = (id: string) => `node:${id}`;

export async function layout({
	nodes,
	edges,
}: LayoutInput): Promise<LayoutResult> {
	const sizes = new Map(nodes.map((node) => [node.id, nodeSize(node)]));
	const child = (node: LayoutNode) => {
		const { width, height } = sizes.get(node.id)!;
		return { id: nodeId(node.id), width, height };
	};
	const groups = [
		...new Set(nodes.flatMap((node) => (node.group ? [node.group] : []))),
	];
	const graph: ElkNode = {
		id: "root",
		layoutOptions: {
			"elk.algorithm": "layered",
			"elk.direction": "DOWN",
			"elk.hierarchyHandling": "INCLUDE_CHILDREN",
			"elk.edgeRouting": "ORTHOGONAL",
			"elk.spacing.nodeNode": "28",
			"elk.layered.spacing.nodeNodeBetweenLayers": "48",
			"elk.padding": "[top=12,left=12,bottom=12,right=12]",
			"elk.json.shapeCoords": "ROOT",
			"elk.json.edgeCoords": "ROOT",
		},
		children: [
			...nodes.filter((node) => !node.group).map(child),
			...groups.map((group, i) => ({
				id: `group:${i}`,
				layoutOptions: {
					"elk.padding": "[top=32,left=14,bottom=14,right=14]",
				},
				children: nodes.filter((node) => node.group === group).map(child),
			})),
		],
		edges: edges.map<ElkExtendedEdge>((edge, i) => ({
			id: `edge:${i}`,
			sources: [nodeId(edge.from)],
			targets: [nodeId(edge.to)],
			labels: edge.label
				? [{ text: edge.label, width: edge.label.length * 6.6, height: 14 }]
				: [],
		})),
	};
	// elk is most of the worker's code: loaded with the first graph, so
	// highlighting and markdown do not wait for it.
	const { default: ELK } = await import("elkjs/lib/elk.bundled.js");
	const result = await new ELK().layout(graph);

	const boxes = (result.children ?? []).flatMap((c) => [
		c,
		...(c.children ?? []),
	]);
	const box = (id: string) => {
		const {
			x = 0,
			y = 0,
			width = 0,
			height = 0,
		} = boxes.find((b) => b.id === id)!;
		return { x, y, width, height };
	};
	return {
		width: result.width ?? 0,
		height: result.height ?? 0,
		nodes: Object.fromEntries(
			nodes.map((node) => [
				node.id,
				{ ...box(nodeId(node.id)), lines: sizes.get(node.id)!.lines },
			]),
		),
		groups: groups.map((label, i) => ({ label, ...box(`group:${i}`) })),
		edges: (result.edges ?? []).map((edge) => ({
			points: (edge.sections ?? []).flatMap((s) => [
				s.startPoint,
				...(s.bendPoints ?? []),
				s.endPoint,
			]),
			label: edge.labels?.[0] && {
				text: edge.labels[0].text!,
				x: edge.labels[0].x ?? 0,
				y: edge.labels[0].y ?? 0,
			},
		})),
	};
}
