import { describe, expect, it } from "vitest";
import { badSequence, configureKeys } from "./config.ts";
import { defaultBindings } from "./defaults.ts";
import type { Binding } from "./types.ts";

const onNode = () => true;
const page: Binding[] = [
	{ sequence: "x", command: "page.mark", description: "Mark ({n}{key})" },
	{ sequence: "gt", command: "page.next" },
	{ sequence: "Ctrl-n", command: "page.next" },
];
const graph: Binding[] = [
	{ sequence: "j", command: "graph.down", when: onNode },
	{ sequence: "+", command: "graph.zoomIn", when: onNode },
];
const defaults = { vim: defaultBindings(), page, graph };
const pages = [["vim", "page", "graph"]];
const path = "/home/rin/.config/graphvim/config.json";
const configure = (config: unknown) =>
	configureKeys(defaults, pages, { path, config });
const sequences = (bindings: readonly Binding[] | undefined, command: string) =>
	bindings?.filter((b) => b.command === command).map((b) => b.sequence);

describe("configureKeys", () => {
	it("keeps every default with no file", () => {
		const keys = configureKeys(defaults, pages, { path });
		expect(keys).toEqual({ groups: defaults, error: "" });
	});

	it("replaces a command's keys where its first default was", () => {
		const { groups, error } = configure({
			keys: { page: { "page.next": ["L", "Ctrl-l"] } },
		});
		expect(error).toBe("");
		expect(groups.page?.map((b) => [b.sequence, b.command])).toEqual([
			["x", "page.mark"],
			["L", "page.next"],
			["Ctrl-l", "page.next"],
		]);
	});

	it("copies the first default's mode, condition and description", () => {
		const { groups } = configure({
			keys: {
				vim: { cancel: ["q"] },
				graph: { "graph.down": ["J"] },
				page: { "page.mark": ["m"] },
			},
		});
		expect(groups.vim?.filter((b) => b.command === "cancel")).toEqual([
			{
				sequence: "q",
				command: "cancel",
				mode: "any",
				group: "Other",
				description: "Cancel",
			},
		]);
		expect(groups.graph?.[0]?.when).toBe(onNode);
		expect(groups.page?.[0]?.description).toBe("Mark ({n}{key})");
	});

	it("unbinds a command given []", () => {
		const { groups, error } = configure({
			keys: { vim: { "move.first": [] } },
		});
		expect(error).toBe("");
		expect(sequences(groups.vim, "move.first")).toEqual([]);
		expect(sequences(groups.vim, "move.last")).toEqual(["G"]);
	});

	it("frees a key another command can take in the same file", () => {
		const { error, groups } = configure({
			keys: { page: { "page.mark": [], "page.next": ["x"] } },
		});
		expect(error).toBe("");
		expect(sequences(groups.page, "page.next")).toEqual(["x"]);
	});

	it("takes a file that restates the defaults", () => {
		const { error } = configure({
			keys: {
				vim: { cancel: ["Escape", "Ctrl-c"] },
				page: { "page.mark": ["x"] },
			},
		});
		expect(error).toBe("");
	});

	const fails = (config: unknown, ...parts: string[]) => {
		const keys = configure(config);
		expect(keys.groups).toBe(defaults);
		expect(keys.error.startsWith(`${path}: `)).toBe(true);
		expect(keys.error.endsWith(". Every key is the default.")).toBe(true);
		for (const part of parts) expect(keys.error).toContain(part);
	};

	it("runs every default when the daemon could not read the file", () => {
		const keys = configureKeys(defaults, pages, {
			path,
			error: "invalid character '}' looking for beginning of value",
		});
		expect(keys).toEqual({
			groups: defaults,
			error: `${path}: invalid character '}' looking for beginning of value. Every key is the default.`,
		});
	});

	it("refuses an unknown group, setting or command, and keeps no part of the file", () => {
		fails(
			{ theme: "dark", keys: { inbox: {}, page: { "page.next": ["L"] } } },
			'"theme": not a setting',
			"keys.inbox: not a group (vim, page, graph are)",
		);
		fails(
			{ keys: { page: { "page.nxt": ["L"], "page.next": ["L"] } } },
			'keys.page["page.nxt"]: not a command of page',
		);
		// A command of another group.
		fails({ keys: { vim: { "page.next": ["L"] } } }, "not a command of vim");
		fails([], "not a JSON object");
		fails({ keys: [] }, "keys: not an object of groups");
		fails({ keys: { page: ["x"] } }, "keys.page: not an object of command ids");
		fails(
			{ keys: { page: { "page.next": "L" } } },
			'keys.page["page.next"]: not a list of key sequences',
		);
		fails({ keys: { page: { "page.next": [1] } } }, "not a list");
	});

	it("refuses a sequence no key press can make", () => {
		const bad = (sequence: string, why: string) =>
			fails(
				{ keys: { page: { "page.next": ["L", sequence] } } },
				`keys.page["page.next"][1] ${JSON.stringify(sequence)}: ${why}`,
			);
		bad("", "empty");
		bad("2x", "starts with a digit from 1 to 9");
		bad("g g", `" ": a space is written Space`);
		bad(
			"Meta-Ctrl-k",
			"modifiers go once each, in the order Ctrl, Alt, Shift, Meta",
		);
		bad("Ctrl-Ctrl-k", "modifiers go once each");
		bad("Shift-a", "Shift goes only with a named key");
		bad("Ctrl-", '"Ctrl-" is not a key');
		bad("Esc", '"Esc" is not a key');
		bad("Ctrl", '"Ctrl" is not a key');
		bad("L", "listed twice");
	});

	it("takes every form keyFromEvent makes", () => {
		for (const sequence of [
			"0",
			"g0",
			"-",
			"Ctrl--",
			"Ctrl-D",
			"Ctrl-Shift-ArrowDown",
			"Alt-Meta-1",
			"Shift-Tab",
			"Space",
			"ga",
			"]]",
			"Meta-k",
		])
			expect(badSequence(sequence)).toBeUndefined();
	});

	it("refuses a key another command on the page has", () => {
		fails(
			{ keys: { page: { "page.next": ["G"] } } },
			'keys.page["page.next"] "G": also the key of vim move.last',
		);
		// Two added in one file: told once.
		const keys = configure({
			keys: { page: { "page.next": ["Q"], "page.mark": ["Q"] } },
		});
		expect(keys.error.match(/also the key/g)).toHaveLength(1);
		// Escape in every mode against a key in normal mode.
		fails(
			{ keys: { page: { "page.next": ["Escape"] } } },
			"also the key of vim cancel",
		);
	});

	it("lets a key that applies only on a graph node share another's", () => {
		const { error, groups } = configure({
			keys: { graph: { "graph.zoomIn": ["x"] } },
		});
		expect(error).toBe("");
		expect(sequences(groups.graph, "graph.zoomIn")).toEqual(["x"]);
		// Two under the same condition do clash.
		fails(
			{ keys: { graph: { "graph.zoomIn": ["j"] } } },
			"also the key of graph graph.down",
		);
	});

	it("refuses a sequence that starts another or starts with another", () => {
		// The engine runs an exact match at once: g alone would hide gg, gt.
		fails(
			{ keys: { page: { "page.mark": ["g"] } } },
			'keys.page["page.mark"] "g": runs at once, so "gg" (vim move.first) could never be typed',
		);
		fails(
			{ keys: { page: { "page.mark": ["zzz"] } } },
			'keys.page["page.mark"] "zzz": could never be typed, as "zz" (vim move.center) runs at once',
		);
		// Moving gg out of the way frees g.
		expect(
			configure({
				keys: {
					page: { "page.mark": ["g"], "page.next": ["L"] },
					vim: { "move.first": ["Home"] },
				},
			}).error,
		).toBe("");
	});

	it("checks clashes only among the groups of one page", () => {
		const keys = configureKeys(
			{ ...defaults, inbox: [{ sequence: "y", command: "inbox.yank" }] },
			[...pages, ["inbox"]],
			{ path, config: { keys: { inbox: { "inbox.yank": ["G"] } } } },
		);
		expect(keys.error).toBe("");
	});
});
