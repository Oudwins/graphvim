import { describe, expect, it } from "vitest";
import { lineDiff, signature } from "../core/signature";

describe("lineDiff", () => {
	it("marks identical lines as context", () => {
		expect(lineDiff(["a", "b"], ["a", "b"])).toEqual([
			{ t: " ", o: 0, n: 0 },
			{ t: " ", o: 1, n: 1 },
		]);
	});

	it("marks additions and deletions", () => {
		expect(lineDiff(["a", "b"], ["a", "c"])).toEqual([
			{ t: " ", o: 0, n: 0 },
			{ t: "-", o: 1 },
			{ t: "+", n: 1 },
		]);
	});

	it("emits removals before additions", () => {
		const result = lineDiff(["a"], ["b"]);
		const minusIndex = result.findIndex((r) => r.t === "-");
		const plusIndex = result.findIndex((r) => r.t === "+");
		expect(minusIndex).toBeLessThan(plusIndex);
	});

	it("ignores trailing whitespace when matching", () => {
		expect(lineDiff(["a   "], ["a"])).toEqual([{ t: " ", o: 0, n: 0 }]);
	});

	it("handles insertion at the end", () => {
		expect(lineDiff(["a"], ["a", "b"])).toEqual([
			{ t: " ", o: 0, n: 0 },
			{ t: "+", n: 1 },
		]);
	});
});

describe("signature", () => {
	it("returns one entry per line with no previous", async () => {
		const lines = await signature({
			signature: "foo\nbar\nbaz",
			path: "x.unknownlang",
		});
		expect(lines).toHaveLength(3);
		expect(lines.map((l) => l.text)).toEqual(["foo", "bar", "baz"]);
	});

	it("produces a mixed diff when previous is given", async () => {
		const lines = await signature({
			signature: "a\nc",
			previous: "a\nb",
			path: "x.unknownlang",
		});
		const kinds = lines.map((l) => ("t" in l ? l.t : "?"));
		expect(kinds).toContain(" ");
		expect(kinds).toContain("+");
		expect(kinds).toContain("-");
	});
});
