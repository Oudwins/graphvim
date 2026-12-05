import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

const BAD = ["shiki", "elkjs", "marked"];

function importsOf(file: string) {
	const src = readFileSync(file, "utf8");
	const out: string[] = [];
	const re = /\b(?:import|export)\b[^"']*?\bfrom\s+["']([^"']+)["']/g;
	for (const m of src.matchAll(re)) out.push(m[1]);
	const sideEffect = /\bimport\s+["']([^"']+)["']/g;
	for (const m of src.matchAll(sideEffect)) out.push(m[1]);
	return out;
}

function resolveRelative(entry: string, spec: string) {
	const dir = dirname(entry);
	const direct = resolve(dir, spec);
	const candidates = [
		direct,
		`${direct}.ts`,
		`${direct}.tsx`,
		resolve(direct, "index.ts"),
	];
	return candidates.find((c) => existsSync(c) && statSync(c).isFile());
}

function walk(entry: string, seen = new Set<string>()): string[] {
	if (seen.has(entry)) return [];
	seen.add(entry);
	const external: string[] = [];
	for (const spec of importsOf(entry)) {
		if (spec.startsWith(".")) {
			const resolved = resolveRelative(entry, spec);
			if (resolved) external.push(...walk(resolved, seen));
		} else {
			external.push(spec);
		}
	}
	return external;
}

describe("static entry point isolation", () => {
	it("does not transitively import shiki, elkjs, or marked", () => {
		const entry = resolve(here, "..", "static.ts");
		const externals = walk(entry);
		const bad = externals.filter((d) =>
			BAD.some((name) => d === name || d.startsWith(`${name}/`)),
		);
		expect(bad).toEqual([]);
	});
});
