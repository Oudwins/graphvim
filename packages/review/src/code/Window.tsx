import { For, type JSX } from "@solidjs/web";
import {
	measureElement,
	observeWindowOffset,
	observeWindowRect,
	type VirtualItem,
	Virtualizer,
	type VirtualizerOptions,
	windowScroll,
} from "@tanstack/virtual-core";
import { createEffect, createSignal, onSettled, untrack } from "solid-js";

// Lists longer than this render only the rows near the viewport: a hunk of
// a generated file can have tens of thousands of lines, which would take
// seconds to render and lay out. Shorter lists render whole, so every row
// is a cursor stop and search finds it.
export const WINDOW_ROWS = 1000;

// A row's height before it is measured: one line of code.
const ROW_HEIGHT = 20;
// Rows rendered past each edge of the viewport, so the cursor moving down
// or up finds the next row rendered.
const OVERSCAN = 60;

// The rows of a long list near the viewport, in normal flow inside a box
// as tall as the whole list; the page scrolls as it would over every row.
// A row's height is measured once rendered (threads and editors make rows
// taller). Lists of WINDOW_ROWS or fewer render every row.
export function Rows<T>(props: {
	items: readonly T[];
	children: (item: T, index: () => number) => JSX.Element;
}) {
	return (
		<>
			{props.items.length > WINDOW_ROWS ? (
				<Windowed items={props.items}>{props.children}</Windowed>
			) : (
				<For each={props.items}>{(item, i) => props.children(item, i)}</For>
			)}
		</>
	);
}

function Windowed<T>(props: {
	items: readonly T[];
	children: (item: T, index: () => number) => JSX.Element;
}) {
	let box: HTMLDivElement | undefined;
	// Where the list starts in the page, which moves as what is above it
	// renders (highlighting, a graph laid out).
	const top = () =>
		box ? box.getBoundingClientRect().top + window.scrollY : 0;
	const options: VirtualizerOptions<Window, HTMLDivElement> = {
		count: untrack(() => props.items.length),
		getScrollElement: () => window,
		estimateSize: () => ROW_HEIGHT,
		overscan: OVERSCAN,
		scrollToFn: windowScroll,
		observeElementRect: observeWindowRect,
		observeElementOffset: observeWindowOffset,
		// A row that measures nothing (its hunk folded, its tab hidden) keeps
		// its estimate: at no height every row would fit, and all would render.
		measureElement: (el, entry, instance) =>
			measureElement(el, entry, instance) || ROW_HEIGHT,
		onChange: () => show(),
	};
	const virtualizer = new Virtualizer(options);
	const [shown, setShown] = createSignal<{
		items: VirtualItem[];
		total: number;
		margin: number;
	}>({ items: [], total: options.count * ROW_HEIGHT, margin: 0 });
	const show = () => {
		const margin = top();
		if (margin !== virtualizer.options.scrollMargin)
			virtualizer.setOptions({ ...options, scrollMargin: margin });
		setShown({
			items: virtualizer.getVirtualItems(),
			total: virtualizer.getTotalSize(),
			margin,
		});
	};
	createEffect(
		() => props.items.length,
		(count) => {
			if (count === virtualizer.options.count) return;
			options.count = count;
			virtualizer.setOptions({ ...options, scrollMargin: top() });
			show();
		},
	);
	onSettled(() => {
		const unmount = virtualizer._didMount();
		virtualizer._willUpdate();
		// Shown again (an unfolded hunk, a tab shown) or moved by what is
		// above it: the rows near the viewport are worked out again.
		const resized = new ResizeObserver(() => show());
		if (box) resized.observe(box);
		show();
		return () => {
			resized.disconnect();
			unmount();
		};
	});
	const start = () => shown().items[0]?.start ?? 0;
	return (
		<div
			ref={(el) => {
				box = el;
			}}
			class="gv-rows-window"
			style={{
				height: `${shown().total}px`,
				"padding-top": `${Math.max(0, start() - shown().margin)}px`,
				"box-sizing": "border-box",
			}}
		>
			<For each={shown().items.map((item) => item.index)}>
				{(index) => (
					<div
						data-index={index}
						ref={(el) => {
							// Measured once in the page, where it has a height.
							queueMicrotask(() => virtualizer.measureElement(el));
						}}
					>
						{props.children(props.items[index] as T, () => index)}
					</div>
				)}
			</For>
		</div>
	);
}
