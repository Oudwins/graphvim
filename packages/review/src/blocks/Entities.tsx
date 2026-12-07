import { For, Show } from "@solidjs/web";
import { Markdown } from "../code/Markdown.tsx";
import { Badge, CodeToggle, Summary } from "./parts.tsx";
import type { BlockProps } from "./types.ts";

const fieldSigns = { added: "+", removed: "−", modified: "~", unchanged: " " };

// The data the PR stores or reshapes: a card per entity with its changed
// fields, where it is used, and the code that defines it.
export function EntitiesView(props: BlockProps<"entities">) {
	return (
		<div class="gv-entities">
			<Summary text={props.block.summary} id={props.id} />
			<For each={props.block.entities}>
				{(entity) => {
					const key = `${props.id}/${entity.name}`;
					return (
						<section class="gv-section gv-entity">
							<div
								class="gv-section-head"
								data-vim-stop="section-head"
								data-vim-group="section block"
								data-vim-key={key}
							>
								<h2>
									{entity.name} <Badge text={entity.changed} />
								</h2>
								<Show when={entity.kind}>
									<div class="gv-meta-line">{entity.kind}</div>
								</Show>
							</div>
							<Markdown text={entity.description} id={`${key}/description`} />
							<Show when={entity.fields.length > 0}>
								<div class="gv-fields">
									<For each={entity.fields}>
										{(field) => (
											<div
												class={["gv-field", field.change]}
												data-vim-stop="text"
												data-vim-key={`${key}/field:${field.name}`}
											>
												<span class="gv-sign">{fieldSigns[field.change]}</span>
												<span class="gv-field-name">{field.name}</span>
												<span class="gv-field-type">
													<Show when={field.previousType}>
														{(previous) => (
															<>
																<s>{previous()}</s> →{" "}
															</>
														)}
													</Show>
													{field.type}
												</span>
												<span class="gv-field-note">{field.note ?? ""}</span>
											</div>
										)}
									</For>
								</div>
							</Show>
							<Show when={entity.usage}>
								{(usage) => <Markdown text={usage()} id={`${key}/usage`} />}
							</Show>
							<CodeToggle id={key} refs={entity.refs} />
						</section>
					);
				}}
			</For>
		</div>
	);
}
