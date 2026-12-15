import type { Stop } from "./types.ts";

export const STOP_ATTR = "data-vim-stop";
const KIND_ATTR = "data-vim-kind";
const GROUP_ATTR = "data-vim-group";
const KEY_ATTR = "data-vim-key";
const X_ATTR = "data-vim-x";
const Y_ATTR = "data-vim-y";
export const SURFACE_ATTR = "data-vim-surface";
const IGNORE_ATTR = "data-vim-ignore";

const EMPTY_GROUPS: ReadonlySet<string> = new Set();

// checkVisibility reads styles only; offsetParent and getClientRects lay
// the page out, which a scan of thousands of stops after a change pays for.
const defaultVisible = (el: HTMLElement | SVGElement): boolean =>
	el.checkVisibility();

function readGroups(el: Element): ReadonlySet<string> {
	const raw = el.getAttribute(GROUP_ATTR);
	if (!raw) return EMPTY_GROUPS;
	const parts = raw.split(/\s+/).filter(Boolean);
	return parts.length ? new Set(parts) : EMPTY_GROUPS;
}

function readPos(el: Element): { x: number; y: number } | null {
	const x = el.getAttribute(X_ATTR);
	const y = el.getAttribute(Y_ATTR);
	if (x === null || y === null) return null;
	const nx = Number(x);
	const ny = Number(y);
	if (Number.isNaN(nx) || Number.isNaN(ny)) return null;
	return { x: nx, y: ny };
}

function readKind(el: Element): string {
	const attr = el.getAttribute(STOP_ATTR);
	if (attr?.length) return attr;
	return el.getAttribute(KIND_ATTR) ?? "";
}

export function scanStops(
	root: HTMLElement,
	isVisible: (el: HTMLElement | SVGElement) => boolean = defaultVisible,
): Stop[] {
	const stops: Stop[] = [];
	const selector = `[${STOP_ATTR}]`;
	const nodes = root.querySelectorAll(selector);
	let index = 0;
	for (const node of nodes) {
		if (!(node instanceof HTMLElement) && !(node instanceof SVGElement))
			continue;
		if (node.closest(`[${IGNORE_ATTR}]`)) continue;
		if (!isVisible(node)) continue;
		stops.push({
			el: node,
			kind: readKind(node),
			groups: readGroups(node),
			key: node.getAttribute(KEY_ATTR),
			pos: readPos(node),
			index: index++,
		});
	}
	return stops;
}

export function matchTarget(stop: Stop, token: string): boolean {
	if (token === "stop" || token === "*") return true;
	if (token.startsWith("kind:")) return stop.kind === token.slice(5);
	if (token.startsWith("group:")) return stop.groups.has(token.slice(6));
	if (token.startsWith(".")) return stop.el.matches(token);
	return stop.el.matches(token);
}

export function surfaceOf(stop: Stop): Element | null {
	return stop.el.closest(`[${SURFACE_ATTR}]`);
}
