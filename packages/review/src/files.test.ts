import { describe, expect, it } from "vitest";
import { configureFiles, fileRules } from "./files.ts";

const path = "/home/rin/.config/graphvim/config.json";
const key = (owner: string, repo: string) => ({ owner, repo, number: 1 });
const forRepo = (config: unknown, owner = "oudwins", repo = "graphvim") =>
	configureFiles({ path, config }).forRepo(key(owner, repo));
const fold = { fold: true, reviewed: false };
const none = { fold: false, reviewed: false };

describe("the built-in rule", () => {
	it("folds test files and nothing else", () => {
		const rules = fileRules([]);
		for (const file of [
			"a.test.ts",
			"x/a_test.go",
			"test_a.py",
			"src/__tests__/a.ts",
			"spec/a.rb",
		])
			expect(rules.resolve(file)).toEqual(fold);
		for (const file of ["src/a.ts", "src/latest.ts", "contest/a.ts"])
			expect(rules.resolve(file)).toEqual(none);
	});

	it("is all there is with no file, or one that cannot be read", () => {
		expect(configureFiles({ path }).forRepo(key("a", "b")).layers).toEqual([]);
		const unread = configureFiles({ path, error: "permission denied" }).forRepo(
			key("a", "b"),
		);
		// The read error is the keys' to report.
		expect(unread.error).toBe("");
		expect(unread.resolve("a.test.ts")).toEqual(fold);
	});
});

describe("the config file's rules", () => {
	const config = {
		files: [
			{ match: "(^|/)pnpm-lock\\.yaml$|\\.lock$", reviewed: true },
			{ match: "\\.gen\\.(ts|go)$" },
		],
		repos: {
			"oudwins/*": { files: [{ match: "(^|/)tests?/", fold: false }] },
			"Oudwins/GraphVim": {
				files: [
					{ match: "^apps/web/src/prototype/" },
					{ match: "\\.gen\\.ts$", reviewed: true },
				],
			},
		},
	};

	it("apply after the built-in one, then the owner's, then the repository's", () => {
		const rules = forRepo(config);
		expect(rules.error).toBe("");
		expect(rules.resolve("pnpm-lock.yaml")).toEqual({
			fold: true,
			reviewed: true,
		});
		// The global rule folds it, the repository's marks it reviewed.
		expect(rules.resolve("packages/protocol/src/api.gen.ts")).toEqual({
			fold: true,
			reviewed: true,
		});
		expect(rules.resolve("apps/server/api/config.gen.go")).toEqual(fold);
		expect(rules.resolve("packages/inbox/src/filter.test.ts")).toEqual(fold);
		// The built-in rule folds it; the owner's rule unfolds it.
		expect(rules.resolve("apps/server/test/fixtures.go")).toEqual(none);
		expect(rules.resolve("apps/web/src/prototype/kit.tsx")).toEqual(fold);
		expect(rules.resolve("packages/review/src/Diff.tsx")).toEqual(none);
	});

	it("give another repository only the global rules and its owner's", () => {
		const own = forRepo(config, "oudwins", "zog");
		expect(own.resolve("apps/web/src/prototype/kit.tsx")).toEqual(none);
		expect(own.resolve("test/a.go")).toEqual(none);
		const other = forRepo(config, "acme", "web");
		expect(other.resolve("test/a.go")).toEqual(fold);
		expect(other.resolve("yarn.lock")).toEqual({ fold: true, reviewed: true });
	});

	it("match repositories in any letter case, whatever order the keys are in", () => {
		const reversed = {
			...config,
			repos: Object.fromEntries(Object.entries(config.repos).reverse()),
		};
		for (const rules of [
			forRepo(config, "OUDWINS", "graphvim"),
			forRepo(reversed),
		]) {
			expect(rules.resolve("apps/server/test/fixtures.go")).toEqual(none);
			expect(rules.resolve("apps/web/src/prototype/kit.tsx")).toEqual(fold);
		}
	});

	it("set only the keys they have, and a rule matching everything resets", () => {
		const rules = forRepo({
			files: [
				{ match: "", fold: false },
				{ match: "\\.lock$", reviewed: true },
				{ match: "^vendor/", fold: false },
			],
		});
		expect(rules.resolve("a.test.ts")).toEqual(none);
		expect(rules.resolve("vendor/x.lock")).toEqual({
			fold: false,
			reviewed: true,
		});
	});

	it("are what an export rebuilds", () => {
		const rules = forRepo(config);
		const again = fileRules(JSON.parse(JSON.stringify(rules.layers)));
		for (const file of ["pnpm-lock.yaml", "apps/server/test/fixtures.go"])
			expect(again.resolve(file)).toEqual(rules.resolve(file));
	});
});

describe("a wrong file rule", () => {
	it("is named with every other, and leaves only the built-in rule", () => {
		const rules = configureFiles({
			path,
			config: {
				files: [
					{ match: "\\.lock$" },
					{ match: "(?<=a" },
					{ match: "x", bottom: true },
					"\\.snap$",
				],
				repos: {
					acme: { files: [] },
					"a/b*": {},
					"acme/web": { files: [{ match: "x", reviewed: "yes" }], keys: {} },
					"acme/api": [],
				},
			},
		}).forRepo(key("acme", "web"));
		expect(rules.error).toBe(
			`${path}: files[1].match "(?<=a": not a regular expression (Invalid regular expression: /(?<=a/: Unterminated group); ` +
				"files[2].bottom: not a setting of a rule (match, fold, reviewed are); " +
				"files[3]: not a rule (an object with match); " +
				'repos["acme"]: not owner/repo or owner/*; ' +
				'repos["a/b*"]: not owner/repo or owner/*; ' +
				'repos["acme/web"].keys: not a setting of a repository (files is); ' +
				'repos["acme/web"].files[0].reviewed: not true or false; ' +
				'repos["acme/api"]: not an object with files. ' +
				"Every file rule is the default.",
		);
		expect(rules.resolve("a.lock")).toEqual(none);
		expect(rules.resolve("a.test.ts")).toEqual(fold);
	});

	it("includes settings of the wrong type", () => {
		const error = (config: unknown) =>
			configureFiles({ path, config }).forRepo(key("a", "b")).error;
		expect(error({ files: {} })).toBe(
			`${path}: files: not a list of rules. Every file rule is the default.`,
		);
		expect(error({ files: null })).toBe(
			`${path}: files: not a list of rules. Every file rule is the default.`,
		);
		expect(error({ repos: [] })).toBe(
			`${path}: repos: not an object of owner/repo keys. Every file rule is the default.`,
		);
		expect(error({ repos: null })).toBe(
			`${path}: repos: not an object of owner/repo keys. Every file rule is the default.`,
		);
		expect(error({ repos: { "a/b": { files: null } } })).toBe(
			`${path}: repos["a/b"].files: not a list of rules. Every file rule is the default.`,
		);
	});
});
