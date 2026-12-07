import { describe, expect, it } from "vitest";
import { snapshot } from "../test/fixtures.ts";
import {
	assembleExport,
	dataId,
	type ExportData,
	exportFileName,
	inlineJson,
	inlineScript,
	inlineStyle,
} from "./assemble.ts";

const nasty = "</script><script>alert(1)</script><!-- </SCRIPT >";

const data: ExportData = {
	snapshot: {
		...snapshot,
		tabs: [
			{
				id: "t",
				title: nasty,
				blocks: [{ id: "p", type: "prose", markdown: nasty }],
			},
		],
	},
	live: null,
	table: {
		markdown: { k: `<p>${nasty}</p>` },
		highlight: {},
		layout: {},
		signature: {},
	},
	files: [],
};

describe("export escaping", () => {
	it("keeps JSON parseable and free of <", () => {
		const text = inlineJson(data);
		expect(text).not.toContain("<");
		expect(JSON.parse(text)).toEqual(data);
	});

	it("never closes the script or style early", () => {
		expect(inlineScript(`var s = "${nasty}";`)).not.toMatch(/<\/script|<!--/i);
		expect(inlineStyle("a{content:'</style>'}")).not.toMatch(/<\/style/i);
	});

	it("names the file by repo and number", () => {
		expect(exportFileName(snapshot.pr)).toBe("r-7-review.html");
	});
});

describe("assembleExport", () => {
	const html = assembleExport({
		title: snapshot.pr.title,
		css: "body{color:red}/*</style>*/",
		js: `window.result = "${nasty}";`,
		data,
	});
	const page = new DOMParser().parseFromString(html, "text/html");

	it("holds exactly the data, script and style it was given", () => {
		const scripts = page.querySelectorAll("script");
		expect(scripts).toHaveLength(2);
		expect(JSON.parse(page.getElementById(dataId)?.textContent ?? "")).toEqual(
			data,
		);
		// The script stays one script and still means the same string.
		const js = scripts[1]?.textContent ?? "";
		expect(new Function(`${js}; return result;`)()).toBe(nasty);
		expect(page.querySelectorAll("style")).toHaveLength(1);
		expect(page.title).toBe(snapshot.pr.title);
		expect(page.getElementById("app")).not.toBeNull();
	});
});
