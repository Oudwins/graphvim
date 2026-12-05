import { expect, it } from "vitest";
import { imageMarkdown } from "./markdown.ts";

it("escapes brackets in the alt text", () => {
	expect(imageMarkdown("a [b].png", "https://x/y.png")).toBe(
		"![a \\[b\\].png](https://x/y.png)",
	);
});
