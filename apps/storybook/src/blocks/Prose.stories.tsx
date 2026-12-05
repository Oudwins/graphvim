import type { Meta } from "storybook-solidjs-vite";
import { blockStory } from "../story.tsx";

const meta = { title: "blocks/Prose" } satisfies Meta;
export default meta;

export const Default = blockStory([
	{
		id: "prose",
		type: "prose",
		markdown: `## Why

Uploads were limited by a **plan quota**; now each user gets a token bucket in \`RateLimiter\`.

1. \`POST /files\` answers \`429\` with \`Retry-After\`.
2. \`DELETE /files/:id\` refunds a token.

\`\`\`ts
const wait = limiter.take(user.id);
\`\`\`

> Raw <b>HTML</b> is escaped, and [unsafe links](javascript:alert(1)) lose their target. [Safe ones](https://example.com) open in a new tab.`,
	},
]);
