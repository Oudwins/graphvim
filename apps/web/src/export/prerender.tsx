import { type EngineTable, key } from "@graphvim/engines";
import {
	Blocks,
	type Engines,
	type Host,
	ReviewProvider,
	visibleTabs,
} from "@graphvim/review";
import { render } from "@solidjs/web";
import { createStorage } from "../host/storage.ts";

// Engines that count their own calls still waiting for an answer and keep
// every answer in `table`, so the export holds what its tabs asked for and
// nothing else the shared engines have cached.
export function countingEngines(engines: Engines, table: EngineTable) {
	let pending = 0;
	const waiting: (() => void)[] = [];
	const track = <T,>(promise: Promise<T>, keep: (result: T) => void) => {
		pending++;
		const done = () => {
			pending--;
			if (pending === 0) for (const wake of waiting.splice(0)) wake();
		};
		promise.then(keep, () => {}).then(done);
		return promise;
	};
	const counted: Engines = {
		markdown: (input) =>
			track(engines.markdown(input), (result) => {
				table.markdown[key("markdown", input)] = result;
			}),
		highlight: (input) =>
			track(engines.highlight(input), (result) => {
				table.highlight[key("highlight", input)] = result;
			}),
		layout: (input) =>
			track(engines.layout(input), (result) => {
				table.layout[key("layout", input)] = result;
			}),
		signature: (input) =>
			track(engines.signature(input), (result) => {
				table.signature[key("signature", input)] = result;
			}),
	};
	return {
		engines: counted,
		pending: () => pending,
		// Resolves once no call is waiting.
		idle: () =>
			pending === 0
				? Promise.resolve()
				: new Promise<void>((resolve) => waiting.push(resolve)),
	};
}

// The next task, after any render a result caused. Unlike an animation frame
// it also comes in a hidden tab.
const tick = () =>
	new Promise<void>((resolve) => {
		const channel = new MessageChannel();
		channel.port1.onmessage = () => resolve();
		channel.port2.postMessage(null);
	});

// Resolves to true once no call has been waiting for two ticks in a row (a
// result can make a view ask for more), or to false after `timeout` ms.
export async function settled(
	counter: { pending(): number; idle(): Promise<void> },
	timeout = 30_000,
) {
	let late = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<void>((resolve) => {
		timer = setTimeout(() => {
			late = true;
			resolve();
		}, timeout);
	});
	let quiet = 0;
	while (quiet < 2 && !late) {
		await Promise.race([counter.idle(), expired]);
		await tick();
		quiet = counter.pending() === 0 ? quiet + 1 : 0;
	}
	clearTimeout(timer);
	return quiet >= 2;
}

// Views ask the engines only for what they render, so every tab the page
// shows is rendered once off-screen; the answers are the export's table.
// Only the tab's blocks render, without the surface around them: no key
// engine, cursor or focus, so keys meant for the page reach only the page.
// Each tab counts its own calls, so a call left over from one tab does not
// hold up the next. `late` lists the tabs still waiting for their own
// results when their time ran out.
export async function prerender(
	host: Host,
	engines: Engines,
	progress: (done: number, total: number) => void,
) {
	const table: EngineTable = {
		markdown: {},
		highlight: {},
		layout: {},
		signature: {},
	};
	const tabs = visibleTabs(host.snapshot());
	const late: string[] = [];
	for (const [index, tab] of tabs.entries()) {
		progress(index, tabs.length);
		const counter = countingEngines(engines, table);
		const storage = createStorage("", null);
		storage.set("tab", tab.id);
		const container = document.createElement("div");
		container.setAttribute("aria-hidden", "true");
		container.style.cssText =
			"position:fixed;top:0;left:-20000px;width:1400px;visibility:hidden;pointer-events:none";
		document.body.append(container);
		const dispose = render(
			() => (
				<ReviewProvider
					host={{
						snapshot: host.snapshot,
						live: host.live,
						connection: () => "offline",
						engines: counter.engines,
						storage,
					}}
				>
					<Blocks blocks={tab.blocks} id={tab.id} />
				</ReviewProvider>
			),
			container,
		);
		if (!(await settled(counter))) late.push(tab.title);
		dispose();
		container.remove();
	}
	progress(tabs.length, tabs.length);
	return { table, late };
}
