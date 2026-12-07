// @vitest-environment happy-dom
import { createEngine } from "@graphvim/vim";
import { afterEach, describe, expect, it } from "vitest";
import { registerGraphCommands } from "./commands.ts";
import { controllers } from "./registry.ts";

// The markup Graph renders, by hand: the Solid compiler is not set up for
// vitest, so the component itself is not mounted here.
//   a
//  b   c
//   d
const node = (id: string, x: number, y: number) =>
	`<g data-vim-stop="node" data-vim-key="g:${id}" data-vim-x="${x}" data-vim-y="${y}" data-node-id="${id}"></g>`;
const html = `
	<p data-vim-stop="row" data-vim-key="before">before</p>
	<div data-vim-surface="graph"><svg>
		${node("a", 100, 0)}${node("b", 0, 100)}${node("c", 200, 100)}${node("d", 100, 200)}
	</svg></div>
	<p data-vim-stop="row" data-vim-key="after">after</p>
	<p data-vim-stop="row" data-vim-key="last">last</p>
`;

function setup() {
	const root = document.createElement("div");
	root.innerHTML = html;
	document.body.append(root);
	const engine = createEngine({ root, isVisible: () => true });
	engine.mount();
	const dispose = registerGraphCommands(engine);
	const at = (key: string) => {
		const stop = engine.stops().find((s) => s.key === key);
		if (!stop) throw new Error(key);
		engine.setCursor(stop, { scroll: false });
	};
	const press = (...keys: string[]) => {
		for (const k of keys)
			window.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: k,
					bubbles: true,
					cancelable: true,
				}),
			);
		return engine.cursor()?.key;
	};
	const wrap = root.querySelector("[data-vim-surface]");
	if (!wrap) throw new Error("no wrap");
	return { engine, root, wrap, at, press, dispose };
}

afterEach(() => {
	document.body.replaceChildren();
});

describe("movement", () => {
	it("moves spatially between nodes", () => {
		const { at, press } = setup();
		at("g:a");
		expect(press("j")).toBe("g:d");
		expect(press("k")).toBe("g:a");
		at("g:b");
		expect(press("l")).toBe("g:c");
		expect(press("h")).toBe("g:b");
		expect(press("ArrowRight")).toBe("g:c");
	});

	it("applies counts", () => {
		const { at, press } = setup();
		at("g:b");
		expect(press("2", "l")).toBe("g:c");
		at("g:a");
		expect(press("2", "j")).toBe("after");
	});

	it("leaves the graph with j and k when no node lies that way", () => {
		const { at, press } = setup();
		at("g:d");
		expect(press("j")).toBe("after");
		at("g:a");
		expect(press("k")).toBe("before");
		at("g:c");
		expect(press("l")).toBe("g:c");
	});

	it("keeps the default linear movement outside a graph", () => {
		const { at, press } = setup();
		at("before");
		expect(press("j")).toBe("g:a");
		at("after");
		expect(press("j")).toBe("last");
		expect(press("k")).toBe("after");
	});

	it("walks into the graph in reading order", () => {
		const { engine } = setup();
		expect(engine.stops().map((s) => s.key)).toEqual([
			"before",
			"g:a",
			"g:b",
			"g:c",
			"g:d",
			"after",
			"last",
		]);
	});

	it("marks the cursor node", () => {
		const { at, root } = setup();
		at("g:b");
		expect(
			root.querySelector("[data-cursor]")?.getAttribute("data-node-id"),
		).toBe("b");
		at("after");
		expect(root.querySelector("[data-cursor]")).toBeNull();
	});

	it("undoes its bindings", () => {
		const { at, press, dispose } = setup();
		dispose();
		at("g:b");
		// Back to the vim defaults, which use screen rects (all zero here).
		expect(press("l")).toBe("g:b");
	});
});

describe("zoom and activate", () => {
	function withController() {
		const ctx = setup();
		let scale = 1;
		const activated: string[] = [];
		controllers.set(ctx.wrap, {
			size: () => ({ width: 4000, height: 100 }),
			zoom: () => scale,
			setZoom: (next) => {
				scale = next;
			},
			activate: (id) => activated.push(id),
		});
		return { ...ctx, scale: () => scale, activated };
	}

	it("zooms the graph under the cursor", () => {
		const { at, press, scale, engine } = withController();
		at("g:a");
		press("+");
		expect(scale()).toBe(1.25);
		expect(engine.message()).toBe("Zoom 125%");
		press("-", "-");
		expect(scale()).toBeCloseTo(0.8);
		press("0");
		expect(scale()).toBe(1);
		press("=");
		expect(scale()).toBeLessThan(1);
	});

	it("does not take the zoom keys outside a graph", () => {
		const { at, press, scale } = withController();
		at("before");
		press("+");
		expect(scale()).toBe(1);
	});

	it("activates a node with Enter and on a second click", () => {
		const { at, press, activated, root, engine } = withController();
		at("g:a");
		press("Enter");
		expect(activated).toEqual(["a"]);
		const c = root.querySelector('[data-node-id="c"]');
		c?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		expect(engine.cursor()?.key).toBe("g:c");
		expect(activated).toEqual(["a"]);
		c?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		expect(activated).toEqual(["a", "c"]);
	});
});
