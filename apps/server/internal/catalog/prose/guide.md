# prose

One short markdown section: a paragraph or a few. Use it for the top of a tab
("what the PR does and why"), a lead-in to a group of other blocks, or any
plain writing that has no stronger block type.

```json
{ "type": "prose", "markdown": "This PR moves webhook delivery off the request path." }
```

- `markdown` (required): GitHub-flavoured markdown. Put paths, symbols, routes and flags in backticks. Write for a reviewer who has not seen the PR: concrete, plain, present tense, no filler. Every claim must come from the PR, its code or its linked issues; say so when something is inferred. An image or video shows with `![alt](url)`: an `https` URL (a video's ends in `.mp4`, `.webm` or `.mov`), or, for a file on this machine, the markdown `graphvim media put <pr> <file>` prints.
