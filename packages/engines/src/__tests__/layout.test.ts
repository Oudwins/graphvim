import { describe, expect, it } from "vitest";
import { layout } from "../core/layout";

describe("layout", () => {
	it("returns a position for every node and a route for every edge", async () => {
		const result = await layout({
			nodes: [
				{ id: "a", label: "A", signature: "a()" },
				{ id: "b", label: "Bee", signature: "b()" },
				{ id: "c", label: "See", signature: "c()" },
			],
			edges: [
				{ from: "a", to: "b" },
				{ from: "b", to: "c", label: "calls" },
			],
		});
		expect(Object.keys(result.nodes).sort()).toEqual(["a", "b", "c"]);
		for (const id of ["a", "b", "c"]) {
			const box = result.nodes[id];
			expect(box.width).toBeGreaterThan(0);
			expect(box.height).toBeGreaterThan(0);
		}
		expect(result.edges).toHaveLength(2);
		for (const edge of result.edges) {
			expect(edge.points.length).toBeGreaterThanOrEqual(2);
		}
		expect(result.width).toBeGreaterThan(0);
		expect(result.height).toBeGreaterThan(0);
	});

	it("groups nodes under a shared group", async () => {
		const result = await layout({
			nodes: [
				{ id: "a", label: "A", group: "G" },
				{ id: "b", label: "B", group: "G" },
			],
			edges: [],
		});
		expect(result.groups).toHaveLength(1);
		expect(result.groups[0].label).toBe("G");
		expect(result.groups[0].width).toBeGreaterThan(0);
	});

	it("lays out nodes whose ids look like the layout's own", async () => {
		const nodes = [
			{ id: "root", label: "R" },
			{ id: "group:0", label: "In the group", group: "G" },
			{ id: "edge:0", label: "An edge's name" },
		];
		const result = await layout({
			nodes,
			edges: [
				{ from: "root", to: "edge:0" },
				{ from: "edge:0", to: "group:0" },
			],
		});
		// Each node gets its own box, sized by its own label, inside the
		// drawing; the group's box holds its node.
		const widths = nodes.map((node) => result.nodes[node.id].width);
		expect(new Set(widths).size).toBe(3);
		for (const node of nodes) {
			const box = result.nodes[node.id];
			expect(box.height).toBeGreaterThan(0);
			expect(box.y + box.height).toBeLessThanOrEqual(result.height);
		}
		const [group] = result.groups;
		const inGroup = result.nodes["group:0"];
		expect(inGroup.x).toBeGreaterThan(group.x);
		expect(inGroup.y).toBeGreaterThan(group.y);
		expect(inGroup.x + inGroup.width).toBeLessThan(group.x + group.width);
		expect(result.edges).toHaveLength(2);
		for (const edge of result.edges)
			expect(edge.points.length).toBeGreaterThanOrEqual(2);
	});
});
