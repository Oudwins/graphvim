import { describe, expect, it } from "vitest";
import {
	centreOffset,
	clampZoom,
	fitLabel,
	fitScale,
	nearestInDirection,
	readingOrder,
	stepZoom,
	visibleLines,
	wheelZoom,
} from "./geometry.ts";

const pts = {
	a: { x: 100, y: 0 },
	b: { x: 0, y: 100 },
	c: { x: 200, y: 100 },
	d: { x: 100, y: 200 },
	e: { x: 130, y: 90 },
};
type Id = keyof typeof pts;
const ids = Object.keys(pts) as Id[];
const near = (from: Id, dx: number, dy: number) =>
	nearestInDirection(
		pts[from],
		ids.filter((id) => id !== from),
		(id) => pts[id],
		dx,
		dy,
	);

describe("nearestInDirection", () => {
	it("prefers a node straight ahead over a closer one off to the side", () => {
		expect(near("a", 0, 1)).toBe("e");
		expect(near("b", 1, 0)).toBe("e");
		expect(near("e", 1, 0)).toBe("c");
		expect(near("b", 0, 1)).toBe("d");
	});

	it("returns undefined when nothing lies that way", () => {
		expect(near("a", 0, -1)).toBeUndefined();
		expect(near("d", 0, 1)).toBeUndefined();
		expect(near("b", -1, 0)).toBeUndefined();
	});

	it("ignores candidates under a pixel ahead and those without a position", () => {
		expect(
			nearestInDirection({ x: 0, y: 0 }, [{ x: 0.5, y: 0 }], (p) => p, 1, 0),
		).toBeUndefined();
		expect(nearestInDirection({ x: 0, y: 0 }, [1], () => null, 1, 0)).toBe(
			undefined,
		);
	});
});

describe("zoom", () => {
	it("clamps to 0.1..3", () => {
		expect(clampZoom(0.01)).toBe(0.1);
		expect(clampZoom(10)).toBe(3);
		expect(clampZoom(1.5)).toBe(1.5);
	});

	it("steps by 1.25 per count, at least once", () => {
		expect(stepZoom(1, 1, 0)).toBe(1.25);
		expect(stepZoom(1, 1, 2)).toBeCloseTo(1.5625);
		expect(stepZoom(1, -1, 1)).toBeCloseTo(0.8);
		expect(stepZoom(2.9, 1, 3)).toBe(3);
		expect(stepZoom(0.2, -1, 9)).toBe(0.1);
	});

	it("wheel zooms in on a negative delta", () => {
		expect(wheelZoom(1, -10)).toBeGreaterThan(1);
		expect(wheelZoom(1, 10)).toBeLessThan(1);
		expect(wheelZoom(1, 0)).toBe(1);
	});

	it("fits the tighter dimension and never goes above 1", () => {
		expect(
			fitScale({ width: 2000, height: 500 }, { width: 1000, height: 800 }),
		).toBe(0.5);
		expect(
			fitScale({ width: 400, height: 1600 }, { width: 1000, height: 800 }),
		).toBe(0.5);
		expect(
			fitScale({ width: 100, height: 100 }, { width: 1000, height: 800 }),
		).toBe(1);
		expect(
			fitScale({ width: 100000, height: 100 }, { width: 1000, height: 800 }),
		).toBe(0.1);
	});
});

describe("readingOrder", () => {
	it("sorts top-down, then left-right", () => {
		const boxes = [
			{ id: "d", x: 0, y: 200 },
			{ id: "c", x: 200, y: 100 },
			{ id: "b", x: 0, y: 100 },
			{ id: "a", x: 100, y: 0 },
		];
		expect(readingOrder(boxes, (b) => b).map((b) => b.id)).toEqual([
			"a",
			"b",
			"c",
			"d",
		]);
	});
});

describe("centreOffset", () => {
	it("is the distance from the view centre to the item centre", () => {
		expect(
			centreOffset({ left: 900, width: 100 }, { left: 0, width: 400 }),
		).toBe(750);
		expect(
			centreOffset({ left: 150, width: 100 }, { left: 0, width: 400 }),
		).toBe(0);
	});
});

describe("card text", () => {
	it("shortens group labels from the left", () => {
		expect(fitLabel("src/a.ts", 200)).toBe("src/a.ts");
		const long = "packages/something/deeply/nested/file.ts";
		const fitted = fitLabel(long, 100);
		expect(fitted.startsWith("…")).toBe(true);
		expect(fitted.length).toBe(Math.floor(100 / 7.3));
		expect(long.endsWith(fitted.slice(1))).toBe(true);
	});

	it("ends an overlong signature with a line saying what is left out", () => {
		expect(visibleLines(undefined, 0)).toEqual({ shown: [], hidden: 0 });
		expect(visibleLines("a\nb", 2)).toEqual({ shown: ["a", "b"], hidden: 0 });
		expect(visibleLines("a\nb\nc\nd", 3)).toEqual({
			shown: ["a", "b"],
			hidden: 2,
		});
	});
});
