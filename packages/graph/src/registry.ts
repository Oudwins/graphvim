import type { Size } from "./geometry.ts";

// What the vim commands need from a mounted canvas, found from its wrapper.
type GraphController = {
	size(): Size | undefined;
	zoom(): number;
	setZoom(scale: number): void;
	activate(nodeId: string): void;
};

export const controllers = new WeakMap<Element, GraphController>();

export const NODE_ATTR = "data-node-id";
export const CURSOR_ATTR = "data-cursor";
export const GRAPH_SURFACE = "graph";
export const NODE_STOP = "node";
