# review

**Suggested title:** Review

**Required:** yes — write it for every review; until you do (or while it is stale) the page shows a default Review tab listing every hunk in diff order. Its `diff` block should place every hunk and every file without hunks. Nothing checks that, so compare it with the list `graphvim prepare` printed.

**Blocks:**
- `diff` — every hunk of the PR, ordered top-down.

## Guidance

Order so it reads top-down: from where the change is entered, down the call
chain, with supporting code last. Follow the `diff` block guide's order
rules:

1. The entry point.
2. Down the call chain, depth-first.
3. Supporting code.
4. Tests, next to each other and in the order of the code they cover.
5. Mechanical changes last.

Place every hunk once; a hunk listed twice in the block is rejected. Order by the flow, not by file. One file's
hunks may be far apart. List every changed file without hunks (binary
changes, pure renames, mode changes, empty files) in `files`.

`folded` lists hunks that start folded: generated files, lockfiles,
snapshots, pure renames, formatting.

## Example

```json
{
  "id": "review",
  "title": "Review",
  "blocks": [
    { "type": "diff", "hunks": ["h3", "h7", "h1", "h4", "h2"], "folded": ["h2"], "files": ["assets/logo.png"] }
  ]
}
```
