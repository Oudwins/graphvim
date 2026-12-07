import { describe, expect, it } from "vitest";
import { keyFromEvent, parseSequence } from "./keys.ts";

describe("parseSequence", () => {
	it("splits a two-letter sequence into two tokens", () => {
		expect(parseSequence("gg")).toEqual(["g", "g"]);
		expect(parseSequence("zz")).toEqual(["z", "z"]);
		expect(parseSequence("]u")).toEqual(["]", "u"]);
	});
	it("treats modified keys as one token", () => {
		expect(parseSequence("Ctrl-o")).toEqual(["Ctrl-o"]);
		expect(parseSequence("Ctrl-d")).toEqual(["Ctrl-d"]);
		expect(parseSequence("Ctrl-ArrowDown")).toEqual(["Ctrl-ArrowDown"]);
	});
	it("splits a named key followed by a letter", () => {
		expect(parseSequence("Escape")).toEqual(["Escape"]);
		expect(parseSequence("ArrowDown")).toEqual(["ArrowDown"]);
	});
});

describe("keyFromEvent", () => {
	it("returns the single key", () => {
		expect(keyFromEvent(new KeyboardEvent("keydown", { key: "j" }))).toBe("j");
	});
	it("prefixes modifiers in a stable order", () => {
		expect(
			keyFromEvent(new KeyboardEvent("keydown", { key: "o", ctrlKey: true })),
		).toBe("Ctrl-o");
		expect(
			keyFromEvent(
				new KeyboardEvent("keydown", {
					key: "ArrowDown",
					ctrlKey: true,
					shiftKey: true,
				}),
			),
		).toBe("Ctrl-Shift-ArrowDown");
	});
	it("names Space", () => {
		expect(keyFromEvent(new KeyboardEvent("keydown", { key: " " }))).toBe(
			"Space",
		);
	});
});
