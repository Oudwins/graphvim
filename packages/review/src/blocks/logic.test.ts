import type { FindingsItem, HighlightsItem } from "@graphvim/protocol";
import { describe, expect, it } from "vitest";
import {
	byConcern,
	byPath,
	cardLines,
	findingGroups,
	inlineValue,
	relevant,
	type TypeDefinition,
	typeFields,
	withAliasValues,
} from "./logic.ts";

const item = (
	concern: HighlightsItem["concern"],
	title: string,
): HighlightsItem => ({ concern, title, note: "", code: [] });

const finding = (
	title: string,
	severity: FindingsItem["severity"],
	kind?: string,
): FindingsItem => ({ title, severity, kind, note: "", refs: [] });

const definition = (
	over: Partial<TypeDefinition> & { id: string; name: string },
): TypeDefinition => ({
	source: { path: "a.ts", line: 1, side: "head" },
	inline: true,
	fields: [],
	...over,
});

describe("byConcern", () => {
	it("lists every concern in the page's order, items keyed by their index", () => {
		const groups = byConcern([
			item("performance", "p"),
			item("outside", "o"),
			item("endpoints", "e1"),
			item("endpoints", "e2"),
		]);
		expect(groups.map((g) => g.concern)).toEqual([
			"outside",
			"endpoints",
			"data",
			"security",
			"performance",
		]);
		expect(groups[1]?.items.map((i) => [i.item.title, i.index])).toEqual([
			["e1", 2],
			["e2", 3],
		]);
		expect(groups[2]?.items).toEqual([]);
	});
});

describe("findingGroups", () => {
	it("orders by severity, stable, and groups by kind most severe first", () => {
		const groups = findingGroups([
			finding("a", "low", "x"),
			finding("b", "medium", "y"),
			finding("c", "high", "x"),
			finding("d", "medium", "x"),
		]);
		expect(groups.map((g) => g.kind)).toEqual(["x", "y"]);
		expect(groups[0]?.items.map((i) => i.item.title)).toEqual(["c", "d", "a"]);
		expect(groups[0]?.items.map((i) => i.index)).toEqual([2, 3, 0]);
	});

	it("puts items without a kind in one unnamed group", () => {
		const groups = findingGroups([finding("a", "low"), finding("b", "high")]);
		expect(groups).toHaveLength(1);
		expect(groups[0]?.kind).toBe("");
		expect(groups[0]?.items.map((i) => i.item.title)).toEqual(["b", "a"]);
	});
});

describe("byPath", () => {
	it("groups ids by path in first-appearance order", () => {
		const paths: Record<string, string> = { h1: "a", h2: "b", h3: "a" };
		expect(byPath(["h1", "h2", "h3", "hx"], (id) => paths[id])).toEqual([
			{ path: "a", ids: ["h1", "h3"] },
			{ path: "b", ids: ["h2"] },
			{ path: "", ids: ["hx"] },
		]);
	});
});

describe("signature lines", () => {
	const mode = definition({
		id: "mode",
		name: "Mode",
		type: '"a" | "b"',
		previous: { type: '"a"', fields: [] },
	});
	const options = definition({
		id: "options",
		name: "Options",
		fields: [{ name: "mode", type: "Mode", ref: "mode" }],
	});

	it("inlines short aliases only", () => {
		expect(inlineValue(mode, false)).toBe('"a" | "b"');
		expect(inlineValue(mode, true)).toBe('"a"');
		expect(inlineValue({ ...mode, inline: false }, false)).toBeUndefined();
		expect(inlineValue(options, false)).toBeUndefined();
		expect(
			inlineValue(
				definition({ id: "l", name: "L", type: "x".repeat(73) }),
				false,
			),
		).toBeUndefined();
	});

	it("adds alias values beside references, not declarations", () => {
		expect(
			withAliasValues(
				"type Mode = M; f(m: Mode, o: Options)",
				[mode, options],
				false,
			),
		).toBe('type Mode = M; f(m: Mode = "a" | "b", o: Options)');
		expect(withAliasValues("f(m: Mode)", [mode], true)).toBe(
			'f(m: Mode = "a")',
		);
		expect(withAliasValues("f(m: Model)", [mode], false)).toBe("f(m: Model)");
	});

	it("cuts long signatures to the card with a line saying how many are left", () => {
		expect(cardLines([1, 2, 3], 3)).toEqual({ shown: [1, 2, 3], hidden: 0 });
		expect(cardLines([1, 2, 3, 4], 3)).toEqual({ shown: [1, 2], hidden: 2 });
	});
});

describe("type trees", () => {
	it("marks fields added, modified and removed since the previous shape", () => {
		const rows = typeFields(
			definition({
				id: "t",
				name: "T",
				fields: [
					{ name: "id", type: "string" },
					{ name: "size", type: "number" },
					{ name: "owner", type: "Owner" },
				],
				previous: {
					fields: [
						{ name: "id", type: "string" },
						{ name: "size", type: "number | null" },
						{ name: "plan", type: "string" },
					],
				},
			}),
		);
		expect(rows.map((r) => [r.field.name, r.change, r.previous?.type])).toEqual(
			[
				["id", "unchanged", undefined],
				["size", "modified", "number | null"],
				["owner", "added", undefined],
				["plan", "removed", undefined],
			],
		);
	});

	it("treats every field as unchanged without a previous shape", () => {
		const rows = typeFields(
			definition({ id: "t", name: "T", fields: [{ name: "a", type: "x" }] }),
		);
		expect(rows.map((r) => r.change)).toEqual(["unchanged"]);
	});

	it("opens a branch when it or something under it is expanded", () => {
		expect(relevant(["request.headers"], "request")).toBe(true);
		expect(relevant(["request.headers"], "request.headers")).toBe(true);
		expect(relevant(["request.headers"], "req")).toBe(false);
		expect(relevant(["requests"], "request")).toBe(false);
	});
});
