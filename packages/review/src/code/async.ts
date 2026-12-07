import { createEffect, createSignal } from "solid-js";

// The latest answer of an engine call, undefined until it lands. Never holds
// rendering: views show their plain fallback meanwhile, and a failed call
// leaves it in place. No call is made while the input is undefined.
export function engineResult<I, O>(
	input: () => I | undefined,
	run: (input: I) => Promise<O>,
) {
	const [value, setValue] = createSignal<O>();
	createEffect(input, (next) => {
		if (next === undefined) return;
		let current = true;
		run(next).then(
			(result) => {
				if (current) setValue(() => result);
			},
			() => {},
		);
		return () => {
			current = false;
		};
	});
	return value;
}
