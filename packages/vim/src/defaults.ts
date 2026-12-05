import { matchTarget, surfaceOf } from "./stops.ts";
import type { Binding, Command, Engine, Stop } from "./types.ts";

// Half-page movement counts in viewport-fractions of visible stops rather than
// scroll pixels, so headless tests get a deterministic answer.
const HALF_PAGE_STEPS = 10;

function kindedTarget(token: string) {
	return (stop: Stop) => matchTarget(stop, token);
}

export function builtinCommands(): Record<string, Command> {
	return {
		"move.next": ({ engine, count }) => {
			const next = engine.findStop(
				engine.cursor(),
				1,
				() => true,
				Math.max(1, count),
			);
			if (next) engine.setCursor(next);
		},
		"move.prev": ({ engine, count }) => {
			const prev = engine.findStop(
				engine.cursor(),
				-1,
				() => true,
				Math.max(1, count),
			);
			if (prev) engine.setCursor(prev);
		},
		"move.first": ({ engine }) => {
			const first = engine.stops()[0];
			if (first) engine.setCursor(first);
		},
		"move.last": ({ engine }) => {
			const stops = engine.stops();
			const last = stops[stops.length - 1];
			if (last) engine.setCursor(last);
		},
		"move.halfPageDown": ({ engine }) => {
			engine.execute("move.next", { count: HALF_PAGE_STEPS });
		},
		"move.halfPageUp": ({ engine }) => {
			engine.execute("move.prev", { count: HALF_PAGE_STEPS });
		},
		"move.center": ({ engine }) => {
			const stop = engine.cursor();
			stop?.el.scrollIntoView({ block: "center" });
		},
		"jump.nextMatching": ({ engine, count, args }) => {
			const token = args[0] ?? "stop";
			const n = Math.max(1, count);
			const match = engine.findStop(engine.cursor(), 1, kindedTarget(token), n);
			if (match) engine.setCursor(match);
			else engine.flash(`No next match: ${token}`);
		},
		"jump.prevMatching": ({ engine, count, args }) => {
			const token = args[0] ?? "stop";
			const n = Math.max(1, count);
			const match = engine.findStop(
				engine.cursor(),
				-1,
				kindedTarget(token),
				n,
			);
			if (match) engine.setCursor(match);
			else engine.flash(`No previous match: ${token}`);
		},
		"spatial.left": ({ engine, count }) => spatialMove(engine, -1, 0, count),
		"spatial.right": ({ engine, count }) => spatialMove(engine, 1, 0, count),
		"spatial.up": ({ engine, count }) => spatialMove(engine, 0, -1, count),
		"spatial.down": ({ engine, count }) => spatialMove(engine, 0, 1, count),
		"visual.toggle": ({ engine }) => engine.toggleVisual(),
		"visual.clear": ({ engine }) => engine.clearVisual(),
		"search.forward": ({ engine }) => engine.startSearch(1),
		"search.backward": ({ engine }) => engine.startSearch(-1),
		"search.next": ({ engine }) => {
			const s = engine.search();
			if (s) engine.repeatSearch(s.direction);
		},
		"search.prev": ({ engine }) => {
			const s = engine.search();
			if (s) engine.repeatSearch((s.direction * -1) as 1 | -1);
		},
		"jumplist.back": ({ engine }) => engine.jumpBack(),
		"ex.open": ({ engine, args }) => {
			const prefix = args[0] ?? "";
			engine.openPrompt(":", (value) => engine.runLine(value), prefix);
		},
		cancel: ({ engine }) => {
			if (engine.visualAnchor()) engine.clearVisual();
			engine.closePrompt();
		},
	};
}

function spatialMove(engine: Engine, dx: number, dy: number, count: number) {
	const cursor = engine.cursor();
	if (!cursor) return;
	const inSurface = surfaceOf(cursor);
	if (!inSurface) {
		// Outside a 2D surface h and l do nothing; j and k fall back to linear.
		if (dy > 0) engine.execute("move.next", { count });
		else if (dy < 0) engine.execute("move.prev", { count });
		return;
	}
	let stop = cursor;
	for (let i = 0; i < Math.max(1, count); i++) {
		const next = engine.nearestStop(stop, dx, dy);
		if (!next) {
			if (dy !== 0 && i === 0) {
				// Leaving the surface: fall through to linear motion.
				engine.execute(dy > 0 ? "move.next" : "move.prev", { count: 1 });
			}
			return;
		}
		stop = next;
		engine.setCursor(stop);
	}
}

export function defaultBindings(): Binding[] {
	return [
		{
			sequence: "j",
			command: "spatial.down",
			group: "Move",
			description: "Next stop; down in a surface",
		},
		{
			sequence: "k",
			command: "spatial.up",
			group: "Move",
			description: "Previous stop; up in a surface",
		},
		{
			sequence: "ArrowDown",
			command: "spatial.down",
			group: "Move",
			description: "Next stop",
		},
		{
			sequence: "ArrowUp",
			command: "spatial.up",
			group: "Move",
			description: "Previous stop",
		},
		{
			sequence: "h",
			command: "spatial.left",
			group: "Move",
			description: "Left in a surface",
		},
		{
			sequence: "l",
			command: "spatial.right",
			group: "Move",
			description: "Right in a surface",
		},
		{
			sequence: "gg",
			command: "move.first",
			group: "Move",
			description: "First stop",
		},
		{
			sequence: "G",
			command: "move.last",
			group: "Move",
			description: "Last stop",
		},
		{
			sequence: "Ctrl-d",
			command: "move.halfPageDown",
			group: "Move",
			description: "Half page down",
		},
		{
			sequence: "Ctrl-u",
			command: "move.halfPageUp",
			group: "Move",
			description: "Half page up",
		},
		{
			sequence: "zz",
			command: "move.center",
			group: "Move",
			description: "Centre the cursor",
		},
		{
			sequence: "V",
			command: "visual.toggle",
			group: "Select",
			description: "Toggle visual range",
		},
		{
			sequence: "/",
			command: "search.forward",
			group: "Search",
			description: "Search forward",
		},
		{
			sequence: "?",
			command: "search.backward",
			group: "Search",
			description: "Search backward",
		},
		{
			sequence: "n",
			command: "search.next",
			group: "Search",
			description: "Repeat search",
		},
		{
			sequence: "N",
			command: "search.prev",
			group: "Search",
			description: "Repeat search in reverse",
		},
		{
			sequence: "Ctrl-o",
			command: "jumplist.back",
			group: "Jump",
			description: "Jump back",
		},
		{
			sequence: ":",
			command: "ex.open",
			group: "Command",
			description: "Command line",
		},
		{
			sequence: "Escape",
			command: "cancel",
			mode: "any",
			group: "Other",
			description: "Cancel",
		},
		{
			sequence: "Ctrl-c",
			command: "cancel",
			mode: "any",
			group: "Other",
			description: "Cancel",
		},
	];
}
