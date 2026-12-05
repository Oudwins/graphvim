import type { Engines, Host } from "@graphvim/review";
import { afterEach, expect, it, vi } from "vitest";
import { snapshot } from "../test/fixtures.ts";

// The tabs that did not finish rendering in the next export.
let late: string[] = [];
vi.mock("./prerender.tsx", () => ({
	prerender: async () => ({ table: {}, late }),
}));

const { exportReview } = await import("./download.ts");

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const engines: Engines = {
	markdown: async () => "",
	highlight: async () => [],
	layout: () => Promise.reject(new Error("unused")),
	signature: async () => [],
};
const host: Host = {
	snapshot: () => snapshot,
	live: () => undefined,
	connection: () => "live",
	engines,
	storage: { get: () => undefined, set: () => {} },
};

// The last thing an export said.
const run = async () => {
	vi.stubGlobal("fetch", async () => new Response("x"));
	vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
	const said: [string, boolean | undefined][] = [];
	await exportReview(host, engines, (text, brief) => said.push([text, brief]));
	return said.at(-1);
};

it("says a clean save briefly, and a save with tabs left out until closed", async () => {
	late = [];
	expect(await run()).toEqual(["Saved r-7-review.html", true]);
	late = ["Review"];
	const [text, brief] = (await run()) ?? [];
	expect(text).toContain('"Review" did not finish rendering');
	expect(brief).toBeUndefined();
});
