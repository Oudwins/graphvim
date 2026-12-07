import {
	type Binding,
	type Command,
	type Engine,
	STOP_ATTR,
	type Stop,
	SURFACE_ATTR,
	surfaceOf,
} from "@graphvim/vim";
import {
	centreOffset,
	fitScale,
	nearestInDirection,
	stepZoom,
} from "./geometry.ts";
import {
	CURSOR_ATTR,
	controllers,
	GRAPH_SURFACE,
	NODE_ATTR,
	NODE_STOP,
} from "./registry.ts";

const graphOf = (stop: Stop | null) => {
	const surface = stop && surfaceOf(stop);
	return surface?.getAttribute(SURFACE_ATTR) === GRAPH_SURFACE ? surface : null;
};

const onGraphNode = (stop: Stop) =>
	stop.kind === NODE_STOP && graphOf(stop) !== null;

// Moves to the nearest node in a direction; j and k leave the graph to the
// next stop outside it when there is none.
function spatial(engine: Engine, dx: number, dy: number, count: number) {
	const cursor = engine.cursor();
	const graph = graphOf(cursor);
	if (!cursor || !graph || cursor.kind !== NODE_STOP) return false;
	const nodes = engine
		.stops()
		.filter((stop) => stop.kind === NODE_STOP && graphOf(stop) === graph);
	let at = cursor;
	for (let step = 0; step < Math.max(1, count); step++) {
		const from = at;
		const next =
			from.pos &&
			nearestInDirection(
				from.pos,
				nodes.filter((node) => node !== from),
				(node) => node.pos,
				dx,
				dy,
			);
		if (next) {
			at = next;
			continue;
		}
		if (dy) {
			const outside = engine.findStop(
				at,
				dy > 0 ? 1 : -1,
				(stop) => graphOf(stop) !== graph,
			);
			if (outside) at = outside;
		}
		break;
	}
	engine.setCursor(at);
	return true;
}

// The canvas the cursor is on, with its controller.
function cursorGraph(engine: Engine) {
	const graph = graphOf(engine.cursor());
	const controller = graph && controllers.get(graph);
	if (!graph || !controller) {
		engine.flash("No graph under the cursor");
		return null;
	}
	return { graph, controller };
}

function zoom(
	engine: Engine,
	next: (scale: number, graph: Element) => number | undefined,
) {
	const target = cursorGraph(engine);
	if (!target) return;
	const scale = next(target.controller.zoom(), target.graph);
	if (scale === undefined) return;
	target.controller.setZoom(scale);
	engine.flash(`Zoom ${Math.round(target.controller.zoom() * 100)}%`);
}

const directions = [
	["left", -1, 0, ["h", "ArrowLeft"], "Node to the left"],
	["right", 1, 0, ["l", "ArrowRight"], "Node to the right"],
	["up", 0, -1, ["k", "ArrowUp"], "Node above; leaves the graph at the top"],
	["down", 0, 1, ["j", "ArrowDown"], "Node below; leaves the graph at the end"],
] as const;

const onNode = (
	sequence: string,
	command: string,
	description: string,
): Binding => ({
	sequence,
	command,
	when: onGraphNode,
	group: "Graphs",
	description,
});

// The graph's keys. They only take over while the cursor is on a graph
// node; elsewhere the page's own still run.
export const GRAPH_BINDINGS: Binding[] = [
	...directions.flatMap(([name, , , keys, description]) =>
		keys.map((sequence) => onNode(sequence, `graph.${name}`, description)),
	),
	onNode("+", "graph.zoomIn", "Zoom in (pinch or Ctrl-scroll too)"),
	onNode("-", "graph.zoomOut", "Zoom out"),
	onNode("=", "graph.fit", "Fit the whole graph on screen"),
	onNode("0", "graph.actualSize", "Actual size"),
	onNode("Enter", "graph.activate", "Open the node"),
];

// Defines the graph commands and binds `bindings` (the defaults, or the
// config file's). Returns a function that undoes all of it.
export function registerGraphCommands(
	engine: Engine,
	bindings: readonly Binding[] = GRAPH_BINDINGS,
) {
	const undo: (() => void)[] = [];

	for (const [name, dx, dy] of directions)
		undo.push(
			engine.defineCommand(`graph.${name}`, ({ count }) => {
				if (!spatial(engine, dx, dy, count))
					engine.execute(`spatial.${name}`, { count });
			}),
		);

	const commands: Record<string, Command> = {
		"graph.zoomIn": ({ count }) =>
			zoom(engine, (scale) => stepZoom(scale, 1, count)),
		"graph.zoomOut": ({ count }) =>
			zoom(engine, (scale) => stepZoom(scale, -1, count)),
		"graph.fit": () =>
			zoom(engine, (_, graph) => {
				const size = controllers.get(graph)?.size();
				return (
					size &&
					fitScale(size, {
						width: graph.clientWidth - 32,
						height: window.innerHeight - 64,
					})
				);
			}),
		"graph.actualSize": () => zoom(engine, () => 1),
		"graph.activate": () => activate(engine),
	};
	for (const [id, run] of Object.entries(commands))
		undo.push(engine.defineCommand(id, run));
	for (const binding of bindings) undo.push(engine.bind(binding));

	// The cursor node is marked for CSS, and a node off to the side of a wide
	// graph scrolls into the middle. Clicks leave the scroll alone.
	let marked: Element | null = null;
	let clicking = false;
	undo.push(
		engine.on("cursor", () => {
			const stop = engine.cursor();
			const node = stop && onGraphNode(stop) ? stop.el : null;
			if (node === marked) return;
			marked?.removeAttribute(CURSOR_ATTR);
			marked = node;
			const graph = node && graphOf(stop);
			if (!node || !graph) return;
			node.setAttribute(CURSOR_ATTR, "");
			if (!clicking)
				graph.scrollLeft += centreOffset(
					node.getBoundingClientRect(),
					graph.getBoundingClientRect(),
				);
		}),
	);

	// A click takes the cursor to a node; a click on the cursor node opens it.
	const onClick = (ev: MouseEvent) => {
		if (!(ev.target instanceof Element)) return;
		const node = ev.target.closest(`[${STOP_ATTR}="${NODE_STOP}"]`);
		if (!(node instanceof SVGElement || node instanceof HTMLElement)) return;
		if (!node.closest(`[${SURFACE_ATTR}="${GRAPH_SURFACE}"]`)) return;
		if (engine.cursor()?.el === node) return activate(engine);
		clicking = true;
		engine.setCursor(node, { scroll: false });
		clicking = false;
	};
	engine.root.addEventListener("click", onClick);
	undo.push(() => engine.root.removeEventListener("click", onClick));

	return () => {
		for (const fn of undo) fn();
		marked?.removeAttribute(CURSOR_ATTR);
	};
}

function activate(engine: Engine) {
	const stop = engine.cursor();
	const id = stop?.el.getAttribute(NODE_ATTR);
	const graph = graphOf(stop);
	if (id && graph) controllers.get(graph)?.activate(id);
}
