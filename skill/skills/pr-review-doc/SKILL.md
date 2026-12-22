---
name: pr-review-doc
description: Build a keyboard-driven review page for a pull request, ordered by what matters, with live GitHub review threads.
disable-model-invocation: true
argument-hint: "<PR url or number> [tabs]"
---

# PR review doc

Build a review page for a colleague's pull request, so the user can understand and review it from the keyboard. The page is a list of tabs; each tab is an ordered list of typed blocks. You write them with the `graphvim` CLI, which talks to a local daemon (started on demand) that validates every block as you write it and serves the page.

Guidance lives in the binary, not here:

- `graphvim recipe` lists the tab recipes; `graphvim recipe <name>` says what a tab is for, which blocks to use and what to look for.
- `graphvim guide` lists the block types; `graphvim guide <type>` prints a block's authoring guide and its JSON Schema.
- `graphvim schema` lists the JSON Schemas of the tab and block files; `graphvim schema <name>` prints one.
- `graphvim help` lists every command; `graphvim <command> -h` explains one.

## Process

1. Resolve the PR from the user's URL or number. Without one, use the PR for the current branch (`gh pr view --json url`). Note any tabs the user names, e.g. "quick view and risks".
2. Get a checkout of the PR's repo: the current repo if it matches, otherwise find or clone it. Leave the user's working tree alone; `prepare` fetches missing commits into `FETCH_HEAD` (from a named remote its remote-tracking refs may move too) without touching local branches or the working tree, and you read the head with `git show <oid>:<path>`.
3. Run `graphvim prepare <pr url or number> --repo <checkout>`. It prints the page URL, whether the diff changed since the last prepare, and every hunk with its id (`h1`, `h2`, ...). If it says the diff is unchanged, the existing tabs still hold: skip to step 7. On a changed diff, unchanged hunks keep their ids and changed or new hunks get new ones; every written tab is marked stale and the page hides its blocks that no longer validate. Run `graphvim show <pr>` to see the stale tabs and their issues, then put each again with `graphvim tab put` (or remove it) to clear its mark; `block put`, `block mv` and `block rm` leave a tab's stale mark as it is. The daemon also rebuilds the base by itself, with the same effect, when the PR's head commit, its base branch or the base branch's commit changes. When only the title or description is edited on GitHub, it marks nothing stale and takes the new ones while the PR's page is open or right after a comment or review is sent; otherwise the next time the page is opened or `prepare` runs.
4. Read the PR description, linked issues, the diff (`graphvim diff <pr>`, or `graphvim diff <pr> h3` for one hunk, both with line numbers) and the surrounding code at the head commit until you understand the change. Note which parts are backend and which are frontend; the recipes say what to look for in each.
5. Decide the tabs. Run `graphvim recipe` and read each recipe you use. The default set is marked there; if the user named tabs, write At a glance, Review and the named tabs, and leave out At a glance and Review too only when the user says to build only the named ones. Otherwise use the recipes' "when" guidance and your judgement.
6. Write each tab as JSON (`{"$schema": "https://raw.githubusercontent.com/Oudwins/graphvim/master/schemas/tab.v1.json", "id": ..., "title": ..., "blocks": [...]}`) and put it with `graphvim tab put <pr> <file>` (or `-` for stdin). A file for `graphvim block put` is one block with `"$schema": "https://raw.githubusercontent.com/Oudwins/graphvim/master/schemas/block.v1.json"`. A write without the right `$schema` is rejected; an editor uses it to check the file as you write it. Write the Review tab first, since its order is the one the rest follow. Its `diff` block should place every hunk and every file without hunks. Nothing checks that (a write only rejects a hunk listed twice in one block), so compare it with the list `prepare` printed. Read `graphvim guide <type>` before using a block type for the first time. A rejected write prints one `path: message` per line, with paths numbered as `graphvim show` numbers tabs; fix every one and put the tab again. Every change is checked against the whole doc: a write, a move or a removal (`tab put`, `tab rm`, `block put`, `block mv`, `block rm`) is rejected for every problem it creates, wherever that problem is reported, for example a block that does not validate, a section left empty, a section put inside a section, or a block id already used anywhere in the doc. It is never rejected for problems that were already there; `graphvim show` lists those. A `position` in the tab JSON is the tab's index among the written tabs; without one a replaced tab keeps its place and a new tab goes last (`block put --position` works the same way among a tab's top-level blocks). Use `graphvim block put|mv|rm` and `graphvim tab rm` for small edits, and `graphvim show <pr>` to see the doc and any issues.
7. Open the page (`graphvim url <pr>`). In T3 Code, call `preview_open` with `reuseExistingTab: false`; elsewhere run `open <url>`.

Reply with the URL, the tabs you left out and why, and anything you could not work out. The page holds the review, so don't repeat it in chat.

## Code references

Blocks point at code with `{ "hunk": "h3", "lines": [12, 20] }`. `lines` are new-file line numbers as shown by `graphvim diff`, or old-file numbers for removed code; leave `lines` out to show the whole hunk. The page renders references as real diff lines, so the user can comment on them in any tab. Both ends of `lines` must be lines of the hunk on one side: new-file lines, or old-file lines of removed code when the range holds no new-file line; otherwise the write is rejected. Code the PR does not change is quoted with an excerpt (`{ "path": ..., "lines": [start, end], "side": "head" }`); see `graphvim guide excerpt`. Excerpts and the type `source`s of `interfaces` blocks are read from the checkout, so they need a checkout: `graphvim prepare --repo <checkout>` gives one; a page opened before any prepare gets one from the daemon in the background and rejects them until it is ready.

## Writing content

- Markdown fields render as GitHub-flavoured markdown. Put paths, symbols, routes and flags in backticks.
- To show an image or video file (a screenshot, a recording), run `graphvim media put <pr> <file>` and put the markdown it prints in any markdown field.
- Write for a reviewer who has not seen the PR: concrete, plain, present tense, no filler.
- Every claim must come from the PR, its code or its linked issues. Say so when something is inferred.
- Only report problems you can point to in the code. A short accurate tab beats a long speculative one.
