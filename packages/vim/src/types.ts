export type Mode = "normal" | "visual" | "prompt" | "insert";

export type Stop = {
	readonly el: HTMLElement | SVGElement;
	readonly kind: string;
	readonly groups: ReadonlySet<string>;
	readonly key: string | null;
	readonly pos: { x: number; y: number } | null;
	readonly index: number;
};

type Predicate = (stop: Stop) => boolean;

export type Target = string | Predicate;

export type CommandContext = {
	readonly engine: Engine;
	readonly stop: Stop | null;
	readonly count: number;
	readonly args: readonly string[];
	readonly selection: readonly Stop[];
};

export type Command = (ctx: CommandContext) => void;

export type BindingMode = Mode | "any";

export type Binding = {
	readonly sequence: string;
	readonly command: string;
	readonly args?: readonly string[];
	readonly mode?: BindingMode | readonly BindingMode[];
	readonly when?: Predicate;
	readonly group?: string;
	readonly description?: string;
};

export type Search = {
	readonly pattern: string;
	readonly direction: 1 | -1;
};

type PersistenceAdapter = {
	readCursor(scope: string): string | null;
	writeCursor(scope: string, key: string): void;
};

export type EngineOptions = {
	readonly root: HTMLElement;
	readonly bindings?: readonly Binding[];
	readonly commands?: Readonly<Record<string, Command>>;
	readonly exCommands?: Readonly<Record<string, Command>>;
	readonly persistence?: PersistenceAdapter;
	readonly isVisible?: (el: HTMLElement | SVGElement) => boolean;
	readonly onFlash?: (text: string) => void;
	readonly promptHandler?: PromptHandler;
	readonly keyTarget?: Window | HTMLElement;
};

// What a caller can add to a prompt: a live view of the line, its own Tab
// completion, and a word when the line closes without Enter.
export type PromptHooks = {
	// Every change of the line (typed, or set by Tab), after the prefix.
	readonly input?: (value: string) => void;
	// Tab (1) or Shift-Tab (-1): the line to show instead.
	readonly complete?: (value: string, dir: 1 | -1) => string;
	// ArrowDown or Ctrl-n (1), ArrowUp or Ctrl-p (-1): a move through a list
	// the caller shows; without it the keys are the input's.
	readonly move?: (dir: 1 | -1) => void;
	// Escape, Backspace on an empty line, or leaving the line.
	readonly cancel?: () => void;
};

export type PromptHandler = {
	open(
		prefix: string,
		initial: string,
		onSubmit: (value: string) => void,
		onCancel: () => void,
		hooks?: PromptHooks,
	): void;
	close(): void;
};

export type EngineEvent =
	| "mode"
	| "cursor"
	| "keys"
	| "search"
	| "selection"
	| "message"
	| "stops"
	| "prompt";

export type Engine = {
	readonly root: HTMLElement;

	mode(): Mode;
	cursor(): Stop | null;
	pending(): string;
	count(): string;
	search(): Search | null;
	selection(): readonly Stop[];
	message(): string;
	scope(): string;
	visualAnchor(): Stop | null;

	mount(): void;
	unmount(): void;

	defineCommand(id: string, handler: Command): () => void;
	bind(binding: Binding): () => void;
	defineExCommand(name: string, handler: Command): () => void;
	keymap(): readonly Binding[];

	execute(
		id: string,
		opts?: { count?: number; args?: readonly string[] },
	): void;
	runLine(line: string): void;
	// Completes the ex command name a line starts with, as far as the
	// matching names agree; a unique match gets a space after it.
	completeLine(line: string): string;
	dispatchKey(ev: KeyboardEvent): boolean;

	setCursor(
		stop: Stop | HTMLElement | SVGElement | null,
		opts?: { scroll?: boolean; pushJump?: boolean },
	): void;
	rebuild(): void;
	// Marks the stops as changed without reading them again: the next motion
	// or read of the stops does, so a burst of changes costs one read.
	invalidate(): void;

	stops(): readonly Stop[];
	findStop(
		from: Stop | null,
		dir: 1 | -1,
		target: Predicate,
		n?: number,
	): Stop | null;
	nearestStop(from: Stop, dx: number, dy: number): Stop | null;

	setScope(scope: string): void;
	restoreCursor(): void;

	openPrompt(
		prefix: string,
		onSubmit: (value: string) => void,
		initial?: string,
		hooks?: PromptHooks,
	): void;
	closePrompt(): void;

	startSearch(direction: 1 | -1): void;
	repeatSearch(direction: 1 | -1): void;

	toggleVisual(): void;
	clearVisual(): void;
	jumpPush(stop?: Stop | null): void;
	jumpBack(): void;

	flash(text: string): void;

	setPromptHandler(handler: PromptHandler | null): void;

	on(event: EngineEvent, cb: () => void): () => void;
};
