import { onSettled } from "solid-js";

const GAP = 6;

// One tooltip for every element with a data-tip attribute: it shows the
// attribute's text at once on hover, below the element (above it when there
// is no room down to the status line), kept inside the window. It cannot be
// focused and lets the pointer through, so it takes no focus and no keys.
// While a dialog is open, only the dialog's own elements show theirs.
export function Tooltip() {
	let tip: HTMLDivElement | undefined;
	let pointer: { x: number; y: number } | null = null;

	const place = () => {
		if (!tip) return;
		const hit =
			pointer &&
			document.elementFromPoint(pointer.x, pointer.y)?.closest("[data-tip]");
		const dialog = document.querySelector("[role=dialog]");
		const el = hit && (!dialog || dialog.contains(hit)) ? hit : null;
		const text = el?.getAttribute("data-tip");
		if (!el || !text) {
			tip.hidden = true;
			return;
		}
		tip.textContent = text;
		tip.hidden = false;
		const r = el.getBoundingClientRect();
		const width = tip.offsetWidth;
		const height = tip.offsetHeight;
		const right = document.documentElement.clientWidth - width - GAP;
		const status = document.querySelector(".gv-statusline");
		const bottom =
			(status ? status.getBoundingClientRect().top : innerHeight) - GAP;
		let top = r.bottom + GAP;
		if (top + height > bottom) top = r.top - height - GAP;
		tip.style.left = `${Math.max(GAP, Math.min(r.left + r.width / 2 - width / 2, right))}px`;
		tip.style.top = `${Math.max(GAP, Math.min(top, innerHeight - height - GAP))}px`;
	};

	onSettled(() => {
		const move = (ev: MouseEvent) => {
			pointer = { x: ev.clientX, y: ev.clientY };
			place();
		};
		const leave = () => {
			pointer = null;
			place();
		};
		// Scrolling (the window, or a dialog's list) moves what is under the
		// pointer.
		const options = { passive: true, capture: true };
		document.addEventListener("mousemove", move, { passive: true });
		document.documentElement.addEventListener("mouseleave", leave);
		document.addEventListener("scroll", place, options);
		return () => {
			document.removeEventListener("mousemove", move);
			document.documentElement.removeEventListener("mouseleave", leave);
			document.removeEventListener("scroll", place, options);
		};
	});
	return (
		<div
			class="gv-tip"
			role="tooltip"
			hidden
			ref={(el) => {
				tip = el;
			}}
		/>
	);
}
