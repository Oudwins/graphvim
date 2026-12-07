# diff

Every hunk of the PR in reading order, so it reads top-down: from where the
change is entered, down the call chain, with supporting code last. Until a
`review` tab is written (or while it is stale), the page shows a default
Review tab with one `diff` block listing every hunk in diff order and every
file without hunks; an agent can also place a smaller diff of a few hunks
inside any tab.

```json
{ "type": "diff", "hunks": ["h3", "h7", "h1"], "folded": ["h1"], "files": ["assets/logo.png"] }
```

## Order

1. The entry point: where the changed behaviour is reached from outside. For a backend change, the endpoint, route handler, job, consumer, CLI command or event listener. For a UI change, the place the new or changed component is used. For a library change, the public function its callers use. Wiring that makes the entry reachable goes here too.
2. Down the call chain from there, depth-first: each hunk is what the one before it calls, in the order it is called. With several entry points, finish one chain before starting the next, the main one first.
3. Supporting code: utilities, helpers, shared types, constants and schemas that the chain uses but that don't carry the flow. They go after everything that uses them.
4. Tests, next to each other and in the order of the code they cover.
5. Mechanical changes last: config, generated files, lockfiles, renames, formatting.

## Rules

- Within one block, list each hunk and each file once: a repeat is rejected. Nothing is checked across blocks, so a hunk may also sit in another `diff` block, such as a scoped one in another tab.
- The Review tab's doc-wide `diff` block should list every hunk and every file without hunks, so the reviewer sees the whole change. This is not checked: a hunk left out is simply not shown there. Compare the block with the list `graphvim prepare` printed. A scoped `diff` block inside another tab lists a subset.
- Order by the flow, not by file. One file's hunks may be far apart.
- `files` lists changed files that have no hunks: binary changes, pure renames, mode changes, empty files. `graphvim prepare` prints them with no hunk lines under them. Each shows as one row; list each once, and only files without hunks.
- A block needs at least one hunk or one file.
- `folded` lists hunks that start folded. Use it for code nobody wrote by hand or that needs no line-by-line read: generated files, lockfiles, snapshots, pure renames and formatting. Test files start folded anyway.
