// A static server for the Storybook build and a headless Chrome driven over
// the DevTools protocol, with no dependencies (Node's WebSocket and http).
import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";

const types = {
	".html": "text/html",
	".js": "text/javascript",
	".mjs": "text/javascript",
	".css": "text/css",
	".json": "application/json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".woff2": "font/woff2",
};

const chromePath =
	process.env.CHROME ??
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// Serves `root` on 127.0.0.1:`port`.
export function serve(root, port) {
	const server = createServer((req, res) => {
		const path = normalize(
			decodeURIComponent(new URL(req.url, "http://x").pathname),
		);
		const file = join(root, path.endsWith("/") ? `${path}index.html` : path);
		if (!file.startsWith(root) || !existsSync(file)) {
			res.writeHead(404).end("Not found");
			return;
		}
		res.writeHead(200, {
			"content-type": types[extname(file)] ?? "application/octet-stream",
		});
		createReadStream(file).pipe(res);
	});
	return new Promise((resolve) =>
		server.listen(port, "127.0.0.1", () => resolve(server)),
	);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Starts Chrome in its own profile and connects to it.
export async function launch(port) {
	const profile = mkdtempSync(join(tmpdir(), "gv-e2e-"));
	const chrome = spawn(
		chromePath,
		[
			"--headless=new",
			"--disable-extensions",
			`--remote-debugging-port=${port}`,
			`--user-data-dir=${profile}`,
			"--no-first-run",
			"--no-default-browser-check",
			"--window-size=1280,900",
			// Offline: every host but the local server fails to resolve.
			"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
			"--disable-background-networking",
			"about:blank",
		],
		{ stdio: "ignore" },
	);
	let url;
	for (let i = 0; i < 100 && !url; i++) {
		await sleep(100);
		url = await fetch(`http://127.0.0.1:${port}/json/version`)
			.then((res) => res.json())
			.then((json) => json.webSocketDebuggerUrl)
			.catch(() => undefined);
	}
	if (!url) throw new Error("Chrome did not start");
	const cdp = await connect(url);
	return {
		cdp,
		close: async () => {
			chrome.kill();
			await new Promise((resolve) => chrome.once("exit", resolve));
			rmSync(profile, { recursive: true, force: true });
		},
	};
}

// One WebSocket to the browser; `send` takes an optional session id.
function connect(url) {
	const socket = new WebSocket(url);
	const waiting = new Map();
	const listeners = new Set();
	let id = 0;
	socket.addEventListener("message", (ev) => {
		const msg = JSON.parse(ev.data);
		const pending = waiting.get(msg.id);
		if (pending) {
			waiting.delete(msg.id);
			if (msg.error)
				pending.reject(new Error(`${pending.method}: ${msg.error.message}`));
			else pending.resolve(msg.result);
		} else for (const fn of listeners) fn(msg);
	});
	const send = (method, params = {}, sessionId) =>
		new Promise((resolve, reject) => {
			const next = ++id;
			waiting.set(next, { resolve, reject, method });
			socket.send(JSON.stringify({ id: next, method, params, sessionId }));
		});
	return new Promise((resolve) =>
		socket.addEventListener("open", () =>
			resolve({ send, on: (fn) => listeners.add(fn) }),
		),
	);
}

const modifierBits = { Alt: 1, Ctrl: 2, Meta: 4, Shift: 8 };
const named = {
	Escape: 27,
	Enter: 13,
	Tab: 9,
	Backspace: 8,
	ArrowDown: 40,
	ArrowUp: 38,
	ArrowLeft: 37,
	ArrowRight: 39,
};
// The US-layout key behind each punctuation character: its code, its
// Windows virtual key code, and whether it is typed with Shift.
const punctuation = {};
for (const [code, vk, plain, shifted] of [
	["Space", 32, " "],
	["Period", 190, ".", ">"],
	["Comma", 188, ",", "<"],
	["Slash", 191, "/", "?"],
	["Semicolon", 186, ";", ":"],
	["Quote", 222, "'", '"'],
	["BracketLeft", 219, "[", "{"],
	["BracketRight", 221, "]", "}"],
	["Backslash", 220, "\\", "|"],
	["Minus", 189, "-", "_"],
	["Equal", 187, "=", "+"],
	["Backquote", 192, "`", "~"],
	...[..."!@#$%^&*()"].map((char, i) => [
		`Digit${(i + 1) % 10}`,
		48 + ((i + 1) % 10),
		undefined,
		char,
	]),
]) {
	if (plain) punctuation[plain] = { code, vk, shift: false };
	if (shifted) punctuation[shifted] = { code, vk, shift: true };
}

// Splits "5j<C-d><M-1>gg" into key presses: one per character, or a
// <Mods-Key> group (C = Ctrl, M = Meta, A = Alt, S = Shift).
function parseKeys(text) {
	const presses = [];
	for (const [, group, char] of text.matchAll(/<([^>]+)>|(.)/gs)) {
		if (char !== undefined) {
			presses.push({ key: char, modifiers: [] });
			continue;
		}
		const parts = group.split("-");
		const key = parts.pop() || "-";
		const short = { C: "Ctrl", M: "Meta", A: "Alt", S: "Shift" };
		presses.push({ key, modifiers: parts.map((p) => short[p] ?? p) });
	}
	return presses;
}

// A tab on a story, with what the checks need.
export async function openPage(cdp, base) {
	const { targetId } = await cdp.send("Target.createTarget", {
		url: "about:blank",
	});
	const { sessionId } = await cdp.send("Target.attachToTarget", {
		targetId,
		flatten: true,
	});
	const send = (method, params) => cdp.send(method, params, sessionId);
	// Uncaught errors and console errors, and the text of dialogs
	// (accepted).
	const errors = [];
	const dialogs = [];
	cdp.on((msg) => {
		if (msg.sessionId !== sessionId) return;
		if (msg.method === "Runtime.exceptionThrown")
			errors.push(
				msg.params.exceptionDetails.exception?.description ??
					msg.params.exceptionDetails.text,
			);
		if (
			msg.method === "Runtime.consoleAPICalled" &&
			msg.params.type === "error"
		)
			errors.push(
				`console.error: ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`,
			);
		if (msg.method === "Page.javascriptDialogOpening") {
			dialogs.push(msg.params.message);
			send("Page.handleJavaScriptDialog", { accept: true });
		}
	});
	// A background tab never paints, so screenshots would hang.
	await send("Page.bringToFront");
	await send("Page.enable");
	await send("Runtime.enable");
	await send("Emulation.setFocusEmulationEnabled", { enabled: true });
	await cdp.send("Browser.grantPermissions", {
		origin: new URL(base).origin,
		permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
	});

	const evaluate = async (expression) => {
		const { result, exceptionDetails } = await send("Runtime.evaluate", {
			expression,
			returnByValue: true,
			awaitPromise: true,
			userGesture: true,
		});
		if (exceptionDetails)
			throw new Error(
				exceptionDetails.exception?.description ?? exceptionDetails.text,
			);
		return result.value;
	};
	const waitFor = async (expression, timeout = 5000) => {
		const end = Date.now() + timeout;
		for (;;) {
			const value = await evaluate(expression).catch(() => undefined);
			if (value) return value;
			if (Date.now() > end)
				throw new Error(`Timed out waiting for ${expression}`);
			await sleep(50);
		}
	};
	// Two frames, so effects and requestAnimationFrame work have run.
	const settle = () =>
		evaluate(
			"new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))",
		);

	const page = {
		errors,
		dialogs,
		send,
		evaluate,
		waitFor,
		settle,
		async size(width, height = 900) {
			await send("Emulation.setDeviceMetricsOverride", {
				width,
				height,
				deviceScaleFactor: 1,
				mobile: false,
			});
		},
		// Opens a story with nothing saved and waits for the cursor, or for
		// what `ready` selects.
		async open(
			id,
			{ theme = "light", ready = ".gv-review [data-cursor]" } = {},
		) {
			// An empty page on the same origin, to clear what stories saved.
			await send("Page.navigate", { url: `${base}/blank` });
			await waitFor("document.readyState === 'complete'");
			await evaluate("localStorage.clear(); sessionStorage.clear()");
			const url = `${base}/iframe.html?id=${id}&viewMode=story&globals=theme:${theme}`;
			await send("Page.navigate", { url });
			await waitFor(`document.querySelector(${JSON.stringify(ready)})`, 10000);
			await settle();
		},
		async reload({ ready = ".gv-review [data-cursor]" } = {}) {
			await send("Page.reload");
			await sleep(200);
			await waitFor(`document.querySelector(${JSON.stringify(ready)})`, 10000);
			await settle();
		},
		// Moves the mouse onto the middle of the element.
		async hover(selector) {
			const at = await evaluate(`(() => {
				const el = document.querySelector(${JSON.stringify(selector)});
				if (!el) return null;
				const r = el.getBoundingClientRect();
				return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
			})()`);
			if (!at) throw new Error(`No element ${selector}`);
			await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
			await settle();
		},
		async keys(text) {
			for (const { key, modifiers } of parseKeys(text)) {
				const bits = modifiers.reduce((n, m) => n | modifierBits[m], 0);
				const printable = key.length === 1;
				const letter = /^[a-z]$/i.test(key);
				const digit = /^\d$/.test(key);
				const mark = punctuation[key];
				// A character no US key types arrives as text input, as an IME
				// or another layout would deliver it.
				if (printable && !letter && !digit && !mark && !bits) {
					await send("Input.insertText", { text: key });
					continue;
				}
				const code = letter
					? `Key${key.toUpperCase()}`
					: digit
						? `Digit${key}`
						: (mark?.code ?? (printable ? "" : key));
				const vk =
					named[key] ??
					mark?.vk ??
					(letter || digit ? key.toUpperCase().charCodeAt(0) : 0);
				const shift =
					(letter && key !== key.toLowerCase()) || Boolean(mark?.shift);
				const event = {
					key,
					code,
					modifiers: bits | (shift ? modifierBits.Shift : 0),
					windowsVirtualKeyCode: vk,
					// Text only for plain typing, as a real keyboard would.
					text:
						printable && !(bits & 6)
							? key
							: key === "Enter" && !bits
								? "\r"
								: undefined,
				};
				await send("Input.dispatchKeyEvent", {
					...event,
					type: event.text ? "keyDown" : "rawKeyDown",
				});
				await send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
			}
			await settle();
		},
		// Holds Meta down on its own; the returned function lets it go.
		async holdMeta() {
			const event = {
				key: "Meta",
				code: "MetaLeft",
				modifiers: modifierBits.Meta,
				windowsVirtualKeyCode: 91,
			};
			await send("Input.dispatchKeyEvent", { ...event, type: "rawKeyDown" });
			return async () => {
				await send("Input.dispatchKeyEvent", {
					...event,
					modifiers: 0,
					type: "keyUp",
				});
				await settle();
			};
		},
		// ⌘V: pastes what is on the clipboard into what has focus.
		async paste() {
			const event = {
				key: "v",
				code: "KeyV",
				modifiers: 4,
				windowsVirtualKeyCode: 86,
			};
			await send("Input.dispatchKeyEvent", {
				...event,
				type: "rawKeyDown",
				commands: ["paste"],
			});
			await send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
			await settle();
		},
		// Drags a file from disk onto the element and drops it.
		async drop(selector, path) {
			const at = await evaluate(`(() => {
				const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
				return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
			})()`);
			const data = { items: [], files: [path], dragOperationsMask: 1 };
			for (const type of ["dragEnter", "dragOver", "drop"])
				await send("Input.dispatchDragEvent", { type, ...at, data });
			await settle();
		},
		// Types into whatever has focus, like an IME commit.
		async type(text) {
			await send("Input.insertText", { text });
			await settle();
		},
		// Real mouse press and release on the middle of the element.
		async click(selector) {
			await waitFor(`document.querySelector(${JSON.stringify(selector)})`);
			const at = await evaluate(`(() => {
				const el = document.querySelector(${JSON.stringify(selector)});
				if (!el) return null;
				el.scrollIntoView({ block: "center" });
				const r = el.getBoundingClientRect();
				return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 };
			})()`);
			if (!at) throw new Error(`No element ${selector}`);
			for (const type of ["mousePressed", "mouseReleased"])
				await send("Input.dispatchMouseEvent", {
					type,
					x: at.x,
					y: at.y,
					button: "left",
					clickCount: 1,
				});
			await settle();
		},
		async screenshot(path) {
			const { data } = await send("Page.captureScreenshot", { format: "png" });
			const { writeFileSync } = await import("node:fs");
			writeFileSync(path, Buffer.from(data, "base64"));
		},
		// Leaves the story first, so what it sends as it goes away (its view,
		// on pagehide) is written before the next check clears storage.
		async close() {
			await send("Page.navigate", { url: "about:blank" });
			await waitFor("location.href === 'about:blank'");
			await cdp.send("Target.closeTarget", { targetId });
		},
	};
	return page;
}
