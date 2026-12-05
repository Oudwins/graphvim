import type { InboxPR, Person } from "@graphvim/protocol";

// Words for the enum terms that are not a prefix of the state's name.
const ALIASES: Record<string, string> = { failing: "failed" };

// Whether a value of an enum term (ci:, doc:, merge:) names the state: any
// prefix of it, so ci:fail, ci:pass and merge:con work too.
const names = (state: string, value: string) =>
	state.startsWith(ALIASES[value] ?? value);

// Whether `pr` passes the filter: every word must match. A word is
// repo:<text> (in owner/repo), @<login> or author:<login> (in the author's
// login, me for you), is:draft, is:new, is:woke, ci:<state>, doc:<state>,
// merge:<state>, or else text in the repository, number, title or author.
// Case does not matter.
export function matches(pr: InboxPR, filter: string, viewer: Person) {
	const author = (value: string) =>
		value === "me"
			? pr.author.login === viewer.login
			: pr.author.login.toLowerCase().includes(value);
	const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
	const hay =
		`${pr.owner}/${pr.repo}#${pr.number} ${pr.title} ${pr.author.login}`.toLowerCase();
	return words.every((word) => {
		if (word.startsWith("@")) return author(word.slice(1));
		const colon = word.indexOf(":");
		if (colon < 0) return hay.includes(word);
		const value = word.slice(colon + 1);
		switch (word.slice(0, colon)) {
			case "repo":
				return `${pr.owner}/${pr.repo}`.toLowerCase().includes(value);
			case "author":
			case "by":
				return author(value);
			case "ci":
				return names(pr.ci, value);
			case "doc":
				return names(pr.doc, value);
			case "merge":
				return names(pr.merge, value);
			case "is":
				return value === "draft"
					? pr.isDraft
					: value === "new"
						? pr.new
						: value === "woke"
							? pr.woke !== null
							: false;
		}
		return hay.includes(word);
	});
}
