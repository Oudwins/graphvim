import type { InterfacesNode, InterfacesTypeRef } from "@graphvim/protocol";
import { For, Show } from "@solidjs/web";
import { createEffect, createMemo } from "solid-js";
import { Foldable } from "../code/Foldable.tsx";
import { useReview } from "../context.ts";
import { isEscaped } from "../path.ts";
import { NodeGraph } from "./diagram.tsx";
import {
	fieldPath,
	huge,
	inlineValue,
	relevant,
	type TypeDefinition,
	typeFields,
} from "./logic.ts";
import type { BlockProps } from "./types.ts";

// The graph of the PR's contracts, and the inspector that shows the types a
// contract references: gd on a contract opens it with the cursor inside, a
// type name or the card's Types button opens it beside the page, gp pins it
// so it follows the cursor from contract to contract, gq closes it.
export function InterfacesView(props: BlockProps<"interfaces">) {
	const review = useReview();
	const registry = createMemo(
		() => new Map(props.block.types.map((type) => [type.id, type])),
	);
	const node = createMemo(() => {
		const target = review.inspected();
		return target?.block === props.id
			? props.block.nodes.find((node) => node.id === target.node)
			: undefined;
	});
	return (
		<div class="gv-interfaces">
			<NodeGraph block={props.block} id={props.id} />
			<Show when={node()} keyed>
				{(node) => (
					<Inspector id={props.id} node={node} registry={registry()} />
				)}
			</Show>
		</div>
	);
}

type Registry = ReadonlyMap<string, TypeDefinition>;

function Inspector(props: {
	id: string;
	node: InterfacesNode;
	registry: Registry;
}) {
	const review = useReview();
	const key = (typeId: string) =>
		`${props.id}/types/${props.node.id}/${typeId}`;
	let body: HTMLDivElement | undefined;

	const foldAll = (selector: string, folded: boolean) => {
		for (const el of body?.querySelectorAll(selector) ?? []) {
			const fold = el.getAttribute("data-fold");
			if (fold) review.setFolded(fold, folded);
		}
	};

	// A type picked by name opens and comes into view.
	createEffect(
		() => review.inspected()?.type,
		(type) => {
			if (!type) return;
			review.setFolded(key(type), false);
			requestAnimationFrame(() =>
				[...(body?.querySelectorAll("[data-type-def]") ?? [])]
					.find((el) => el.getAttribute("data-type-def") === type)
					?.scrollIntoView({ block: "nearest" }),
			);
		},
	);

	return (
		<aside class="gv-inspector" data-inspector={props.id}>
			<header class="gv-inspector-head">
				<span class="gv-inspector-title">{props.node.label}</span>
				<button type="button" onClick={() => foldAll("[data-fold]", false)}>
					Expand all
				</button>
				<button type="button" onClick={() => foldAll(".gv-type-branch", true)}>
					Collapse
				</button>
				<button
					type="button"
					onClick={() => review.setPinned(!review.pinned())}
				>
					{review.pinned() ? "Unpin" : "Pin"}
				</button>
				<button
					type="button"
					class="gv-inspector-close"
					onClick={() => review.closeInspector()}
				>
					Close
				</button>
			</header>
			<div
				class="gv-inspector-body"
				ref={(el) => {
					body = el;
				}}
			>
				<Show
					when={props.node.types.length > 0}
					fallback={<p class="gv-type-hint">No referenced types</p>}
				>
					<For each={props.node.types}>
						{(ref) => (
							<Show
								when={props.registry.get(ref.id)}
								fallback={
									<div class="gv-problem" data-vim-stop="problem">
										Unknown type {ref.id}
									</div>
								}
							>
								{(definition) => (
									<Definition
										id={key(ref.id)}
										definition={definition()}
										reference={ref}
										registry={props.registry}
									/>
								)}
							</Show>
						)}
					</For>
				</Show>
			</div>
		</aside>
	);
}

// Where a definition is, linked to the file on GitHub when there is a commit
// to link to and the path is the file's real name.
function SourceLink(props: { definition: TypeDefinition }) {
	const review = useReview();
	const href = () => {
		const { pr } = review.host.snapshot();
		const { path, line, side } = props.definition.source;
		// GitHub's diff is against the merge base, which a PR built from GitHub
		// without a checkout does not have; the base branch's current commit
		// may have moved past it, so a base side without one is not linked.
		const oid = side === "base" ? pr.mergeBaseOid : pr.headOid;
		if (!oid || isEscaped(path)) return undefined;
		const file = path.split("/").map(encodeURIComponent).join("/");
		return `https://github.com/${pr.owner}/${pr.repo}/blob/${oid}/${file}#L${line}`;
	};
	const text = () =>
		`${props.definition.source.path}:${props.definition.source.line}`;
	return (
		<Show when={href()} fallback={<span class="gv-type-source">{text()}</span>}>
			{(href) => (
				<a
					class="gv-type-source"
					href={href()}
					target="_blank"
					rel="noreferrer"
				>
					{text()}
				</a>
			)}
		</Show>
	);
}

// One referenced definition: an alias's value (before and after when it
// changed), or its fields as a tree.
function Definition(props: {
	id: string;
	definition: TypeDefinition;
	reference: InterfacesTypeRef;
	registry: Registry;
}) {
	const previousType = () => {
		const before = props.definition.previous?.type;
		return before !== undefined && before !== props.definition.type
			? before
			: undefined;
	};
	return (
		<Foldable
			id={props.id}
			folded={huge(props.definition)}
			class="gv-type-definition"
			head={
				<div
					class="gv-type-definition-head"
					data-vim-stop="block-head"
					data-vim-group="block"
					data-vim-key={`${props.id}:head`}
					data-type-def={props.definition.id}
				>
					{props.definition.name}
					<SourceLink definition={props.definition} />
				</div>
			}
		>
			<Show
				when={props.definition.type}
				fallback={
					<div class="gv-type-fields">
						<Fields
							id={props.id}
							definition={props.definition}
							expanded={props.reference.expanded}
							path=""
							ancestors={[props.definition.id]}
							registry={props.registry}
						/>
					</div>
				}
			>
				{(type) => (
					<div class="gv-type-alias">
						<Show when={previousType()}>
							{(before) => (
								<div
									class="gv-sig del"
									data-vim-stop="text"
									data-vim-key={`${props.id}:before`}
								>
									{before()}
								</div>
							)}
						</Show>
						<div
							class={["gv-type-value", { "gv-sig add": !!previousType() }]}
							data-vim-stop="text"
							data-vim-key={`${props.id}:type`}
						>
							{type()}
						</div>
					</div>
				)}
			</Show>
		</Foldable>
	);
}

const changeClass = {
	added: "gv-sig add",
	modified: "gv-sig add",
	removed: "gv-sig del",
	unchanged: "",
};

// A definition's fields. A field whose type has fields of its own opens
// into them; branches the contract marks relevant start open, a type met
// again further up stops at a recursive reference.
function Fields(props: {
	id: string;
	definition: TypeDefinition;
	expanded: readonly string[];
	path: string;
	ancestors: readonly string[];
	registry: Registry;
}) {
	return (
		<For each={typeFields(props.definition)}>
			{(row) => {
				const path = fieldPath(props.path, row.field);
				const key = `${props.id}/${path}`;
				const dependency = row.field.ref
					? props.registry.get(row.field.ref)
					: undefined;
				const value =
					dependency && row.field.type === dependency.name
						? inlineValue(dependency, false)
						: undefined;
				const opens =
					dependency !== undefined &&
					dependency.fields.length > 0 &&
					row.change !== "removed";
				const head = (
					<div
						class={["gv-type-field", changeClass[row.change]]}
						data-vim-stop="text"
						data-vim-key={key}
					>
						<span class="gv-type-field-name">{row.field.name}: </span>
						<span class="gv-type-value">{row.field.type}</span>
						<Show when={value}>
							<span class="gv-type-inline"> = {value}</span>
						</Show>
						<Show when={opens}>
							<span class="gv-type-count">
								{dependency?.fields.length} fields
							</span>
						</Show>
					</div>
				);
				const prior = (
					<Show when={row.previous}>
						{(previous) => (
							<div
								class="gv-type-field gv-sig del"
								data-vim-stop="text"
								data-vim-key={`${key}:before`}
							>
								{previous().name}: {previous().type}
							</div>
						)}
					</Show>
				);
				if (!dependency || !opens)
					return (
						<>
							{prior}
							{head}
						</>
					);
				if (props.ancestors.includes(dependency.id))
					return (
						<>
							{prior}
							{head}
							<div
								class="gv-type-recursive"
								data-vim-stop="text"
								data-vim-key={`${key}:recursive`}
							>
								Recursive reference · <SourceLink definition={dependency} />
							</div>
						</>
					);
				const open = relevant(props.expanded, path);
				return (
					<>
						{prior}
						<Foldable
							id={key}
							folded={!open}
							class={open ? "gv-type-branch is-relevant" : "gv-type-branch"}
							head={head}
						>
							<Fields
								id={props.id}
								definition={dependency}
								expanded={props.expanded}
								path={path}
								ancestors={[...props.ancestors, dependency.id]}
								registry={props.registry}
							/>
						</Foldable>
					</>
				);
			}}
		</For>
	);
}
