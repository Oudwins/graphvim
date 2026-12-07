import type { SnapshotPr } from "@graphvim/protocol";
import type { Storage, UiState } from "@graphvim/review";

type Generation = Pick<SnapshotPr, "key" | "generation">;

// Every generation of a PR is saved under this prefix.
const prPrefix = ({ key }: Generation) =>
	`graphvim:${key.owner}/${key.repo}#${key.number}@`;

// Saved state is per generation: a PR built again from nothing numbers its
// hunks from h1 again, so marks saved by hunk id under an earlier
// generation would name other code.
export const storageKey = (pr: Generation) => prPrefix(pr) + pr.generation;

// Reads what was saved under `key`; anything unreadable counts as nothing.
export const parseState = (text: string | null): Partial<UiState> => {
	if (!text) return {};
	try {
		const value = JSON.parse(text);
		return value && typeof value === "object" && !Array.isArray(value)
			? value
			: {};
	} catch {
		return {};
	}
};

// The UI state of one PR as one JSON object under one key. Other tabs on
// the same PR write the same key, so every read and write starts from what is
// stored now, and a write changes only its own name. A write keeps what
// another tab wrote before it; localStorage has no atomic read-and-write, so
// two tabs writing different names at the same moment can still leave only
// one of the two. Without a usable backing store (blocked storage in a file
// page, or a write it refuses) the state lives in memory.
export function createStorage(key: string, backing = localStore()) {
	return createKeyedStorage(() => key, backing);
}

// createStorage under the key `key()` gives at each call.
function createKeyedStorage(
	key: () => string,
	backing: globalThis.Storage | null,
): Storage {
	let memory: Partial<UiState> = {};
	let memoryKey = key();
	let store = backing;
	const read = () =>
		store
			? parseState(store.getItem(key()))
			: memoryKey === key()
				? memory
				: {};
	return {
		get: (name) => read()[name],
		set: (name, value) => {
			memory = { ...read(), [name]: value };
			memoryKey = key();
			try {
				store?.setItem(memoryKey, JSON.stringify(memory));
			} catch {
				store = null;
			}
		},
		onChange: (listener) => {
			const changed = (ev: StorageEvent) => {
				if (
					store &&
					ev.storageArea === store &&
					(ev.key === key() || ev.key === null)
				)
					listener();
			};
			window.addEventListener("storage", changed);
			return () => window.removeEventListener("storage", changed);
		},
	};
}

// The UI state of one PR in the generation it has now. `follow` is given
// each document the page loads: when it is of another generation, the
// state is read and written under that one from then on, the listeners are
// told (the state they read changed), and what is saved under every other
// generation of the PR is removed, so old generations do not pile up.
export function createPrStorage(pr: Generation, backing = localStore()) {
	let key = storageKey(pr);
	const inner = createKeyedStorage(() => key, backing);
	const listeners = new Set<() => void>();
	const forget = (pr: Generation) => {
		try {
			const others: string[] = [];
			for (let i = 0; i < (backing?.length ?? 0); i++) {
				const name = backing?.key(i);
				if (name?.startsWith(prPrefix(pr)) && name !== key) others.push(name);
			}
			for (const name of others) backing?.removeItem(name);
		} catch {}
	};
	forget(pr);
	const storage: Storage = {
		...inner,
		onChange: (listener) => {
			listeners.add(listener);
			const stop = inner.onChange?.(listener);
			return () => {
				listeners.delete(listener);
				stop?.();
			};
		},
	};
	const follow = (next: Generation) => {
		if (storageKey(next) === key) return;
		key = storageKey(next);
		forget(next);
		for (const listener of listeners) listener();
	};
	return { storage, follow };
}

// localStorage, unless the browser refuses it.
const localStore = (): globalThis.Storage | null => {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
};
