# excerpt

A short caption around one or more code references. Use it to drop a bit of
code into a tab without writing a full findings or highlights block, for
example to answer "here is where this check runs" or "this is the loop
around the query".

```json
{
  "type": "excerpt",
  "caption": "The loop around the per-delivery write, for context.",
  "code": [
    { "hunk": "h7" },
    { "path": "src/webhooks/queue.ts", "lines": [10, 32], "side": "head" }
  ]
}
```

- `caption` is a short markdown note. Say what the code is and why it is here. Leave it out when the surrounding tab already explains it.
- `code` lists at least one entry. Each is either a hunk ref (`{ "hunk": "h3", "lines": [12, 20] }`, optional lines) or a file excerpt (`{ "path": "...", "lines": [start, end], "side": "head" | "base" }`, lines required, `side` defaults to `head`). About 30 lines per excerpt.
- Keep excerpts small; break into several entries when the lines that matter are far apart.
- File excerpts are read from the checkout, so they need `graphvim prepare --repo <checkout>`.
