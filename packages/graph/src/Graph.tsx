import type { JSX } from "@solidjs/web";
import { For, Show } from "@solidjs/web";
import { createMemo, createSignal, flush, onSettled } from "solid-js";
import {
	clampZoom,
	fitLabel,
	readingOrder,
	visibleLines,
	wheelZoom,
} from "./geometry.ts";
import {
	CURSOR_ATTR,
	controllers,
	GRAPH_SURFACE,
	NODE_STOP,
} from "./registry.ts";

type GraphChange = "added" | "modified" | "removed" | "unchanged";

export type GraphNode = {
	id: string;
	label: string;
	kind?: string;
	badge?: string;
	changed?: GraphChange;
	// Newline separated, as the layout sized it.
	signature?: string;
};

export type GraphEdge = { from: string; to: string; label?: string };

export type LayoutBox = { x: number; y: number; width: number; height: number };

export type GraphNodeBox = LayoutBox & { lines: number };

export type GraphLayout = {
	width: number;
	height: number;
	nodes: Record<string, GraphNodeBox>;
	groups: {
		label: string;
		x: number;
		y: number;
		width: number;
		height: number;
	}[];
	edges: {
		points: { x: number; y: number }[];
		label?: { text: string; x: number; y: number };
	}[];
};

type GraphProps = {
	id: string;
	nodes: readonly GraphNode[];
	edges: readonly GraphEdge[];
	layout: GraphLayout | undefined;
	renderNode?: (node: GraphNode, box: GraphNodeBox) => JSX.Element;
	onActivate?: (nodeId: string) => void;
	selected?: string;
	// The zoom is kept by the caller: the canvas draws `zoom` and asks for a
	// new one through `onZoom`.
	zoom: number;
	onZoom: (zoom: number) => void;
};

const typing = (target: EventTarget | null) =>
	target instanceof HTMLElement &&
	(target.isContentEditable ||
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement);

export function Graph(props: GraphProps) {
	const zoom = () => props.zoom;
	const [panning, setPanning] = createSignal(false);
	let wrap: HTMLDivElement | undefined;

	const setZoom = (scale: number) => {
		props.onZoom(clampZoom(scale));
		flush();
		wrap
			?.querySelector(`[${CURSOR_ATTR}]`)
			?.scrollIntoView({ block: "center", inline: "center" });
	};

	// Nodes come in reading order, so j and k walk into the graph top-down.
	const nodes = createMemo(() => {
		const layout = props.layout;
		if (!layout) return [];
		const placed = props.nodes.flatMap((node) => {
			const box = layout.nodes[node.id];
			return box ? [{ node, box }] : [];
		});
		return readingOrder(placed, (item) => item.box);
	});

	const edges = createMemo(() =>
		(props.layout?.edges ?? []).map((route, i) => ({
			route,
			edge: props.edges[i],
		})),
	);

	onSettled(() => {
		const el = wrap;
		if (!el) return;
		controllers.set(el, {
			size: () => props.layout,
			zoom,
			setZoom,
			activate: (nodeId) => props.onActivate?.(nodeId),
		});

		// Space + drag pans: sideways inside the wrapper, up and down the page.
		let drag: {
			x: number;
			y: number;
			left: number;
			top: number;
			moved: boolean;
		} | null = null;
		let dragged = false;
		const keydown = (ev: KeyboardEvent) => {
			if (ev.key !== " " || typing(ev.target) || !el.matches(":hover")) return;
			ev.preventDefault();
			setPanning(true);
		};
		const keyup = (ev: KeyboardEvent) => {
			if (ev.key === " ") setPanning(false);
		};
		const blur = () => {
			setPanning(false);
			drag = null;
		};
		const pointerdown = (ev: PointerEvent) => {
			if (!panning()) return;
			ev.preventDefault();
			drag = {
				x: ev.clientX,
				y: ev.clientY,
				left: el.scrollLeft,
				top: window.scrollY,
				moved: false,
			};
		};
		const pointermove = (ev: PointerEvent) => {
			if (!drag) return;
			drag.moved = true;
			el.scrollLeft = drag.left - (ev.clientX - drag.x);
			window.scrollTo(window.scrollX, drag.top - (ev.clientY - drag.y));
		};
		// The click that ends a drag is dropped, even once Space is released.
		const pointerup = () => {
			dragged = Boolean(drag?.moved);
			drag = null;
			setTimeout(() => {
				dragged = false;
			});
		};
		const click = (ev: MouseEvent) => {
			if (!panning() && !dragged) return;
			ev.stopPropagation();
			ev.preventDefault();
		};
		// Pinch and Ctrl/⌘-scroll zoom.
		const wheel = (ev: WheelEvent) => {
			if (!ev.ctrlKey && !ev.metaKey) return;
			ev.preventDefault();
			setZoom(wheelZoom(zoom(), ev.deltaY));
		};

		window.addEventListener("keydown", keydown);
		window.addEventListener("keyup", keyup);
		window.addEventListener("blur", blur);
		window.addEventListener("pointermove", pointermove);
		window.addEventListener("pointerup", pointerup);
		el.addEventListener("pointerdown", pointerdown);
		el.addEventListener("click", click, true);
		el.addEventListener("wheel", wheel, { passive: false });
		return () => {
			controllers.delete(el);
			window.removeEventListener("keydown", keydown);
			window.removeEventListener("keyup", keyup);
			window.removeEventListener("blur", blur);
			window.removeEventListener("pointermove", pointermove);
			window.removeEventListener("pointerup", pointerup);
			el.removeEventListener("pointerdown", pointerdown);
			el.removeEventListener("click", click, true);
			el.removeEventListener("wheel", wheel);
		};
	});

	const arrow = () => `gv-graph-arrow-${props.id}`;

	return (
		<div
			class="gv-graph"
			data-vim-surface={GRAPH_SURFACE}
			data-graph-id={props.id}
			data-panning={panning() ? "" : undefined}
			ref={(el) => {
				wrap = el;
			}}
		>
			<Show
				when={props.layout}
				fallback={<div class="gv-graph-placeholder">Laying out…</div>}
			>
				{(layout) => (
					<svg
						class="gv-graph-canvas"
						viewBox={`0 0 ${layout().width} ${layout().height}`}
						width={layout().width * zoom()}
						height={layout().height * zoom()}
					>
						<title>Graph</title>
						<defs>
							<marker
								id={arrow()}
								viewBox="0 0 10 10"
								refX={9}
								refY={5}
								markerWidth={7}
								markerHeight={7}
								orient="auto-start-reverse"
							>
								<path d="M0,0 L10,5 L0,10 z" />
							</marker>
						</defs>
						<For each={layout().groups}>
							{(group) => (
								<g class="gv-graph-group">
									<rect
										x={group.x}
										y={group.y}
										width={group.width}
										height={group.height}
										rx={8}
									/>
									<text x={group.x + 12} y={group.y + 20}>
										{fitLabel(group.label, group.width - 24)}
									</text>
								</g>
							)}
						</For>
						<For each={edges()}>
							{({ route, edge }) => (
								<g
									class="gv-graph-edge"
									data-from={edge?.from}
									data-to={edge?.to}
								>
									<polyline
										points={route.points.map((p) => `${p.x},${p.y}`).join(" ")}
										marker-end={`url(#${arrow()})`}
									/>
									<Show when={route.label}>
										{(label) => (
											<text x={label().x} y={label().y + 11}>
												{label().text}
											</text>
										)}
									</Show>
								</g>
							)}
						</For>
						<For each={nodes()}>
							{({ node, box }) => (
								<g
									class="gv-graph-node"
									data-vim-stop={NODE_STOP}
									data-vim-key={`${props.id}:${node.id}`}
									data-vim-x={box.x + box.width / 2}
									data-vim-y={box.y + box.height / 2}
									data-node-id={node.id}
									data-changed={node.changed}
									data-selected={props.selected === node.id ? "" : undefined}
								>
									<rect
										x={box.x}
										y={box.y}
										width={box.width}
										height={box.height}
										rx={6}
									/>
									<foreignObject
										x={box.x}
										y={box.y}
										width={box.width}
										height={box.height}
									>
										{props.renderNode ? (
											props.renderNode(node, box)
										) : (
											<Card node={node} box={box} />
										)}
									</foreignObject>
								</g>
							)}
						</For>
					</svg>
				)}
			</Show>
		</div>
	);
}

// The default node contents: label, kind and badge, then the signature.
// Sizes match how the layout estimated them.
function Card(props: { node: GraphNode; box: GraphNodeBox }) {
	const lines = createMemo(() =>
		visibleLines(props.node.signature, props.box.lines),
	);
	return (
		<div class="gv-graph-card">
			<div class="gv-graph-card-head">
				<span class="gv-graph-label">{props.node.label}</span>
				<Show when={props.node.kind}>
					{(kind) => (
						<span class="gv-graph-badge" data-badge="kind">
							{kind()}
						</span>
					)}
				</Show>
				<Show when={props.node.badge}>
					{(badge) => (
						<span class="gv-graph-badge" data-badge="badge">
							{badge()}
						</span>
					)}
				</Show>
			</div>
			<Show when={lines().shown.length > 0}>
				<div class="gv-graph-code">
					<For each={lines().shown}>{(line) => <div>{line}</div>}</For>
					<Show when={lines().hidden > 0}>
						<div class="gv-graph-more">… {lines().hidden} more lines</div>
					</Show>
				</div>
			</Show>
		</div>
	);
}
