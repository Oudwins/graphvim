import { Graph, type GraphNodeBox } from "@graphvim/graph";
import type { GraphNode, InterfacesNode } from "@graphvim/protocol";
import { keysOf } from "@graphvim/ui";
import { For, Show } from "@solidjs/web";
import { createMemo } from "solid-js";
import { engineResult } from "../code/async.ts";
import { Markdown } from "../code/Markdown.tsx";
import { useReview } from "../context.ts";
import { cardLines, type TypeDefinition, withAliasValues } from "./logic.ts";
import { Badge, CodeToggle, Summary } from "./parts.tsx";
import { type SigLine, SignatureLine } from "./signature.tsx";
import type { BlockOf } from "./types.ts";

type Node = GraphNode | InterfacesNode;

const tierLabels = {
	"stored-or-wire": "stored / wire",
	"cross-feature": "cross-feature",
};

const tierOf = (node: Node) => ("tier" in node ? node.tier : undefined);
const previousOf = (node: Node) =>
	"previousSignature" in node ? node.previousSignature : undefined;
const typeRefsOf = (node: Node) => ("types" in node ? node.types : []);

// A graph block or the graph of an interfaces block: the summary, the
// diagram, and a details section per node in the order the block lists
// them. Enter on a node (or a second click) jumps to its details; Ctrl-o
// comes back.
//
// Every node's signature is requested when the view mounts. Cards are sized
// by the lines they draw (diff signs and alias values included), so a graph
// with a changed signature is laid out once its diff is in.
export function NodeGraph(props: {
	block: BlockOf<"graph"> | BlockOf<"interfaces">;
	id: string;
}) {
	const review = useReview();
	const nodes = (): readonly Node[] => props.block.nodes;
	const registry = createMemo(
		() =>
			new Map(
				("types" in props.block ? props.block.types : []).map((type) => [
					type.id,
					type,
				]),
			),
	);
	const definitionsOf = (node: Node) =>
		typeRefsOf(node).flatMap((ref) => registry().get(ref.id) ?? []);

	// Signatures are highlighted in the language of the code they come from.
	const pathOf = (node: Node) =>
		review.hunk(node.refs[0]?.hunk ?? "")?.path ?? node.group ?? "";
	const signatures = engineResult(
		() =>
			nodes().flatMap((node) =>
				node.signature
					? [
							{
								id: node.id,
								input: {
									signature: node.signature,
									previous: previousOf(node),
									path: pathOf(node),
								},
							},
						]
					: [],
			),
		async (list) =>
			new Map(
				await Promise.all(
					list.map(
						async ({ id, input }) =>
							[id, await review.host.engines.signature(input)] as const,
					),
				),
			),
	);
	const linesOf = (node: Node): readonly SigLine[] =>
		signatures()?.get(node.id) ??
		node.signature?.split("\n").map((text) => ({ text })) ??
		[];

	// The text a card draws, or null while its diff is not in yet.
	const drawn = (node: Node) => {
		if (!node.signature) return undefined;
		const definitions = definitionsOf(node);
		if (!previousOf(node))
			return node.signature
				.split("\n")
				.map((line) => withAliasValues(line, definitions, false))
				.join("\n");
		const lines = signatures()?.get(node.id);
		if (!lines) return null;
		return lines
			.map((line: SigLine) =>
				line.t
					? `${line.t} ${withAliasValues(line.text, definitions, line.t === "-")}`
					: withAliasValues(line.text, definitions, false),
			)
			.join("\n");
	};
	const layoutInput = createMemo(() => {
		const sized = nodes().map((node) => ({ node, signature: drawn(node) }));
		if (sized.some((entry) => entry.signature === null)) return undefined;
		return {
			nodes: sized.map(({ node, signature }) => ({
				id: node.id,
				label: node.label,
				kind: node.kind,
				tier: tierOf(node),
				group: node.group,
				signature: signature ?? undefined,
				types: definitionsOf(node).length
					? typeRefsOf(node).map((ref) => ({ id: ref.id }))
					: undefined,
			})),
			edges: props.block.edges,
		};
	});
	const layout = engineResult(layoutInput, (input) =>
		review.host.engines.layout(input),
	);

	let root: HTMLDivElement | undefined;
	const activate = (nodeId: string) => {
		const head = [...(root?.querySelectorAll("[data-detail]") ?? [])]
			.find((el) => el.getAttribute("data-detail") === nodeId)
			?.querySelector("[data-vim-stop]");
		if (head instanceof HTMLElement)
			review.engine()?.setCursor(head, { pushJump: true });
	};
	// Type names and the Types button open the inspector.
	const onClick = (ev: MouseEvent) => {
		if (!(ev.target instanceof Element)) return;
		const button = ev.target.closest("[data-type-id], [data-inspect-types]");
		const node = button
			?.closest("[data-types-node]")
			?.getAttribute("data-types-node");
		if (!button || !node) return;
		ev.stopPropagation();
		review.inspect({
			block: props.id,
			node,
			type: button.getAttribute("data-type-id") ?? undefined,
		});
	};

	return (
		<div
			class="gv-node-graph"
			ref={(el) => {
				root = el;
				el.addEventListener("click", onClick);
			}}
		>
			<Summary text={props.block.summary} id={props.id} />
			<Graph
				id={props.id}
				nodes={nodes()}
				edges={props.block.edges}
				layout={layout()}
				zoom={review.zoom(props.id)}
				onZoom={(zoom) => review.setZoom(props.id, zoom)}
				onActivate={activate}
				renderNode={(graphNode, box) => (
					<Show when={nodes().find((node) => node.id === graphNode.id)}>
						{(node) => (
							<Card
								node={node()}
								box={box}
								block={props.id}
								lines={linesOf(node())}
								definitions={definitionsOf(node())}
							/>
						)}
					</Show>
				)}
			/>
			<For each={nodes()}>
				{(node) => (
					<Detail
						node={node}
						id={`${props.id}/${node.id}`}
						block={props.id}
						lines={linesOf(node)}
						definitions={definitionsOf(node)}
					/>
				)}
			</For>
		</div>
	);
}

// What a node with referenced types carries, so `gd` and clicks find the
// contract to inspect.
const typesAttrs = (
	block: string,
	node: Node,
	definitions: readonly TypeDefinition[],
) =>
	definitions.length
		? { "data-types-block": block, "data-types-node": node.id }
		: {};

// A node's card. Fonts and sizes match what the layout engine estimated.
function Card(props: {
	node: Node;
	box: GraphNodeBox;
	block: string;
	lines: readonly SigLine[];
	definitions: readonly TypeDefinition[];
}) {
	const shown = createMemo(() => cardLines(props.lines, props.box.lines));
	const tier = () => tierOf(props.node);
	const review = useReview();
	const inspect = () => {
		const engine = review.engine();
		const key = engine && keysOf(engine, "types.inspect")[0];
		return key ? `Inspect types (${key})` : "Inspect types";
	};
	return (
		<div
			class="gv-graph-card"
			data-tier={tier()}
			{...typesAttrs(props.block, props.node, props.definitions)}
		>
			<div class="gv-graph-card-head">
				<span class="gv-graph-label">{props.node.label}</span>
				<Show when={props.node.kind}>
					{(kind) => (
						<span class="gv-graph-badge" data-badge="kind">
							{kind()}
						</span>
					)}
				</Show>
				<Show when={tier()}>
					{(tier) => (
						<span class="gv-graph-badge" data-badge="tier" data-tier={tier()}>
							{tierLabels[tier()]}
						</span>
					)}
				</Show>
				<Show when={props.definitions.length > 0}>
					<button
						type="button"
						class="gv-type-shortcut"
						title={inspect()}
						data-inspect-types
					>
						Types
					</button>
				</Show>
			</div>
			<Show when={shown().shown.length > 0}>
				<div class="gv-graph-code">
					<For each={shown().shown}>
						{(line) => (
							<SignatureLine line={line} definitions={props.definitions} />
						)}
					</For>
					<Show when={shown().hidden > 0}>
						<div class="gv-graph-more">… {shown().hidden} more lines</div>
					</Show>
				</div>
			</Show>
		</div>
	);
}

// A node's details: role and change, the whole signature, pseudocode and
// the code behind it.
function Detail(props: {
	node: Node;
	id: string;
	block: string;
	lines: readonly SigLine[];
	definitions: readonly TypeDefinition[];
}) {
	const meta = () => {
		const tier = tierOf(props.node);
		return [props.node.kind, tier && tierLabels[tier], props.node.group]
			.filter(Boolean)
			.join(" · ");
	};
	return (
		<section
			class="gv-section gv-detail"
			data-detail={props.node.id}
			{...typesAttrs(props.block, props.node, props.definitions)}
		>
			<div
				class="gv-section-head"
				data-vim-stop="section-head"
				data-vim-group="section block"
				data-vim-key={props.id}
			>
				<h2>
					{props.node.label} <Badge text={props.node.changed} />
				</h2>
				<Show when={meta()}>
					<div class="gv-meta-line">{meta()}</div>
				</Show>
			</div>
			<Markdown text={props.node.description} id={`${props.id}/description`} />
			<Show when={props.lines.length > 0}>
				<div class="gv-signature">
					<For each={props.lines}>
						{(line, i) => (
							<SignatureLine
								line={line}
								definitions={props.definitions}
								id={`${props.id}/sig:${i()}`}
							/>
						)}
					</For>
				</div>
			</Show>
			<Show when={props.node.pseudocode.length > 0}>
				<div class="gv-steps">
					<For each={props.node.pseudocode}>
						{(step, i) => (
							<div
								class="gv-step"
								data-vim-stop="text"
								data-vim-key={`${props.id}/step:${i()}`}
							>
								{step}
							</div>
						)}
					</For>
				</div>
			</Show>
			<CodeToggle id={props.id} refs={props.node.refs} />
		</section>
	);
}
