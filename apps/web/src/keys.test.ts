import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configureFiles } from "@graphvim/review";
import { describe as describeKey } from "@graphvim/ui";
import { configureKeys } from "@graphvim/vim";
import { describe, expect, it, vi } from "vitest";

vi.mock("./api/client.ts", () => ({
	config: async () => ({ path: "/home/rin/.config/graphvim/config.json" }),
}));
const { DEFAULT_KEYS, PAGES } = await import("./keys.ts");
const { config } = await import("./config.ts");

// Each group's commands in the order of their first binding, with all their
// default sequences.
const commands = () =>
	Object.entries(DEFAULT_KEYS).flatMap(([group, bindings]) =>
		[...new Set(bindings.map((b) => b.command))].map((command) => {
			const own = bindings.filter((b) => b.command === command);
			return {
				group,
				command,
				first: own[0],
				sequences: own.map((b) => b.sequence),
			};
		}),
	);

describe("the keys", () => {
	it("are the defaults with no config file", async () => {
		expect((await config).keys).toEqual({ groups: DEFAULT_KEYS, error: "" });
	});

	it("take a file that restates every default", () => {
		const config = {
			keys: Object.fromEntries(
				Object.keys(DEFAULT_KEYS).map((group) => [
					group,
					Object.fromEntries(
						commands()
							.filter((c) => c.group === group)
							.map((c) => [c.command, c.sequences]),
					),
				]),
			),
		};
		expect(
			configureKeys(DEFAULT_KEYS, PAGES, { path: "config.json", config }).error,
		).toBe("");
	});

	const readme = readFileSync(
		join(import.meta.dirname, "../../../README.md"),
		"utf8",
	);

	it("take the README's example", () => {
		const section = readme.slice(readme.indexOf("## Keys"));
		const example = section.slice(
			section.indexOf("```json") + 7,
			section.indexOf("```\n", section.indexOf("```json") + 7),
		);
		const keymap = configureKeys(DEFAULT_KEYS, PAGES, {
			path: "config.json",
			config: JSON.parse(example),
		});
		expect(keymap.error).toBe("");
		expect(keymap.groups).not.toEqual(DEFAULT_KEYS);
	});

	it("are listed in the README as they are in the code", () => {
		const lines = readme.split("\n");
		const head = lines.indexOf(
			"| Group | Command | What it does | Default keys |",
		);
		expect(head).toBeGreaterThan(-1);
		const rows = lines.slice(head + 2);
		const listed = rows.slice(
			0,
			rows.findIndex((line) => !line.startsWith("|")),
		);
		expect(listed).toEqual(
			commands().map(
				({ group, command, first, sequences }) =>
					`| \`${group}\` | \`${command}\` | ${first && describeKey(first).replaceAll("|", "\\|")} | ${sequences.map((s) => `\`${s}\``).join(" ")} |`,
			),
		);
	});
});

describe("the file rules", () => {
	it("are the built-in one with no config file", async () => {
		const { files } = await config;
		const rules = files.forRepo({ owner: "o", repo: "r", number: 1 });
		expect(rules.error).toBe("");
		expect(rules.layers).toEqual([]);
	});

	it("take the README's example, beside keys", () => {
		const readme = readFileSync(
			join(import.meta.dirname, "../../../README.md"),
			"utf8",
		);
		const section = readme.slice(readme.indexOf("## Folded files"));
		const start = section.indexOf("```json") + 7;
		const answer = {
			path: "config.json",
			config: JSON.parse(section.slice(start, section.indexOf("```\n", start))),
		};
		expect(
			configureFiles(answer).forRepo({ owner: "o", repo: "r", number: 1 })
				.error,
		).toBe("");
		expect(
			configureKeys(DEFAULT_KEYS, PAGES, answer, ["keys", "files", "repos"])
				.error,
		).toBe("");
	});
});
