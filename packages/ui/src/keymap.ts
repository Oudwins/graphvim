import type { Binding, Engine } from "@graphvim/vim";

// The engine runs the last binding that matches, so an earlier one with the
// same keys and modes never runs once a later one without a condition exists.
// Keeps only the bindings that can run.
export const reachable = (bindings: readonly Binding[]) =>
	bindings.filter(
		(binding, i) =>
			!bindings
				.slice(i + 1)
				.some(
					(b) =>
						b.sequence === binding.sequence &&
						!b.when &&
						String(b.mode) === String(binding.mode),
				),
	);

// The sequences that run a command now, as configured: what any text naming
// its key shows. None for a command the config file unbound.
export const keysOf = (engine: Engine, command: string) =>
	reachable(engine.keymap())
		.filter((binding) => binding.command === command)
		.map((binding) => binding.sequence);

// What a binding does, its own sequence in place of {key}.
export const describe = (binding: Binding) =>
	(binding.description ?? binding.command).replaceAll(
		"{key}",
		binding.sequence,
	);
