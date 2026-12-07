import type {
	FindingsItem,
	HighlightsItem,
	InterfacesField,
	InterfacesTypeDefinition,
} from "@graphvim/protocol";

// Highlights sections, in the order the page shows them.
const concernLabels = {
	outside: "Outside the feature",
	endpoints: "Endpoints",
	data: "Data and DB",
	security: "Security",
	performance: "Performance",
} satisfies Record<HighlightsItem["concern"], string>;

// Every concern with its items (and their index in the block, which keys
// them), empty concerns included.
export const byConcern = (items: readonly HighlightsItem[]) =>
	Object.entries(concernLabels).map(([concern, label]) => ({
		concern,
		label,
		items: items.flatMap((item, index) =>
			item.concern === concern ? [{ item, index }] : [],
		),
	}));

const severityRank = { high: 0, medium: 1, low: 2 };

// Labels for the code-smell kinds the findings guide names; other kinds show
// as written.
export const kindLabels: Record<string, string> = {
	"try-catch": "try / catch",
	"loose-types": "Loose types",
	"tiny-functions": "Tiny functions",
	"data-mapping": "Data mapping",
	"client-fetching": "Client-side data fetching",
	"async-waterfall": "Async waterfalls",
	other: "Other",
};

// Findings grouped by kind, most severe first: items by severity (stable),
// groups by their most severe item.
export function findingGroups(items: readonly FindingsItem[]) {
	const sorted = items
		.map((item, index) => ({ item, index }))
		.sort(
			(a, b) => severityRank[a.item.severity] - severityRank[b.item.severity],
		);
	const groups = new Map<string, typeof sorted>();
	for (const entry of sorted) {
		const kind = entry.item.kind ?? "";
		groups.set(kind, [...(groups.get(kind) ?? []), entry]);
	}
	return [...groups].map(([kind, items]) => ({ kind, items }));
}

// Runs of ids that share a path, in first-appearance order of the path.
export function byPath(
	ids: readonly string[],
	pathOf: (id: string) => string | undefined,
) {
	const groups = new Map<string, string[]>();
	for (const id of ids) {
		const path = pathOf(id) ?? "";
		groups.set(path, [...(groups.get(path) ?? []), id]);
	}
	return [...groups].map(([path, ids]) => ({ path, ids }));
}

// ------------------------------------------------------------ signatures

export type TypeDefinition = InterfacesTypeDefinition;

// A short one-line alias shows its value beside its name; object types never
// do. `before` reads the definition's previous shape, for removed lines.
export function inlineValue(definition: TypeDefinition, before: boolean) {
	const value = (
		before && definition.previous ? definition.previous : definition
	).type;
	return definition.inline &&
		value &&
		!value.includes("\n") &&
		value.length <= 72
		? value
		: undefined;
}

const escapeRegExp = (text: string) =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A declaration's own name (`type Foo =`) is not a reference to explain.
const declares = (before: string) =>
	/\b(?:type|interface|class)\s+$/.test(before);

// The names of `definitions` as they occur in `text`, outside declarations.
export function typeMentions(
	text: string,
	definitions: readonly TypeDefinition[],
	before = "",
) {
	if (!definitions.length) return [];
	const pattern = new RegExp(
		`\\b(${definitions.map((d) => escapeRegExp(d.name)).join("|")})\\b`,
		"g",
	);
	return [...text.matchAll(pattern)].flatMap((match) => {
		const definition = definitions.find((d) => d.name === match[0]);
		return definition && !declares(before + text.slice(0, match.index))
			? [{ at: match.index, definition }]
			: [];
	});
}

// The line as a card shows it, short alias values included, so the layout
// sizes the card for what is drawn.
export function withAliasValues(
	text: string,
	definitions: readonly TypeDefinition[],
	before: boolean,
) {
	let out = "";
	let from = 0;
	for (const { at, definition } of typeMentions(text, definitions)) {
		const value = inlineValue(definition, before);
		if (!value) continue;
		const end = at + definition.name.length;
		out += `${text.slice(from, end)} = ${value}`;
		from = end;
	}
	return out + text.slice(from);
}

// The lines a card of `room` lines shows; one more than fits ends the card
// with a line saying how many are left out.
export function cardLines<T>(lines: readonly T[], room: number) {
	const shown =
		lines.length > room ? lines.slice(0, Math.max(0, room - 1)) : lines;
	return { shown, hidden: lines.length - shown.length };
}

// ------------------------------------------------------------ type trees

// A definition's fields with the removed ones after them, each with what
// changed since `previous`.
export function typeFields(definition: TypeDefinition) {
	const before = definition.previous?.fields ?? [];
	const current = definition.fields;
	const removed = before.filter(
		(field) => !current.some((next) => next.name === field.name),
	);
	return [
		...current.map((field) => {
			const previous = before.find((old) => old.name === field.name);
			return {
				field,
				previous:
					definition.previous && previous?.type !== field.type
						? previous
						: undefined,
				change: !definition.previous
					? "unchanged"
					: !previous
						? "added"
						: previous.type !== field.type
							? "modified"
							: "unchanged",
			} as const;
		}),
		...removed.map(
			(field) => ({ field, previous: undefined, change: "removed" }) as const,
		),
	];
}

// A field's dotted path in the tree, without the optional mark.
export const fieldPath = (parent: string, field: InterfacesField) =>
	[parent, field.name.replace(/\?$/, "")].filter(Boolean).join(".");

// Whether a branch starts open: it, or something under it, is listed in the
// contract's `expanded`.
export const relevant = (expanded: readonly string[], path: string) =>
	expanded.some((branch) => branch === path || branch.startsWith(`${path}.`));

// A huge union (every icon name, say) starts folded so it doesn't bury the
// rest.
export const huge = (definition: TypeDefinition) =>
	(definition.type?.length ?? 0) > 400;
