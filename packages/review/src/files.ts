import type { PrKey } from "@graphvim/protocol";
import type { ConfigAnswer } from "@graphvim/vim";

// A rule of the config file's "files" setting: files whose path (from the
// repository's root) `match` finds start folded, unless `fold` is false,
// and with `reviewed` their hunks count as reviewed until the user marks
// them otherwise.
export type FileRule = {
	readonly match: string;
	readonly fold?: boolean;
	readonly reviewed?: boolean;
};

// The one rule there is with no config file: test files by common
// conventions (foo.test.ts, foo_test.go, test_foo.py, anything under
// __tests__/, test/, tests/ or spec/) start folded.
const BUILTIN: readonly FileRule[] = [
	{
		match:
			"(^|/)(__tests__|tests?|spec)/|[._-](test|spec)s?\\.[^/]+$|(^|/)test_[^/]+$",
	},
];

// The rules for one PR, in the order they apply after the built-in one: the
// file's "files", then its section for the PR's owner ("owner/*"), then
// the one for its repository ("owner/repo"). `resolve` tells what they make
// of a path: every rule that matches it sets the keys it has, so the last
// to set a key wins. `error` is why the file's rules were not used.
export type FileRules = {
	readonly layers: readonly (readonly FileRule[])[];
	resolve(path: string): { fold: boolean; reviewed: boolean };
	readonly error: string;
};

export function fileRules(
	layers: readonly (readonly FileRule[])[],
	error = "",
): FileRules {
	const rules = [BUILTIN, ...layers]
		.flat()
		.map((rule) => ({ ...rule, re: new RegExp(rule.match) }));
	const known = new Map<string, { fold: boolean; reviewed: boolean }>();
	return {
		layers,
		error,
		resolve(path) {
			const seen = known.get(path);
			if (seen) return seen;
			let out = { fold: false, reviewed: false };
			for (const rule of rules)
				if (rule.re.test(path))
					out = {
						fold: rule.fold ?? true,
						reviewed: rule.reviewed ?? out.reviewed,
					};
			known.set(path, out);
			return out;
		},
	};
}

const RULE_KEYS = ["match", "fold", "reviewed"];
const quote = JSON.stringify;
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

// The rules a list from the config file gives, each wrong one told in
// `errors` under `at`, its place in the file.
function checkRules(list: unknown, at: string, errors: string[]) {
	if (!Array.isArray(list)) {
		errors.push(`${at}: not a list of rules`);
		return [];
	}
	return list.flatMap((rule: unknown, i): FileRule[] => {
		const entry = `${at}[${i}]`;
		if (!isRecord(rule)) {
			errors.push(`${entry}: not a rule (an object with match)`);
			return [];
		}
		for (const key of Object.keys(rule))
			if (!RULE_KEYS.includes(key))
				errors.push(
					`${entry}.${key}: not a setting of a rule (${RULE_KEYS.join(", ")} are)`,
				);
		const { match, fold, reviewed } = rule;
		if (fold !== undefined && typeof fold !== "boolean")
			errors.push(`${entry}.fold: not true or false`);
		if (reviewed !== undefined && typeof reviewed !== "boolean")
			errors.push(`${entry}.reviewed: not true or false`);
		if (typeof match !== "string") {
			errors.push(`${entry}.match: not a regular expression string`);
			return [];
		}
		try {
			new RegExp(match);
		} catch (err) {
			errors.push(
				`${entry}.match ${quote(match)}: not a regular expression (${err instanceof Error ? err.message : String(err)})`,
			);
			return [];
		}
		return [
			{
				match,
				fold: typeof fold === "boolean" ? fold : undefined,
				reviewed: typeof reviewed === "boolean" ? reviewed : undefined,
			},
		];
	});
}

// The config file's "files" and "repos" settings: `forRepo` gives a PR's
// rules, with why the file's were not used. With any entry wrong every PR
// gets only the built-in rule. A file that cannot be read or is not an
// object is the keys' to report.
export function configureFiles(answer: ConfigAnswer) {
	const none = (error: string) => ({
		forRepo: (_: PrKey) => fileRules([], error),
	});
	const config = answer.config;
	if (answer.error || !isRecord(config)) return none("");

	const errors: string[] = [];
	const global =
		"files" in config ? checkRules(config.files, "files", errors) : [];
	// A setting left out is empty; one set to null is wrong.
	const repos = "repos" in config ? config.repos : {};
	// Owner → its "owner/*" rules, and "owner/repo" → that repository's.
	const owners = new Map<string, readonly FileRule[]>();
	const ones = new Map<string, readonly FileRule[]>();
	if (!isRecord(repos)) errors.push("repos: not an object of owner/repo keys");
	else
		for (const [name, section] of Object.entries(repos)) {
			const at = `repos[${quote(name)}]`;
			const [owner, repo, ...rest] = name.toLowerCase().split("/");
			if (
				!owner ||
				!repo ||
				rest.length ||
				owner.includes("*") ||
				(repo.includes("*") && repo !== "*")
			) {
				errors.push(`${at}: not owner/repo or owner/*`);
				continue;
			}
			if (!isRecord(section)) {
				errors.push(`${at}: not an object with files`);
				continue;
			}
			for (const key of Object.keys(section))
				if (key !== "files")
					errors.push(`${at}.${key}: not a setting of a repository (files is)`);
			const rules = checkRules(
				"files" in section ? section.files : [],
				`${at}.files`,
				errors,
			);
			if (repo === "*") owners.set(owner, rules);
			else ones.set(`${owner}/${repo}`, rules);
		}
	if (errors.length)
		return none(
			`${answer.path}: ${errors.join("; ")}. Every file rule is the default.`,
		);
	return {
		forRepo: (key: PrKey) => {
			const owner = key.owner.toLowerCase();
			return fileRules([
				global,
				owners.get(owner) ?? [],
				ones.get(`${owner}/${key.repo.toLowerCase()}`) ?? [],
			]);
		},
	};
}
