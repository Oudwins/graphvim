import { globSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BLOCK_TYPES } from "../packages/protocol/src/index.ts";

const root = join(import.meta.dirname, "..");

describe("block types", () => {
	// A capital first letter marks a block view in review/src/blocks; helpers
	// there are lowercase. The Go test internal/arch checks the catalog side.
	const titled = BLOCK_TYPES.map((t) => t[0].toUpperCase() + t.slice(1));

	it("have one view each in packages/review/src/blocks", () => {
		const views = readdirSync(join(root, "packages/review/src/blocks"))
			.filter((f) => /^[A-Z].*\.tsx$/.test(f) && !f.includes(".test."))
			.sort();
		expect(views).toEqual(titled.map((t) => `${t}.tsx`).sort());
	});

	it("have one story each in apps/storybook/src/blocks", () => {
		const stories = readdirSync(join(root, "apps/storybook/src/blocks")).sort();
		expect(stories).toEqual(titled.map((t) => `${t}.stories.tsx`).sort());
	});
});

describe("dependencies", () => {
	it("have one version range across the workspace", () => {
		const workspace = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
		const globs = [
			...workspace.matchAll(/^packages:\n((?:\s+- .+\n)+)/gm),
		].flatMap((m) => [...m[1].matchAll(/- (.+)/g)].map((g) => g[1].trim()));
		const manifests = [
			"package.json",
			...globSync(
				globs.map((g) => `${g}/package.json`),
				{ cwd: root },
			),
		];
		const ranges = new Map<string, Set<string>>();
		for (const file of manifests) {
			const pkg = JSON.parse(readFileSync(join(root, file), "utf8"));
			for (const deps of [
				pkg.dependencies,
				pkg.devDependencies,
				pkg.peerDependencies,
				pkg.optionalDependencies,
			]) {
				for (const [name, range] of Object.entries(deps ?? {})) {
					ranges.set(name, (ranges.get(name) ?? new Set()).add(`${range}`));
				}
			}
		}
		const split = [...ranges]
			.filter(([, r]) => r.size > 1)
			.map(([name, r]) => `${name}: ${[...r].join(", ")}`);
		expect(split).toEqual([]);
	});
});
