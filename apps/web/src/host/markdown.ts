// Markdown for an uploaded image, as github.com inserts it.
export const imageMarkdown = (name: string, url: string) =>
	`![${name.replace(/[[\]\\]/g, "\\$&")}](${url})`;
