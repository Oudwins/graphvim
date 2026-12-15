import type { ChatModel, ChatState } from "@graphvim/protocol";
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
// How long a choice the daemon took waits for the chat to show it, shown
// meanwhile as chosen; then the picker shows what the chat has.
const CONFIRM_TIMEOUT = 10_000;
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
export function Picker(props: {
	host: ChatHost;
	focusComposer: () => void;
	// Says why a choice did not take.
	onError: (message: string) => void;
}) {
	const chat = () => props.host.view().chat;
	// The agent shown: the one just chosen until the chat has it, then the
	// chat's; refused or not taken in time, the chat's again. A plain
	// signal, not an action, so waiting on the chat holds up nothing.
	// A choice keeps the chat as it was when made: only a later chat confirms
	// it (one chosen back before the first came is the chat's already).
	type Choice = {
		harness: string;
		model?: string;
		reasoning?: string;
		from?: ChatState;
	};
	const [chosen, setChosen] = createSignal<Choice>();
	const agent = (): Choice =>
		chosen() ?? {
			harness: chat().harness,
			model: chat().model,
			reasoning: chat().reasoning,
		};
	// No model: the harness's own config picks it.
	const took = (want: Choice) =>
		chat() !== want.from &&
		chat().harness === want.harness &&
		(!want.model || chat().model === want.model) &&
		(!want.reasoning || chat().reasoning === want.reasoning);
	createEffect(
		() => {
			const want = chosen();
			return want && took(want) ? want : undefined;
		},
		(taken) => {
			if (taken) drop(taken);
		},
	);
	const drop = (choice: Choice) =>
		setChosen((current) => (current === choice ? undefined : current));
	// The chat's models are the active harness's and its levels the active
	// model's: none show for one just chosen until the chat has it.
	const models = () =>
		agent().harness === chat().harness ? (chat().models ?? []) : [];
	const levels = () =>
		agent().harness === chat().harness && agent().model === chat().model
			? chat().levels
			: undefined;
	const [open, setOpen] = createSignal(false);
	const [query, setQuery] = createSignal("");
	const [stars, setStars] = createSignal(favorites());
	const [onlyStars, setOnlyStars] = createSignal(false);
	const [index, setIndex] = createSignal(-1);
	let root: HTMLDivElement | undefined;
	let input: HTMLInputElement | undefined;
	const name = () =>
		selected(models(), agent().model) || agent().harness || "Choose model";
	const effort = () => selected(levels(), agent().reasoning);
	const starKey = (id: string) => JSON.stringify([agent().harness, id]);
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
		return models().filter(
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
	const choose = (harness: string, model: string, reasoning?: string) => {
		if (reasoning) close();
		else filter("", false);
		const choice = { harness, model, reasoning, from: chat() };
		setChosen(choice);
		const timer = setTimeout(() => drop(choice), CONFIRM_TIMEOUT);
		const report = (err: unknown) =>
			props.onError(err instanceof Error ? err.message : String(err));
		props.host.setAgent(harness, model, reasoning).then(
			() => props.host.warm().catch(report),
			(err: unknown) => {
				clearTimeout(timer);
				drop(choice);
				report(err);
			},
		);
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
			if (item) choose(agent().harness, item.id);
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
				title={`${agent().harness} · ${name()}`}
				onClick={() => {
					filter("", false);
					setOpen(!open());
				}}
			>
				<Provider name={agent().harness} />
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
										!onlyStars() && agent().harness === h ? "true" : "false"
									}
									disabled={agent().harness !== h && busy(props.host.view())}
									onClick={() =>
										agent().harness === h ? filter("", false) : choose(h, "")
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
												: agent().harness +
													" · " +
													(agent().model || "Provider default")}
									</p>
								}
							>
								{(m, i) => (
									<div class="gv-model-row" data-highlight={index() === i()}>
										<button
											type="button"
											class="gv-model-name"
											title={m.id}
											aria-pressed={agent().model === m.id ? "true" : "false"}
											onClick={() => choose(agent().harness, m.id)}
										>
											<Provider name={agent().harness} />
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
					<Show when={levels()?.length}>
						<div class="gv-levels">
							<div>
								Reasoning<small>{name()}</small>
							</div>
							<For each={levels()}>
								{(l) => (
									<button
										type="button"
										aria-pressed={agent().reasoning === l.id ? "true" : "false"}
										onClick={() =>
											choose(agent().harness, agent().model ?? "", l.id)
										}
									>
										{label(l)}
									</button>
								)}
							</For>
						</div>
					</Show>
				</div>
			</Show>
		</div>
	);
}
