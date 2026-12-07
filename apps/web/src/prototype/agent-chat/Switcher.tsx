// PROTOTYPE (agent chat in the review). The floating variant switcher:
// ← label →, and Alt-← / Alt-→ outside fields. Bare arrows stay the vim
// engine's; no Alt-Arrow key is bound in packages/vim or packages/review.
import { onCleanup } from "solid-js";

const inField = (el: EventTarget | null) =>
	el instanceof HTMLElement &&
	(el.isContentEditable ||
		el instanceof HTMLInputElement ||
		el instanceof HTMLTextAreaElement ||
		el instanceof HTMLSelectElement);

export function Switcher(props: {
	label: string;
	onStep: (dir: 1 | -1) => void;
	onOff: () => void;
}) {
	const onKey = (ev: KeyboardEvent) => {
		if (!ev.altKey || ev.ctrlKey || ev.metaKey || inField(ev.target)) return;
		if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
		ev.preventDefault();
		ev.stopPropagation();
		props.onStep(ev.key === "ArrowLeft" ? -1 : 1);
	};
	window.addEventListener("keydown", onKey, true);
	onCleanup(() => window.removeEventListener("keydown", onKey, true));
	const button =
		"grid h-5 w-6 place-items-center rounded-full text-[13px] text-fuchsia-200 hover:bg-fuchsia-500/30";
	return (
		<div class="gv-proto gv-proto-switcher fixed bottom-[1px] left-1/2 z-[40] flex h-[24px] -translate-x-1/2 items-center gap-1 rounded-full border border-dashed border-fuchsia-400 bg-[#2a0f2e] px-1 font-[family-name:var(--gv-mono)] text-[12px] text-fuchsia-100 shadow-[0_4px_24px_rgb(0_0_0/0.45)]">
			<button
				type="button"
				class={button}
				title="Previous variant (Alt-←)"
				onClick={() => props.onStep(-1)}
			>
				←
			</button>
			<span class="px-1 text-[10px] tracking-widest text-fuchsia-300/80 uppercase">
				prototype
			</span>
			<span class="min-w-[200px] text-center font-semibold">{props.label}</span>
			<button
				type="button"
				class={button}
				title="Next variant (Alt-→)"
				onClick={() => props.onStep(1)}
			>
				→
			</button>
			<button
				type="button"
				class={`${button} text-fuchsia-300/70`}
				title="Back to today's page (no chat)"
				onClick={() => props.onOff()}
			>
				×
			</button>
		</div>
	);
}
