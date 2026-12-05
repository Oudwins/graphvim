import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEngine } from "./engine.ts";
import type { Engine, Stop } from "./types.ts";

function build(html: string) {
	const root = document.createElement("div");
	root.innerHTML = html;
	document.body.append(root);
	// happy-dom gives SVG elements no layout at all and HTML stops often get
	// offsetParent === null, so skip the visibility filter in tests.
	const engine = createEngine({ root, isVisible: () => true });
	engine.mount();
	return { root, engine };
}

let cleanup: Array<() => void> = [];
beforeEach(() => {
	cleanup = [];
});
afterEach(() => {
	for (const fn of cleanup) fn();
	document.body.replaceChildren();
});

function key(target: EventTarget, token: string, opts: KeyboardEventInit = {}) {
	const ev = new KeyboardEvent("keydown", {
		key: token,
		bubbles: true,
		cancelable: true,
		...opts,
	});
	target.dispatchEvent(ev);
	return ev;
}

function kinds(stops: readonly Stop[]): string[] {
	return stops.map((s) => s.kind);
}

function cursorIndex(engine: Engine): number {
	const cursor = engine.cursor();
	if (!cursor) throw new Error("no cursor");
	return engine.stops().indexOf(cursor);
}

function stopAt(engine: Engine, i: number): Stop {
	const stop = engine.stops()[i];
	if (!stop) throw new Error(`no stop at ${i}`);
	return stop;
}

function cursorPos(engine: Engine): { x: number; y: number } {
	const cursor = engine.cursor();
	if (!cursor?.pos) throw new Error("cursor has no pos");
	return cursor.pos;
}

describe("stop discovery", () => {
	it("walks stops in document order and reads kinds and groups", () => {
		const { engine } = build(`
			<div data-vim-stop="head"></div>
			<div data-vim-stop="line" data-vim-group="hunk1 unreviewed"></div>
			<div data-vim-stop="line" data-vim-group="hunk1 unreviewed"></div>
			<div data-vim-stop="line" data-vim-group="hunk2 reviewed"></div>
		`);
		expect(kinds(engine.stops())).toEqual(["head", "line", "line", "line"]);
		expect(stopAt(engine, 1).groups.has("unreviewed")).toBe(true);
		expect(stopAt(engine, 3).groups.has("reviewed")).toBe(true);
	});
	it("skips subtrees marked data-vim-ignore", () => {
		const { engine } = build(`
			<div data-vim-stop="a"></div>
			<section data-vim-ignore>
				<div data-vim-stop="b"></div>
			</section>
			<div data-vim-stop="c"></div>
		`);
		expect(kinds(engine.stops())).toEqual(["a", "c"]);
	});
});

describe("basic motions", () => {
	function setup() {
		return build(`
			<div data-vim-stop="line"></div>
			<div data-vim-stop="line"></div>
			<div data-vim-stop="line"></div>
			<div data-vim-stop="line"></div>
		`);
	}
	it("j moves one stop forward, k back", () => {
		const { engine } = setup();
		key(window, "j");
		expect(cursorIndex(engine)).toBe(1);
		key(window, "j");
		expect(cursorIndex(engine)).toBe(2);
		key(window, "k");
		expect(cursorIndex(engine)).toBe(1);
	});
	it("gg and G go to the ends", () => {
		const { engine } = setup();
		key(window, "G");
		expect(cursorIndex(engine)).toBe(3);
		key(window, "g");
		key(window, "g");
		expect(cursorIndex(engine)).toBe(0);
	});
	it("a leading count repeats the motion", () => {
		const { engine } = setup();
		key(window, "3");
		key(window, "j");
		expect(cursorIndex(engine)).toBe(3);
	});
});

describe("matching motions", () => {
	it("a consumer binds :nextMatching to jump by group", () => {
		const { engine } = build(`
			<div data-vim-stop="line" data-vim-group="hunk1"></div>
			<div data-vim-stop="line" data-vim-group="hunk1 unreviewed"></div>
			<div data-vim-stop="head" data-vim-group="hunk2 unreviewed"></div>
			<div data-vim-stop="line" data-vim-group="hunk2 unreviewed"></div>
		`);
		engine.bind({
			sequence: "]u",
			command: "jump.nextMatching",
			args: ["group:unreviewed"],
		});
		key(window, "]");
		key(window, "u");
		expect(cursorIndex(engine)).toBe(1);
		key(window, "]");
		key(window, "u");
		expect(cursorIndex(engine)).toBe(2);
	});
});

describe("spatial motion in a 2D surface", () => {
	it("picks the nearest stop in the direction", () => {
		const { engine } = build(`
			<div data-vim-surface>
				<div data-vim-stop="node" data-vim-x="0" data-vim-y="0"></div>
				<div data-vim-stop="node" data-vim-x="100" data-vim-y="0"></div>
				<div data-vim-stop="node" data-vim-x="0" data-vim-y="100"></div>
				<div data-vim-stop="node" data-vim-x="100" data-vim-y="100"></div>
			</div>
		`);
		// happy-dom returns zero-sized getBoundingClientRect, so patch it
		// per-element from the declared pos.
		for (const stop of engine.stops()) {
			const el = stop.el as HTMLElement;
			if (!stop.pos) continue;
			const { x, y } = stop.pos;
			el.getBoundingClientRect = () =>
				({
					x,
					y,
					left: x,
					top: y,
					right: x + 20,
					bottom: y + 20,
					width: 20,
					height: 20,
					toJSON: () => ({}),
				}) as DOMRect;
		}
		expect(cursorPos(engine)).toEqual({ x: 0, y: 0 });
		key(window, "l");
		expect(cursorPos(engine)).toEqual({ x: 100, y: 0 });
		key(window, "j");
		expect(cursorPos(engine)).toEqual({ x: 100, y: 100 });
		key(window, "h");
		expect(cursorPos(engine)).toEqual({ x: 0, y: 100 });
		key(window, "k");
		expect(cursorPos(engine)).toEqual({ x: 0, y: 0 });
	});
});

describe("search", () => {
	it("prompts, then n repeats forward", () => {
		const { engine } = build(`
			<div data-vim-stop="line">apples</div>
			<div data-vim-stop="line">pears</div>
			<div data-vim-stop="line">apricots</div>
		`);
		let opened = "";
		engine.setPromptHandler({
			open(prefix, _initial, onSubmit) {
				opened = prefix;
				onSubmit("ap");
			},
			close() {},
		});
		key(window, "/");
		expect(opened).toBe("/");
		expect(engine.search()).toEqual({ pattern: "ap", direction: 1 });
		// We started at the first stop (apples), so the first match should jump
		// to apricots at index 2.
		expect(cursorIndex(engine)).toBe(2);
		key(window, "n");
		expect(cursorIndex(engine)).toBe(0);
	});
});

describe("visual selection", () => {
	it("V toggles visual mode and the selection grows with the cursor", () => {
		const { engine } = build(`
			<div data-vim-stop="line"></div>
			<div data-vim-stop="line"></div>
			<div data-vim-stop="line"></div>
		`);
		key(window, "V");
		expect(engine.mode()).toBe("visual");
		expect(engine.selection()).toHaveLength(1);
		key(window, "j");
		key(window, "j");
		expect(engine.selection()).toHaveLength(3);
		key(window, "V");
		expect(engine.mode()).toBe("normal");
	});
});

describe("jumplist", () => {
	it("Ctrl-o returns to the previous push", () => {
		const { engine } = build(`
			<div data-vim-stop="line"></div>
			<div data-vim-stop="line"></div>
			<div data-vim-stop="line"></div>
		`);
		engine.jumpPush();
		key(window, "G");
		expect(cursorIndex(engine)).toBe(2);
		key(window, "o", { ctrlKey: true });
		expect(cursorIndex(engine)).toBe(0);
	});
});

describe("input-focus rule", () => {
	it("keys typed in an input or textarea do not run bindings", () => {
		const { engine, root } = build(`
			<div data-vim-stop="line"></div>
			<div data-vim-stop="line"></div>
			<input id="in">
			<textarea id="ta"></textarea>
		`);
		const input = root.querySelector("#in") as HTMLInputElement;
		const textarea = root.querySelector("#ta") as HTMLTextAreaElement;
		const start = engine.cursor();
		input.focus();
		input.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "j",
				bubbles: true,
				cancelable: true,
			}),
		);
		expect(engine.cursor()).toBe(start);
		textarea.focus();
		textarea.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "G",
				bubbles: true,
				cancelable: true,
			}),
		);
		expect(engine.cursor()).toBe(start);
	});

	it("Enter and Space on a focused button or link are the control's; other keys reach the page", () => {
		const { engine, root } = build(`
			<div data-vim-stop="line"></div>
			<div data-vim-stop="line"></div>
			<div data-vim-stop="line"></div>
			<button id="b">Approve</button>
			<a id="a" href="#x">GitHub</a>
		`);
		const ran: string[] = [];
		engine.defineCommand("fold", () => ran.push("fold"));
		engine.defineCommand("space", () => ran.push("space"));
		engine.bind({ sequence: "Enter", command: "fold" });
		engine.bind({ sequence: "Space", command: "space" });
		for (const id of ["#b", "#a"]) {
			const el = root.querySelector<HTMLElement>(id);
			el?.focus();
			for (const key of ["Enter", " ", "j"])
				el?.dispatchEvent(
					new KeyboardEvent("keydown", {
						key,
						bubbles: true,
						cancelable: true,
					}),
				);
		}
		expect(ran).toEqual([]);
		expect(cursorIndex(engine)).toBe(2);
	});
});

describe("ex commands", () => {
	it(":name runs the matching handler with its args", () => {
		const { engine } = build(`<div data-vim-stop="line"></div>`);
		let seen: readonly string[] | null = null;
		engine.defineExCommand("submit", ({ args }) => {
			seen = args;
		});
		engine.setPromptHandler({
			open(_prefix, _initial, onSubmit) {
				onSubmit("submit approve body goes here");
			},
			close() {},
		});
		key(window, ":");
		expect(seen).toEqual(["approve", "body", "goes", "here"]);
	});
});

describe("ex command names", () => {
	const setup = () => {
		const { engine } = build(`<div data-vim-stop="line"></div>`);
		const ran: string[] = [];
		for (const name of ["delete", "download", "dl", "submit"])
			engine.defineExCommand(name, () => ran.push(name));
		return { engine, ran };
	};

	it("runs a command by its exact name over longer ones", () => {
		const { engine, ran } = setup();
		engine.runLine("dl");
		expect(ran).toEqual(["dl"]);
		engine.runLine("submit approve");
		expect(ran).toEqual(["dl", "submit"]);
	});

	it("runs nothing for a prefix, even one only one command has", () => {
		const { engine, ran } = setup();
		engine.runLine("su");
		expect(ran).toEqual([]);
		expect(engine.message()).toBe("Not a command: su (submit)");
		engine.runLine("d");
		expect(ran).toEqual([]);
		expect(engine.message()).toBe("Not a command: d (delete, download, dl)");
		engine.runLine("bogus");
		expect(ran).toEqual([]);
		expect(engine.message()).toBe("Not a command: bogus");
	});
});

describe("bindings with a condition", () => {
	it("do not match when there is no cursor", () => {
		const { engine } = build("");
		const ran: string[] = [];
		engine.defineCommand("plain", () => ran.push("plain"));
		engine.defineCommand("graph", () => ran.push("graph"));
		engine.bind({ sequence: "+", command: "plain" });
		engine.bind({ sequence: "+", command: "graph", when: () => true });
		key(window, "+");
		expect(ran).toEqual(["plain"]);
	});
});

describe("ex completion", () => {
	it("completes a command name as far as the matches agree", () => {
		const { engine } = build("");
		for (const name of ["resolve", "reply", "submit"])
			engine.defineExCommand(name, () => {});
		expect(engine.completeLine("su")).toBe("submit ");
		expect(engine.completeLine("re")).toBe("re");
		expect(engine.completeLine("res")).toBe("resolve ");
		expect(engine.completeLine("x")).toBe("x");
		expect(engine.completeLine("submit")).toBe("submit ");
		expect(engine.completeLine("submit app")).toBe("submit app");
	});
});

describe("rescans", () => {
	it("keeps moving from the cursor after the DOM changes", () => {
		const { root, engine } = build(
			`<p data-vim-stop="a">1</p><p data-vim-stop="a">2</p><p data-vim-stop="a">3</p>`,
		);
		cleanup.push(() => engine.unmount());
		engine.setCursor(stopAt(engine, 1));
		root.append(
			Object.assign(document.createElement("p"), { textContent: "x" }),
		);
		engine.rebuild();
		expect(cursorIndex(engine)).toBe(1);
		key(window, "j");
		expect(engine.cursor()?.el.textContent).toBe("3");
	});
	it("keeps moving from the cursor when the observer alone saw the change", async () => {
		const { root, engine } = build(
			`<p data-vim-stop="a">1</p><p data-vim-stop="a">2</p><p data-vim-stop="a">3</p>`,
		);
		cleanup.push(() => engine.unmount());
		engine.setCursor(stopAt(engine, 1));
		root.append(
			Object.assign(document.createElement("p"), { textContent: "x" }),
		);
		await new Promise((resolve) => setTimeout(resolve));
		key(window, "j");
		expect(engine.cursor()?.el.textContent).toBe("3");
	});
});
