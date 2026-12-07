import { describe, expect, it } from "vitest";
import { key } from "../key";
import { createInlineEngines } from "../live";
import { createStaticEngines } from "../static";
import type { EngineTable } from "../types";

const empty = (): EngineTable => ({
	markdown: {},
	highlight: {},
	layout: {},
	signature: {},
});

describe("static engines", () => {
	it("answers from a table of live results", async () => {
		const live = createInlineEngines();
		const md = await live.markdown({ text: "**hi**" });
		const hl = await live.highlight({
			path: "x.ts",
			text: "const a = 1;",
		});
		const sg = await live.signature({
			signature: "foo\nbar",
			path: "x.unknownlang",
		});
		const table = empty();
		table.markdown[key("markdown", { text: "**hi**" })] = md;
		table.highlight[key("highlight", { path: "x.ts", text: "const a = 1;" })] =
			hl;
		table.signature[
			key("signature", { signature: "foo\nbar", path: "x.unknownlang" })
		] = sg;
		const stat = createStaticEngines(table);
		expect(await stat.markdown({ text: "**hi**" })).toBe(md);
		expect(
			await stat.highlight({ path: "x.ts", text: "const a = 1;" }),
		).toEqual(hl);
		expect(
			await stat.signature({
				signature: "foo\nbar",
				path: "x.unknownlang",
			}),
		).toEqual(sg);
	});

	it("degrades to escaped plain text for code on a miss", async () => {
		const stat = createStaticEngines(empty());
		expect(await stat.highlight({ path: "x.ts", text: "a<b\nc&d" })).toEqual([
			"a&lt;b",
			"c&amp;d",
		]);
		const sig = await stat.signature({
			signature: "a<b\nc&d",
			path: "x.ts",
		});
		expect(sig).toEqual([
			{ text: "a<b", html: "a&lt;b" },
			{ text: "c&d", html: "c&amp;d" },
		]);
	});

	it("keeps inputs apart whose 32-bit FNV hashes are equal", async () => {
		const live = createInlineEngines();
		const table = empty();
		for (const text of ["costarring", "liquid"])
			table.markdown[key("markdown", { text })] = await live.markdown({
				text,
			});
		const stat = createStaticEngines(table);
		expect(await stat.markdown({ text: "costarring" })).toBe(
			"<p>costarring</p>\n",
		);
		expect(await stat.markdown({ text: "liquid" })).toBe("<p>liquid</p>\n");
	});

	it("degrades to one paragraph of escaped text for markdown on a miss", async () => {
		const stat = createStaticEngines(empty());
		expect(await stat.markdown({ text: "**hi**" })).toBe("<p>**hi**</p>");
		expect(
			await stat.markdown({ text: '<img src=x onerror="alert(1)">' }),
		).toBe("<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p>");
	});

	it("degrades to a usable empty layout on a miss", async () => {
		const stat = createStaticEngines(empty());
		const r = await stat.layout({
			nodes: [{ id: "a", label: "A" }],
			edges: [{ from: "a", to: "a" }],
		});
		expect(r.nodes.a).toBeDefined();
		expect(r.edges).toHaveLength(1);
	});
});
