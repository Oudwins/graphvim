# pseudocode

The PR's logic as pseudocode, grouped into sections, so the reviewer follows
it and then opens each file's diff underneath. Write sections only for
backend code with logic: branches, loops, async work, state changes, error
handling or side effects. Leave out frontend components, simple logic a
reviewer can follow from the diff, and declarative code (config, schemas,
types, markup).

```json
{
  "type": "pseudocode",
  "sections": [
    {
      "title": "Retry loop for webhook delivery",
      "why": "Runs when a delivery times out and the HTTP client throws.",
      "pseudocode": [
        "for each pending delivery:",
        "  POST payload with signature header",
        "  on 5xx: schedule retry with backoff"
      ],
      "hunks": ["h3", "h7"]
    }
  ]
}
```

- Order sections and their hunks as they appear in the overall review flow.
- Group by concern, not by file. `title` names the concern ("Retry loop for webhook delivery"), not the file.
- `why` is 1-3 sentences on what the section does and where it sits in the chain (what calls it), plus anything easy to miss in the code. Don't narrate the diff line by line.
- Each entry in `pseudocode` is one line. Indent nested steps with two spaces per level, and keep the code's own names for functions, types and fields.
- Describe what the code does, including branches, loops, early returns, error paths and side effects. Leave out syntax, imports and plumbing.
- Each section needs a `title`, a `why`, at least one `pseudocode` line and at least one hunk.
- Cover every hunk in the section, in the same order, so the code below reads as the expansion of the steps above it.
- 3-15 lines per section. Split a longer section rather than flattening it.
