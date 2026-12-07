// PROTOTYPE (agent chat in the review), round 2: what UI serves three jobs
// together: quick questions, writing and iterating on tabs, and a full chat
// with rich answers. Mounted by the PR route in dev builds only, when
// ?variant= names one. See NOTES.md.
import type { Engine } from "@graphvim/vim";
import { Dynamic, Show } from "@solidjs/web";
import type { Overlay } from "./overlay.ts";
import { Switcher } from "./Switcher.tsx";
import { VariantA } from "./VariantA.tsx";
import { VariantB } from "./VariantB.tsx";
import { VariantC } from "./VariantC.tsx";
import "./agent-chat.css";

export { createOverlay } from "./overlay.ts";

export const VARIANTS = [
	{ key: "A", name: "Docked panel", View: VariantA },
	{ key: "B", name: "Chat as a tab", View: VariantB },
	{ key: "C", name: "Canvas", View: VariantC },
] as const;

export type VariantKey = (typeof VARIANTS)[number]["key"];

// The route's search params: `variant` when it names one, else nothing,
// so the page without it is today's page.
export const validateVariantSearch = (search: Record<string, unknown>) => {
	const found = VARIANTS.find((v) => v.key === search.variant);
	const out: { variant?: VariantKey } = {};
	if (found) out.variant = found.key;
	return out;
};

export function AgentChatPrototype(props: {
	variant?: VariantKey;
	overlay?: Overlay;
	engine?: Engine;
	onVariant: (variant?: VariantKey) => void;
}) {
	const index = () => VARIANTS.findIndex((v) => v.key === props.variant);
	const ready = () =>
		props.engine && props.overlay && index() >= 0
			? { engine: props.engine, overlay: props.overlay }
			: undefined;
	return (
		<Show when={ready()}>
			{(on) => {
				const current = () => VARIANTS[index()] ?? VARIANTS[0];
				return (
					<>
						<Show when={current()} keyed>
							{(variant) => (
								<Dynamic
									component={variant.View}
									engine={on().engine}
									overlay={on().overlay}
								/>
							)}
						</Show>
						<Switcher
							label={`${current().key} — ${current().name}`}
							onStep={(dir) =>
								props.onVariant(
									VARIANTS[(index() + dir + VARIANTS.length) % VARIANTS.length]
										?.key,
								)
							}
							onOff={() => props.onVariant(undefined)}
						/>
					</>
				);
			}}
		</Show>
	);
}
