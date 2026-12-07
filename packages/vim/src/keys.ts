const modOrder = ["Ctrl", "Alt", "Shift", "Meta"] as const;

const printables: Record<string, string> = {
	" ": "Space",
};

export function keyFromEvent(ev: KeyboardEvent): string {
	const key = printables[ev.key] ?? ev.key;
	const mods: string[] = [];
	if (ev.ctrlKey) mods.push("Ctrl");
	if (ev.altKey) mods.push("Alt");
	// Shift is only a modifier when combined with non-printable keys; for
	// printables the key value already encodes the shift ("A" vs "a").
	if (ev.shiftKey && key.length > 1) mods.push("Shift");
	if (ev.metaKey) mods.push("Meta");
	return mods.length ? `${mods.join("-")}-${key}` : key;
}

export function isModifier(ev: KeyboardEvent): boolean {
	return (
		ev.key === "Shift" ||
		ev.key === "Control" ||
		ev.key === "Alt" ||
		ev.key === "Meta"
	);
}

const alnum = /[a-zA-Z0-9]/;
const upper = /[A-Z]/;
const lower = /[a-z]/;

// Splits a binding sequence ("gg", "Ctrl-o", "zz", "Ctrl-d") into its key
// tokens. A token is either a single printable char, a named key
// (ArrowDown, Enter, Escape, Space), or a dash-joined set with modifiers and
// one trailing key ("Ctrl-o", "Ctrl-Shift-ArrowDown").
export function parseSequence(sequence: string): string[] {
	const tokens: string[] = [];
	let i = 0;
	while (i < sequence.length) {
		let end = i;
		let mods = 0;
		while (true) {
			const dash = sequence.indexOf("-", end);
			if (dash === -1) break;
			const candidate = sequence.slice(end, dash);
			if (!(modOrder as readonly string[]).includes(candidate)) break;
			mods++;
			end = dash + 1;
		}
		if (mods > 0) {
			let j = end;
			const first = sequence.charAt(j);
			j++;
			if (upper.test(first)) {
				while (j < sequence.length && alnum.test(sequence.charAt(j))) j++;
			}
			tokens.push(sequence.slice(i, j));
			i = j;
		} else if (
			upper.test(sequence.charAt(i)) &&
			lower.test(sequence.charAt(i + 1))
		) {
			let j = i + 1;
			while (j < sequence.length && alnum.test(sequence.charAt(j))) j++;
			tokens.push(sequence.slice(i, j));
			i = j;
		} else {
			tokens.push(sequence.charAt(i));
			i++;
		}
	}
	return tokens;
}

export function isPrintableDigit(token: string): boolean {
	return token.length === 1 && token >= "0" && token <= "9";
}
