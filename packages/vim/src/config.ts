import { normaliseModes } from "./engine.ts";
import { isPrintableDigit, parseSequence } from "./keys.ts";
import type { Binding } from "./types.ts";

// The keys longer than one character a binding can name, as keyFromEvent
// writes them (a space is Space).
const NAMED = [
	"Enter",
	"Escape",
	"Space",
	"Tab",
	"Backspace",
	"Delete",
	"Insert",
	"Home",
	"End",
	"PageUp",
	"PageDown",
	"ArrowUp",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
];
const MODS = ["Ctrl", "Alt", "Shift", "Meta"];

const quote = JSON.stringify;


// Why one key of a sequence can never come from a key press, or undefined
// when it can: keyFromEvent's form, modifiers once each in its order, then
// one character or a named key.
function badKey(token: string) {
	const mods: string[] = [];
	let key = token;
	for (;;) {
		const mod = MODS.find(
			(m) => key.startsWith(`${m}-`) && key.length > m.length + 1,
		);
		if (!mod) break;
		mods.push(mod);
		key = key.slice(mod.length + 1);
	}
	if (mods.join("-") !== MODS.filter((m) => mods.includes(m)).join("-"))
		return `modifiers go once each, in the order ${MODS.join(", ")}`;
	if (key === " ") return "a space is written Space";
	if (key.length === 1)
		return mods.includes("Shift")
			? "Shift goes only with a named key; write the character it types instead"
			: undefined;
	if (NAMED.includes(key)) return undefined;
	return `${quote(key)} is not a key (one character, or ${NAMED.join(", ")}, after any of ${MODS.map((m) => `${m}-`).join(" ")})`;
}

// Why a binding's sequence can never be typed, or undefined when it can.
export function badSequence(sequence: string) {
	const tokens = parseSequence(sequence);
	const first = tokens[0];
	if (first === undefined) return "empty";
	if (isPrintableDigit(first) && first !== "0")
		return "starts with a digit from 1 to 9, which the page reads as a count";
	for (const token of tokens) {
		const why = badKey(token);
		if (why) return tokens.length > 1 ? `${quote(token)}: ${why}` : why;
	}
	return undefined;
}

// The config file as GET /api/config answers it: where it is, and its
// content parsed (absent when there is no file) or why it could not be read.
export type ConfigAnswer = {
	readonly path: string;
	readonly config?: unknown;
	readonly error?: string;
};

// The bindings every group runs, and why the config file's keys were not
// used ("" when they were, or there is no file).
export type Keymap = {
	readonly groups: Readonly<Record<string, readonly Binding[]>>;
	readonly error: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

// A group's bindings with each chosen command's sequences in place of its
// defaults, where its first default was, each a copy of that binding (its
// mode, condition, group and description).
const rebind = (
	list: readonly Binding[],
	picks: ReadonlyMap<string, readonly string[]> | undefined,
) =>
	list.flatMap((binding) => {
		const sequences = picks?.get(binding.command);
		if (!sequences) return [binding];
		if (list.find((b) => b.command === binding.command) !== binding) return [];
		return sequences.map((sequence) => ({ ...binding, sequence }));
	});

const overlap = (a: Binding, b: Binding) => {
	const ma = normaliseModes(a.mode);
	const mb = normaliseModes(b.mode);
	return (
		ma.includes("any") || mb.includes("any") || ma.some((m) => mb.includes(m))
	);
};

// Whether `short` is the start of the longer `long`, key by key.
const begins = (long: readonly string[], short: readonly string[]) =>
	short.length < long.length && short.every((token, i) => long[i] === token);

// The keys a config file's "keys" setting gives each group, or every
// default with the reason when any entry is wrong. `defaults` is each
// group's bindings in the code; `pages` lists the groups that run together
// on one page, among which a key may not be taken twice. A config's group
// maps command ids (those of the group's defaults) to the key sequences
// that replace their defaults; [] unbinds one, and a command left out keeps
// its defaults. Wrong: an unknown setting, group or command, a sequence no
// key press can make, a new sequence another command on the page has (but
// for one that applies only under a condition, like a graph node's), or one
// that is the start of another's or begins with another's: the engine runs
// the shorter at once, so the longer could never be typed.
export function configureKeys(
	defaults: Readonly<Record<string, readonly Binding[]>>,
	pages: readonly (readonly string[])[],
	answer: ConfigAnswer,
	// The settings the file may have, "keys" among them; the others are
	// read elsewhere.
	settings: readonly string[] = ["keys"],
): Keymap {
	const fallback = (why: string) => ({
		groups: defaults,
		error: `${answer.path}: ${why}. Every key is the default.`,
	});
	if (answer.error) return fallback(answer.error);
	const config = answer.config;
	if (config === undefined) return { groups: defaults, error: "" };
	if (!isRecord(config)) return fallback("not a JSON object");

	const errors: string[] = [];
	for (const name of Object.keys(config))
		if (!settings.includes(name))
			errors.push(
				`${quote(name)}: not a setting (${settings.map((s) => quote(s)).join(", ")} are)`,
			);
	const keys = config.keys ?? {};
	if (!isRecord(keys)) return fallback("keys: not an object of groups");

	// Group → command → the sequences the file gives it.
	const chosen = new Map<string, Map<string, readonly string[]>>();
	for (const [group, commands] of Object.entries(keys)) {
		const own = defaults[group];
		const at = `keys.${group}`;
		if (!own) {
			errors.push(
				`${at}: not a group (${Object.keys(defaults).join(", ")} are)`,
			);
			continue;
		}
		if (!isRecord(commands)) {
			errors.push(`${at}: not an object of command ids`);
			continue;
		}
		const picks = new Map<string, readonly string[]>();
		for (const [command, sequences] of Object.entries(commands)) {
			const entry = `${at}[${quote(command)}]`;
			if (!own.some((b) => b.command === command)) {
				errors.push(`${entry}: not a command of ${group}`);
				continue;
			}
			if (
				!Array.isArray(sequences) ||
				!sequences.every((s): s is string => typeof s === "string")
			) {
				errors.push(`${entry}: not a list of key sequences`);
				continue;
			}
			sequences.forEach((sequence, i) => {
				const why =
					badSequence(sequence) ??
					(sequences.indexOf(sequence) < i ? "listed twice" : undefined);
				if (why) errors.push(`${entry}[${i}] ${quote(sequence)}: ${why}`);
			});
			picks.set(command, sequences);
		}
		chosen.set(group, picks);
	}
	if (errors.length) return fallback(errors.join("; "));

	const groups = Object.fromEntries(
		Object.entries(defaults).map(([group, list]) => [
			group,
			rebind(list, chosen.get(group)),
		]),
	);

	// Only a sequence the file adds can clash: the defaults' own overlaps
	// (Escape for the PR page's cancel and the review's) are the code's.
	for (const page of pages) {
		const all = page.flatMap((group) =>
			(groups[group] ?? []).map((binding) => ({
				group,
				binding,
				tokens: parseSequence(binding.sequence),
				added:
					chosen.get(group)?.has(binding.command) === true &&
					!defaults[group]?.some(
						(d) =>
							d.command === binding.command && d.sequence === binding.sequence,
					),
			})),
		);
		all.forEach((mine, i) => {
			if (!mine.added) return;
			const entry = `keys.${mine.group}[${quote(mine.binding.command)}] ${quote(mine.binding.sequence)}`;
			all.forEach((other, j) => {
				// A clash of two added sequences is told once.
				if (i === j || (j < i && other.added)) return;
				if (!overlap(mine.binding, other.binding)) return;
				const theirs = `${quote(other.binding.sequence)} (${other.group} ${other.binding.command})`;
				if (mine.binding.sequence === other.binding.sequence) {
					if (
						other.binding.command !== mine.binding.command &&
						other.binding.when === mine.binding.when
					)
						errors.push(
							`${entry}: also the key of ${other.group} ${other.binding.command}`,
						);
				} else if (begins(other.tokens, mine.tokens))
					errors.push(
						`${entry}: runs at once, so ${theirs} could never be typed`,
					);
				else if (begins(mine.tokens, other.tokens))
					errors.push(
						`${entry}: could never be typed, as ${theirs} runs at once`,
					);
			});
		});
	}
	return errors.length ? fallback(errors.join("; ")) : { groups, error: "" };
}
