import type { EngineInputs, EngineMethod } from "./types";

const parts: {
	[M in EngineMethod]: (args: EngineInputs[M]) => readonly unknown[];
} = {
	markdown: (a) => [a.text],
	highlight: (a) => [a.path, a.text],
	layout: (a) => [a],
	signature: (a) => [a.path, a.signature, a.previous ?? ""],
};

// The whole input of a call as one string: equal strings mean equal inputs.
// The parts are written as a JSON list, so no part's content can run into
// the next one.
export function input<M extends EngineMethod>(
	method: M,
	args: EngineInputs[M],
) {
	return JSON.stringify(parts[method](args));
}

// A 53-bit hash (cyrb53): two 32-bit lanes multiplied per character, then
// mixed into each other.
function hash53(s: string, seed: number) {
	let h1 = 0xdeadbeef ^ seed;
	let h2 = 0x41c6ce57 ^ seed;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 2654435761);
		h2 = Math.imul(h2 ^ c, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
	h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
	h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

// The compact key of a result in an exported file's table. Two passes with
// different seeds give 106 bits, and the input's length is part of the key,
// so two inputs sharing a key is not a practical event. It is computed
// synchronously in plain JS: `crypto.subtle` is async and needs a secure
// context, and the exported file opens from `file://`.
export function key<M extends EngineMethod>(method: M, args: EngineInputs[M]) {
	const s = input(method, args);
	return `${s.length.toString(36)}.${hash53(s, 1).toString(36)}.${hash53(s, 2).toString(36)}`;
}
