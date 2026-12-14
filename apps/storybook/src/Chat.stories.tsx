import { Chat } from "@graphvim/chat";
import { Review } from "@graphvim/review";
import type { Engine } from "@graphvim/vim";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { everyBlock, recipesSnapshot, table } from "./fixtures/blocks.ts";
import { createFixtureChat } from "./fixtures/chat.ts";
import { createFixtureHost, type FixtureOptions } from "./fixtures/host.ts";
import { live, noCheckout } from "./fixtures/live.ts";
import { tabbedSnapshot } from "./fixtures/snapshot.ts";

// The PR page with its agent chat, closed until gc (or gC) opens it; the
// agent is a script (fixtures/chat.ts).
function ChatPage(props: {
	options?: FixtureOptions;
	chat?: Parameters<typeof createFixtureChat>[0];
}) {
	const host = createFixtureHost(props.options);
	const chat = createFixtureChat(props.chat);
	const [engine, setEngine] = createSignal<Engine>();
	return (
		<>
			<Review
				host={host}
				onEngine={(e) => {
					setEngine(() => e);
					return () => setEngine(undefined);
				}}
			/>
			<Chat host={chat} page={host} engine={engine()} />
		</>
	);
}

const story = (props: Parameters<typeof ChatPage>[0] = {}): StoryObj => ({
	render: () => <ChatPage {...props} />,
});

const meta = { title: "Chat" } satisfies Meta;
export default meta;

// A new chat: type, Enter, and the script answers.
export const Default = story();

// The daemon could not make the PR's checkout: the panel says the agent
// has none, and why.
export const NoCheckout = story({
	options: {
		checkout: { state: "failed", head: live.headOid, error: noCheckout },
	},
});

// A chat with answers already in it: text, a tool call, blocks and a
// citation, as a reload replays them.
export const Answered = story({
	options: { snapshot: tabbedSnapshot },
	chat: {
		history: [
			{
				text: "what does this PR change?",
				items: [
					{
						id: "r1",
						kind: "tool",
						tool: "read",
						title: "Read src/server/limits.ts",
						status: "completed",
					},
					{
						id: "a1",
						kind: "text",
						text: "It replaces the plan quota with a **token bucket** per user.",
					},
					{
						id: "b1",
						kind: "blocks",
						blocks: [
							{
								id: "flow",
								type: "graph",
								nodes: [
									{
										id: "upload",
										label: "upload.post",
										changed: "modified",
										description: "The route.",
										pseudocode: [],
										refs: [],
									},
									{
										id: "take",
										label: "RateLimiter.take",
										changed: "added",
										description: "Takes a token.",
										pseudocode: [],
										refs: [],
									},
								],
								edges: [{ from: "upload", to: "take" }],
							},
						],
					},
					{
						id: "c1",
						kind: "cite",
						refs: [
							{ path: "src/server/upload.ts", side: "RIGHT", lines: [20, 20] },
						],
					},
				],
			},
		],
	},
});

// An answer with a markdown table (its # column right-aligned) whose short
// columns must not break mid-word.
export const Table = story({
	chat: {
		history: [
			{
				text: "what does the checklist check?",
				items: [
					{
						id: "a1",
						kind: "text",
						text: [
							"| # | Item | Kind | Pass when |",
							"|--:|---|---|---|",
							"| 1 | **Platform and category are set** | auto | `platform` is set to a non-default option and `category` is set |",
							"| 2 | **At least one CTA added** | auto | `ctas.length >= 1` |",
							"| 3 | **SEO links applied** | auto | `publishChecklist.seoLinksRunAt` is set (the Apply SEO Links tool has run) |",
							'| 4 | **I ran this article through the Ask Growth copy bot** | confirm | `publishChecklist.copyBot === true` (hinted: "Ask in #ask-growth and tick once the bot replies.") |',
							"",
							'The list is complete when every item\'s `status !== "fail"`.',
						].join("\n"),
					},
				],
			},
		],
	},
});

// One answer holding every kind of item the agent can send: reasoning, a
// plan, tool calls in each status, text, blocks and a citation.
export const EveryItem = story({
	options: { snapshot: tabbedSnapshot },
	chat: {
		history: [
			{
				text: "show me everything you can render",
				items: [
					{
						id: "think",
						kind: "reasoning",
						text: "The user wants every item kind. Start with a plan.",
					},
					{
						id: "plan",
						kind: "plan",
						steps: [
							{ content: "Read the limiter", status: "completed" },
							{ content: "Check the tests", status: "in_progress" },
							{ content: "Summarise the risks", status: "pending" },
						],
					},
					{
						id: "read",
						kind: "tool",
						tool: "read",
						title: "Read src/server/limits.ts",
						status: "completed",
						input: '{"path":"src/server/limits.ts"}',
						output: "export class RateLimiter { ... }",
					},
					{
						id: "grep",
						kind: "tool",
						tool: "mcp__github__search_code",
						title: "",
						status: "failed",
						output: "rate limited",
					},
					{
						id: "test",
						kind: "tool",
						tool: "bash",
						title: "pnpm test limits",
						status: "in_progress",
					},
					{
						id: "text",
						kind: "text",
						text: "It replaces the plan quota with a **token bucket** per user; see `RateLimiter.take`.",
					},
					{ id: "blocks", kind: "blocks", blocks: [table] },
					{
						id: "cite",
						kind: "cite",
						refs: [
							{ path: "src/server/upload.ts", side: "RIGHT", lines: [20, 20] },
							{
								path: "src/server/limits.ts",
								side: "RIGHT",
								lines: [3, 12],
							},
						],
					},
				],
			},
		],
	},
});

// Every block type as the chat panel renders it, at its width.
export const EveryBlock = story({
	options: { snapshot: tabbedSnapshot },
	chat: {
		history: [
			{
				text: "show me every block",
				items: [{ id: "blocks", kind: "blocks", blocks: everyBlock }],
			},
		],
	},
});

// A chat many screens tall, to scroll.
export const Long = story({
	chat: {
		history: Array.from({ length: 30 }, (_, i) => ({
			text: `question ${i + 1}`,
			items: [{ id: `a${i}`, kind: "text", text: `Answer ${i + 1}.` }],
		})),
	},
});

// The chat over every recipe tab, a graph among them, for what the page
// tells the agent it shows.
export const Recipes = story({ options: { snapshot: recipesSnapshot } });
