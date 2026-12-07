export type MarkdownInput = { text: string };
export type MarkdownOutput = string;

export type HighlightInput = { path: string; text: string };
export type HighlightOutput = string[];

export type LayoutNode = {
	id: string;
	label: string;
	kind?: string;
	tier?: string;
	group?: string;
	signature?: string;
	types?: { id: string }[];
};

type LayoutEdge = { from: string; to: string; label?: string };

export type LayoutInput = { nodes: LayoutNode[]; edges: LayoutEdge[] };

export type LayoutBox = { x: number; y: number; width: number; height: number };

export type LayoutResult = {
	width: number;
	height: number;
	nodes: Record<string, LayoutBox & { lines: number }>;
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

export type SignatureInput = {
	signature: string;
	previous?: string;
	path: string;
};

export type SignatureLine =
	| { text: string; html: string }
	| { t: " " | "+" | "-"; text: string; html: string };

export type SignatureOutput = SignatureLine[];

export type EngineMethod = "markdown" | "highlight" | "layout" | "signature";

export type EngineInputs = {
	markdown: MarkdownInput;
	highlight: HighlightInput;
	layout: LayoutInput;
	signature: SignatureInput;
};

export type EngineOutputs = {
	markdown: MarkdownOutput;
	highlight: HighlightOutput;
	layout: LayoutResult;
	signature: SignatureOutput;
};

export type EngineTable = {
	markdown: Record<string, MarkdownOutput>;
	highlight: Record<string, HighlightOutput>;
	layout: Record<string, LayoutResult>;
	signature: Record<string, SignatureOutput>;
};

export type Engines = {
	markdown(input: MarkdownInput): Promise<MarkdownOutput>;
	highlight(input: HighlightInput): Promise<HighlightOutput>;
	layout(input: LayoutInput): Promise<LayoutResult>;
	signature(input: SignatureInput): Promise<SignatureOutput>;
};

export type WorkerRequest = {
	id: number;
	method: EngineMethod;
	args: EngineInputs[EngineMethod];
};

export type WorkerResponse =
	| { id: number; result: unknown }
	| { id: number; error: string };
