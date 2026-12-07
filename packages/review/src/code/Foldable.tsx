import type { JSX } from "@solidjs/web";
import { useReview } from "../context.ts";

// A head row whose body za, o and Enter show and hide. The head must be a
// cursor stop; `id` keys the fold state, so it must be unique on the page.
export function Foldable(props: {
	id: string;
	// Folded until the user says otherwise.
	folded?: boolean;
	class?: string;
	head: JSX.Element;
	children: JSX.Element;
}) {
	const review = useReview();
	const folded = () => review.isFolded(props.id, props.folded ?? false);
	return (
		<div
			class={["gv-foldable", props.class, { "is-folded": folded() }]}
			data-fold={props.id}
			data-folded={folded() ? "" : undefined}
		>
			{props.head}
			<div class="gv-fold-body" hidden={folded()}>
				{props.children}
			</div>
		</div>
	);
}

// A row saying what could not be shown, e.g. a reference the diff no longer
// has.
export function Problem(props: { id?: string; children: JSX.Element }) {
	return (
		<div class="gv-problem" data-vim-stop="problem" data-vim-key={props.id}>
			{props.children}
		</div>
	);
}
