type Point = { x: number; y: number };

export type Size = { width: number; height: number };

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;
const ZOOM_STEP = 1.25;

export const clampZoom = (scale: number) =>
	Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));

// One `+` or `-` press, repeated `count` times.
export const stepZoom = (scale: number, direction: 1 | -1, count: number) =>
	clampZoom(scale * ZOOM_STEP ** (direction * Math.max(1, count)));

// Pinch and Ctrl-scroll: a smooth factor from the wheel delta.
export const wheelZoom = (scale: number, deltaY: number) =>
	clampZoom(scale * Math.exp(-deltaY / 100));

// The scale that shows the whole graph in `room`, never above actual size.
export const fitScale = (graph: Size, room: Size) =>
	clampZoom(Math.min(1, room.width / graph.width, room.height / graph.height));

// Top-down, then left-right, so linear movement walks the graph like text.
export function readingOrder<T>(items: readonly T[], box: (item: T) => Point) {
	return [...items].sort((a, b) => box(a).y - box(b).y || box(a).x - box(b).x);
}

// The closest candidate in a direction: distance along it, plus twice the
// distance across it, so a node straight ahead beats a nearer one off to the
// side. Candidates less than a pixel ahead do not count.
export function nearestInDirection<T>(
	from: Point,
	candidates: readonly T[],
	pos: (item: T) => Point | null,
	dx: number,
	dy: number,
) {
	let best: T | undefined;
	let bestScore = Infinity;
	for (const candidate of candidates) {
		const p = pos(candidate);
		if (!p) continue;
		const [ox, oy] = [p.x - from.x, p.y - from.y];
		const along = ox * dx + oy * dy;
		if (along <= 1) continue;
		const score = along + 2 * Math.abs(dx ? oy : ox);
		if (score < bestScore) [best, bestScore] = [candidate, score];
	}
	return best;
}

// How far to scroll a container sideways to centre a span inside it.
export const centreOffset = (
	item: { left: number; width: number },
	view: { left: number; width: number },
) => item.left + item.width / 2 - (view.left + view.width / 2);

// Shortens a group label (often a file path) from the left to fit its box.
export function fitLabel(label: string, width: number) {
	const max = Math.floor(width / 7.3);
	return label.length <= max
		? label
		: `…${label.slice(label.length - max + 1)}`;
}

// The signature lines a card shows. One longer than the card ends with a
// line saying how many are left out.
export function visibleLines(signature: string | undefined, lines: number) {
	const all = signature ? signature.split("\n") : [];
	const shown = all.length > lines ? all.slice(0, Math.max(0, lines - 1)) : all;
	return { shown, hidden: all.length - shown.length };
}
