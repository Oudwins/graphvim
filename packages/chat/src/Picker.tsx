import type { ChatModel } from "@graphvim/protocol";
import { For, Show } from "@solidjs/web";
import { createEffect, createMemo, createSignal } from "solid-js";
import type { ChatHost } from "./host.ts";
import { busy } from "./reducer.ts";

const label = (choice: ChatModel) => choice.name || choice.id;
const selected = (choices: ChatModel[] | undefined, id?: string) =>
	choices?.find((choice) => choice.id === id)?.name || id;

function Provider(props: { name: string }) {
	return (
		<span class="gv-provider" data-provider={props.name} aria-hidden="true">
			{props.name.slice(0, 2).toUpperCase()}
		</span>
	);
}
const key = "graphvim.favoriteModels";
function favorites() {
	try {
		const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
		if (Array.isArray(saved)) return new Set<string>(saved);
	} catch {
		// Storage can be unavailable.
	}
	return new Set<string>();
}

// Only the active session knows its catalog. A different provider starts
// a new session with the conversation so far, between turns.
export function Picker(props: { host: ChatHost; focusComposer: () => void }) {
	const chat = () => props.host.view().chat;
	const [open, setOpen] = createSignal(false);
	const [saving, setSaving] = createSignal(false);
	const [error, setError] = createSignal("");
	const [query, setQuery] = createSignal("");
	const [stars, setStars] = createSignal(favorites());
	const [onlyStars, setOnlyStars] = createSignal(false);
	const [index, setIndex] = createSignal(-1);
	let root: HTMLDivElement | undefined;
	let input: HTMLInputElement | undefined;
	const name = () =>
		selected(chat().models, chat().model) || chat().harness || "Choose model";
	const effort = () => selected(chat().levels, chat().reasoning);
	const starKey = (id: string) => JSON.stringify([chat().harness, id]);
	const starred = (id: string) => stars().has(starKey(id));
	const toggle = (id: string) => {
		const next = new Set(stars());
		if (!next.delete(starKey(id))) next.add(starKey(id));
		setStars(next);
		setIndex(-1);
		try {
			localStorage.setItem(key, JSON.stringify([...next]));
		} catch {
			// Keep this tab's favorites without browser storage.
		}
	};
	const matches = createMemo(() => {
		const q = query().trim().toLowerCase();
		return (chat().models ?? []).filter(
			(m) =>
				(!onlyStars() || starred(m.id)) &&
				`${label(m)} ${m.id}`.toLowerCase().includes(q),
		);
	});
	const filter = (value: string, favorites: boolean) => {
		setQuery(value);
		setOnlyStars(favorites);
		setIndex(-1);
		input?.focus();
	};
	const close = () => {
		setOpen(false);
		props.focusComposer();
	};
	const choose = async (harness: string, model: string, reasoning?: string) => {
		if (saving()) return;
		setError("");
		setSaving(true);
		try {
			await props.host.setAgent(harness, model, reasoning);
			await props.host.warm();
			if (reasoning) close();
			else filter("", false);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	};
	createEffect(open, (shown) => {
		if (!shown) return;
		const outside = (ev: Event) => {
			if (ev.target instanceof Node && !root?.contains(ev.target))
				setOpen(false);
		};
		document.addEventListener("pointerdown", outside);
		document.addEventListener("focusin", outside);
		return () => {
			document.removeEventListener("pointerdown", outside);
			document.removeEventListener("focusin", outside);
		};
	});
	const onKey = (ev: KeyboardEvent) => {
		ev.stopPropagation();
		if (ev.isComposing) return;
		if (ev.key === "Escape") {
			ev.preventDefault();
			return close();
		}
		if (ev.target !== input) return;
		const list = matches();
		if (!list.length) return;
		if (ev.key === "Enter") {
			ev.preventDefault();
			const item = list[Math.max(index(), 0)];
			if (item) void choose(chat().harness, item.id);
		}
		if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
			ev.preventDefault();
			const next =
				ev.key === "ArrowDown"
					? (index() + 1) % list.length
					: index() <= 0
						? list.length - 1
						: index() - 1;
			setIndex(next);
			root
				?.querySelectorAll(".gv-model-row")
				[next]?.scrollIntoView({ block: "nearest" });
		}
	};
	return (
		<div
			class="gv-chat-picker"
			ref={(el) => {
				root = el;
			}}
		>
			<button
				type="button"
				class="gv-model-trigger"
				aria-haspopup="dialog"
				aria-expanded={open() ? "true" : "false"}
				title={`${chat().harness} · ${name()}`}
				onClick={() => {
					filter("", false);
					setOpen(!open());
				}}
			>
				<Provider name={chat().harness} />
				<span>
					{name()}
					{effort() ? ` ${effort()}` : ""}
				</span>
			</button>
			<Show when={open()}>
				<div
					class="gv-model-menu"
					role="dialog"
					aria-label="Model and reasoning"
					data-vim-ignore
					onKeyDown={onKey}
				>
					<div class="gv-providers">
						<button
							type="button"
							title="Favorites for this provider"
							aria-label="Favorites"
							aria-pressed={onlyStars() ? "true" : "false"}
							onClick={() => filter("", !onlyStars())}
						>
							★
						</button>
						<For each={props.host.harnesses()}>
							{(h) => (
								<button
									type="button"
									title={h}
									aria-label={h}
									aria-pressed={
										!onlyStars() && chat().harness === h ? "true" : "false"
									}
									disabled={
										saving() ||
										(chat().harness !== h && busy(props.host.view()))
									}
									onClick={() =>
										chat().harness === h ? filter("", false) : choose(h, "")
									}
								>
									<Provider name={h} />
								</button>
							)}
						</For>
					</div>
					<div class="gv-model-column">
						<input
							type="search"
							placeholder="Search models…"
							aria-label="Search models"
							value={query()}
							ref={(el) => {
								input = el;
								queueMicrotask(() => el.focus());
							}}
							onInput={(ev) => filter(ev.currentTarget.value, onlyStars())}
						/>
						<div class="gv-model-list">
							<For
								each={matches()}
								fallback={
									<p>
										{query()
											? "No matching models"
											: onlyStars()
												? "No favorites for this provider"
												: chat().harness +
													" · " +
													(chat().model || "Provider default")}
									</p>
								}
							>
								{(m, i) => (
									<div class="gv-model-row" data-highlight={index() === i()}>
										<button
											type="button"
											class="gv-model-name"
											disabled={saving()}
											title={m.id}
											aria-pressed={chat().model === m.id ? "true" : "false"}
											onClick={() => choose(chat().harness, m.id)}
										>
											<Provider name={chat().harness} />
											<span>{label(m)}</span>
										</button>
										<button
											type="button"
											class="gv-model-star"
											aria-label={
												(starred(m.id) ? "Unstar " : "Star ") + label(m)
											}
											aria-pressed={starred(m.id) ? "true" : "false"}
											onClick={() => toggle(m.id)}
										>
											{starred(m.id) ? "★" : "☆"}
										</button>
									</div>
								)}
							</For>
						</div>
					</div>
					<Show when={chat().levels?.length}>
						<div class="gv-levels">
							<div>
								Reasoning<small>{name()}</small>
							</div>
							<For each={chat().levels}>
								{(l) => (
									<button
										type="button"
										disabled={saving()}
										aria-pressed={chat().reasoning === l.id ? "true" : "false"}
										onClick={() =>
											choose(chat().harness, chat().model ?? "", l.id)
										}
									>
										{label(l)}
									</button>
								)}
							</For>
						</div>
					</Show>
					<Show when={error()}>
						<output class="gv-chat-error">{error()}</output>
					</Show>
				</div>
			</Show>
		</div>
	);
}
