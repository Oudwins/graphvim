import { describe, expect, it } from "vitest";
import { highlight } from "../core/highlight";

describe("highlight", () => {
	it("returns one entry per input line for a known language", async () => {
		const lines = await highlight({
			path: "sample.ts",
			text: "const a = 1;\nconst b = 2;\nconst c = 3;",
		});
		expect(lines).toHaveLength(3);
		for (const line of lines) expect(typeof line).toBe("string");
	});

	it("falls back to escaped text for an unknown language", async () => {
		const lines = await highlight({
			path: "sample.xyzlang",
			text: "a<b\nc&d",
		});
		expect(lines).toEqual(["a&lt;b", "c&amp;d"]);
	});

	it("keeps empty trailing lines", async () => {
		const lines = await highlight({
			path: "sample.xyzlang",
			text: "x\n",
		});
		expect(lines).toHaveLength(2);
		expect(lines[1]).toBe("");
	});
});
