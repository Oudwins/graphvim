# graphvim

Review pull requests from the keyboard. A coding agent writes a review document for a PR; you read it in a vim-style page with the diff, live GitHub review threads, and whatever the agent added: findings, diagrams, pseudocode, tables.

One Go binary is both the daemon and the CLI. The web app is embedded in it.

## Install

Nix is the only supported install, for the binary and the agent skill (macOS on Apple silicon and Linux aarch64; Linux x86_64 is defined in the flake and evaluates but has never been built). With home-manager:

```nix
inputs.graphvim.url = "github:Oudwins/graphvim";

imports = [ inputs.graphvim.homeManagerModules.default ];
services.graphvim = {
  enable = true;       # graphvim on PATH, daemon as a systemd user service / launchd agent
  installSkill = true; # links ~/.claude/skills/pr-review-doc/SKILL.md
  # port = 4222;       # another port also sets GRAPHVIM_ADDR for your shells
  # settings = { keys.inbox."inbox.help" = [ "g?" ]; };  # written to ~/.config/graphvim/config.json; see Keys
};
```

To try it without installing: `nix run github:Oudwins/graphvim -- help`.

At run time graphvim calls `gh` and `git`. The package brings both, but your own come first on the service's PATH. Run `gh auth login` once. The service does not read your shell profile, so `GH_TOKEN` set there is not seen. The service uses your git config (`~/.gitconfig` or `~/.config/git/config`) to fetch: remotes, URL rewrites, credentials. The diff ignores it, so settings such as `diff.noprefix` change nothing. The checkout must be owned by the user the daemon runs as: git refuses another user's checkout even when your config marks it safe. Fetching over SSH remotes needs a key or agent that works outside your shell.

## Use

```sh
graphvim prepare <pr url | owner/repo#N | N> --repo <checkout>   # prints the page URL and every hunk
```

`prepare` starts the daemon if it is not running (default `127.0.0.1:4222`, override with `GRAPHVIM_ADDR`). The agent skill comes with the install: `installSkill` in the home-manager module above.

`http://127.0.0.1:4222/` is your inbox: your open PRs and those you are asked to review, drawn as a vim buffer in sections. With no config, there are four. Review bots never count as reviewers.

- **Needs your attention**: your PRs that nobody has been asked to review yet, or where a reviewer has commented, approved or requested changes and has not been asked again.
- **Review requested**: others' PRs that ask you for a review, directly or through a team.
- **Waiting on author**: others' PRs where your standing review is not an approval (changes requested, only comments, a dismissed approval), and you have not been asked again.
- **Approved**: others' PRs you approved.

Your PRs where every reviewer is asked and has not answered are in no section. [Inbox sections](#inbox-sections) sets your own sections and repositories. A `●` marks a PR with a review, comment or commit by someone else since you last opened its page in graphvim (the first time the inbox is read, every PR counts as opened). A snoozed PR leaves its group for the folded **Snoozed** section until its time or, snoozed until activity, until someone else reviews, comments or pushes; it then comes back first in its group, marked `↺`, until you open it. PRs you opened or prepared that are in none of the groups are not listed; they still open by URL and from the CLI.

A PR in a GitHub stack sits in its own section like any other. The stack's PRs in one section go together, where the first of them would be, under a line that is the root of their tree: `┌─ owner/repo · stack 5 · 1 merged` (how many PRs the stack has, and how many of them are merged, if any). Under it they go from the top of the stack down, each with its place counted from the stack's base branch (`├─ 3/5 #43`); the stack's PRs in other sections, or in none, are not repeated there. `Enter` on that line opens the PR below it. On a stacked PR's page, `3/5 ↓#42 ↑#44` next to its number says its place and links the PRs below and above it; `[s` or `Ctrl-j` goes down the stack (towards its base) and `]s` or `Ctrl-k` up, and the Description tab lists the whole stack to the right of the description, each PR with its state and checks. The stack is stored with the PR when the daemon builds it (by `prepare`, the inbox preparing it, or the page first opening it), so it shows as the page opens; it follows GitHub as the PR's title does, at each refresh while its page is open.

The keys worth knowing: `s` opens `:snooze` with a list above it (tomorrow, later today, next week, Monday to Sunday, until new activity, `2h`, `3d`, `1w`, `fri 14:00`) that what you type filters, as the palette does; `Ctrl-n`/`Ctrl-p`, the arrows and `Tab` move through it and `Enter` picks the highlighted one. A time you type goes first, with when it ends: `fri 14:00`, `16:30`, `activity`, or a duration as [vercel/ms](https://github.com/vercel/ms) writes it (`2.5h`, `90m`, `1.5 days`, `2 hours`, `1w`; units ms, s, m, h, d, w, y in any spelling ms takes). A duration is exactly that long from now, as ms counts it (`3d` is 72 hours, `1w` 168); `tomorrow`, `next week` and a day of the week start at 09:00; zero, negative and under a minute are refused. On a snoozed PR `s` wakes it. `V` starts a visual selection of PRs (moves extend it, section headings are never in it, the status line counts it, `Esc` ends it); `s`, `d`, `:snooze`, `:wake`, `:close` and the palette then act on every selected PR. `dd` (`d` in visual mode, `:close`, the palette's Close) closes PRs on GitHub at once, with no question, the inbox's one GitHub write besides reopening (both go through the daemon's outbox, as the PR page's writes do: the daemon answers once the write is kept, and sends it after); a PR GitHub does not let you close (its `viewerCanClose` in the last read) is named and left open before anything is written, and the status line says what happened (`Closed 2, 1 not allowed: … · u reopens them`). `⌘K` or `Ctrl-k` opens the command palette with every inbox action and its key. `gs` opens or closes Snoozed; `u` undoes the last action, whatever its kind (one level: a snooze, a wake or a close, a bulk one whole). Undoing a close reopens on GitHub the PRs it closed, and only those; `u` after that has nothing to undo, so a close is never repeated without `dd`; `/` filters as you type (`Enter` keeps the filter, `Esc` clears it); `R` reads GitHub again now, keeping the list on screen; `Enter` opens the PR, showing its title and `owner/repo#number` at once while its page loads; `?` or `g?` lists every key.

The inbox only reads GitHub. The daemon keeps the list and the page follows it through one event stream (`GET /api/inbox/events`): the stream's first event is the daemon's last read, whatever its age, also right after it restarts (the last good read is kept in `inbox-read.json` beside `inbox.json`), and every later one is the whole inbox again after a change: a read of GitHub starting or ending (a failed one with its failure), a snooze, wake, close or reopen from any tab, a PR's page opened (its `●` goes), and the sections a read takes from the config file. Coming back to the inbox from a PR's page, or opening it again in this browser, shows the last list at once while the stream opens. Once the last read is a minute old the daemon reads GitHub again in the background (about 10 s on a large account), when the stream opens and every minute while it stays open, so the list follows GitHub and snoozes end on time; meanwhile the page shows "reading GitHub…", and the new list replaces the old one with the cursor, folds and filter kept. The cursor goes with its PR, except right after you come back from one: until you press a key it stays in its place, so when your comment or review moved the PR it is on the PR that followed it. Only the very first read waits for GitHub; with no good read, the page shows why. The page never asks for the list itself: a hidden tab lets its stream go and opens a new one when shown, and `R` starts a read whose list arrives through the stream, then says when GitHub was read. A snooze, wake, close or reopen moves the PR at once, before the daemon answers; the daemon's next list replaces that, and when it refuses, the PR goes back and the status line says why. A snooze or wake the daemon received is kept even if the tab closes before it answers. After each good read of GitHub (and once when the daemon starts, from the read it kept) the daemon prepares every PR the inbox lists, in the inbox's order with snoozed PRs last, three at a time, so opening any of them shows its page from the store at once and anything newer arrives live. Only a PR the daemon has not stored, or whose head commit or base branch in the read is not the stored one, reads GitHub (two GraphQL calls and one REST call each); a PR with tabs written is left for its page to refresh, so its tabs do not go stale before you open it. A failed one is logged and tried again at the next read. When the cursor rests on a PR for 200 ms the page asks for that PR at once (one at a time; moving on cancels it), ahead of the daemon's queue. None of this changes anything the inbox shows; prepared PRs are listed by `/api/prs` and the CLI, like any PR the daemon has. A PR's page says "Loading…" only when its document takes more than 300 ms, which a prepared PR never does. Snoozes and the times you last opened each PR are kept only on this machine, in `$XDG_CACHE_HOME/graphvim/inbox.json` (else `~/.cache/graphvim/inbox.json`); nothing but a close and its reopen is written to GitHub. A closed PR leaves the inbox at once, and the read kept on disk; its snooze and looked-at time leave `inbox.json` like any PR's that is no longer open, and the daemon keeps them in memory (until it stops) only to put them back on a reopen. The PR's prepared page in the cache is left alone, as for a merged PR. A read skips a PR GitHub reports closed, which its search can still list for a while. Each read of a PR for its page (preparing it, opening it, and every refresh while it is open) is the inbox's too: it has the inbox's fields, so a PR closed or merged by any means leaves the inbox as soon as its page sees it, and a listed PR shows what its page shows; a read of GitHub that started before it does not bring the old row back. A PR the inbox does not list is not added by its page, as only the inbox's search tells which PRs it lists. Each PR listed is then queued for its checkout (see [Agent chat](#agent-chat)).

Any PR's page opens without preparing it: `http://127.0.0.1:4222/pr/<owner>/<repo>/<number>` reads the PR from GitHub, with no checkout, and shows two tabs, Description and Review (every hunk in file order, test files collapsed, with its threads, then the changed files that have no hunks, such as binary files and pure renames). A path that changed type (a file replaced by a symlink, or the reverse) is one file marked "type changed" with the hunks of both. A diff also shows git's "no newline at end of file" on its line, a mode change on its file (`100644 → 100755`), and a copied file with the path it was copied from. In a file name, a byte that is not valid UTF-8 shows as `\xNN`, and a backslash before `x`, another backslash or such a byte is doubled, so no two names look the same; a file shown under such an escaped name takes no comments, and GitHub's threads on it are listed with the threads that match no line. Tabs an agent writes are added to those. A PR is addressed by the owner and repo it was first opened or prepared under, in any letter case, in the URL and in the CLI; the page shows GitHub's current spelling. For a renamed or transferred repository, the new name's URL opens a separate PR, `prepare` with a bare number in a checkout finds the PR stored under the old name, and a checkout's remote under either name counts as the repository's. Excerpts and the type sources of `interfaces` blocks are read from a checkout: the daemon makes one in the background as soon as the page first loads or the inbox lists the PR (see [Agent chat](#agent-chat)), and `prepare --repo` gives one at once; until then they are rejected with "no checkout". One that names a path missing at the commit is rejected with `<side> <path> does not exist at <short commit>`.

The page loads the document again every time its event stream connects (on opening, on coming back to a hidden tab, after a dropped connection) and says "live" once it is in; when that load fails it tries again after 1 s, doubling up to 30 s, while the stream stays open, and the failure message goes once a load succeeds or the page says "gone". The page stops following the PR and says "gone" only when its document request answers 404, for a PR the daemon has not stored that GitHub says does not exist or `gh` cannot see; for a stored PR, a deleted PR or lost access shows as a failure message at each poll while the page keeps the stored document. The daemon has a PR while its `base.json` is in the cache (`$XDG_CACHE_HOME/graphvim`, else `~/.cache/graphvim`); a cache written by an older build must be deleted. Deleting a PR's cache folder, or only its `base.json`, takes it off every route at once. The next load of its document builds it again from GitHub, and so does the daemon's next poll while a page follows the PR; that page then loads the new document, with no written tabs, reviewed marks or folds. Until that poll (every 30 s) plus the rebuild, the open page shows the old document, `/api/prs` omits the PR and its writes answer 404. When the PR's diff changes, the page follows it, at the daemon's next poll (every 30 s) plus the rebuild. The daemon rebuilds the PR when its head commit, its base branch or the base branch's commit changes, through the checkout, or from GitHub's diff when the checkout fails. A checkout try gets at most half of the refresh's two minutes, so GitHub's diff can still be read after it; a failed checkout is tried again when any of the three differs from that try, or five minutes later. Only when the rebuilt diff's content differs from the stored one are tabs written for the earlier diff marked stale, their blocks that point at changed code hidden, and a bar shown until each tab is written again with `tab put` (`block put`, `mv` and `rm` keep the mark). A rebase that leaves the diff alone changes nothing. A title or description edited on GitHub shows on the open page and marks nothing stale; on a private repository GitHub changes the signed URLs of images in comments and descriptions at every read, so a page open on a PR with such an image gets a new snapshot at every poll.

An agent builds the rest through the CLI. `graphvim help` lists every command; the ones it needs:

| Command | What it does |
|---|---|
| `graphvim recipe [name]` | Suggested tabs and which blocks to put in them |
| `graphvim guide [type]` | A block type's authoring guide (its required fields and allowed values) and JSON Schema |
| `graphvim diff <pr> [hunk...]` | The diff with line numbers, for code references |
| `graphvim tab put <pr> <file\|->` | Write a tab: `{$schema, id, title, blocks}`. A `position` moves it there; without one a replaced tab keeps its place and a new one goes last |
| `graphvim block put <pr> <tab> <file\|->` | Write one block, with its `$schema`; `--position` works the same among the tab's blocks |
| `graphvim media put <pr> <file>` | Keep an image or video for the page and print the markdown that shows it, for any markdown field |
| `graphvim schema [name]` | The JSON Schemas of the tab and block files (`tab`, `block`) |
| `graphvim show <pr>` | The current document |

Every block is validated as it is written; errors name the exact path, e.g. `tabs[1].blocks[2].items[0].severity: string must be one of [high medium low]`.

A tab or block file names its JSON Schema in `$schema`, as VS Code expects, so an editor checks it while it is written:

```json
{ "$schema": "https://raw.githubusercontent.com/Oudwins/graphvim/master/schemas/tab.v1.json", "id": "risks", "title": "Risks", "blocks": [] }
```

A block file's is `https://raw.githubusercontent.com/Oudwins/graphvim/master/schemas/block.v1.json`. The daemon rejects a file whose `$schema` is missing or another file's, and still validates the whole file with the Zog schemas, so it also catches what JSON Schema cannot say: code references against the diff and rules across fields. `pnpm gen` writes the schemas to `schemas/` from the Zog schemas of the block catalog; a test fails when the committed copies are stale, and another checks that the server and the JSON Schema agree on the files in `apps/server/internal/cli/testdata/files`.

In the page, `g?` lists the keys, `gi` goes back to the inbox and `⌘K` opens the command palette. The inbox, each PR and each of its tabs work like vim buffers: whichever way you come back to one (`gi`, `Enter`, `]s`, the browser's back), it has the cursor and the scroll you left it with, and a PR its unsent comments and its chat's panel and message too. What is unsent is kept until the app is reloaded. A tab, once shown, stays rendered while hidden, and the others are rendered one by one from half a second after the page settles, so switching tabs renders nothing again; a tab with more than 5,000 diff lines is rendered only when first shown. A hunk of more than 1,000 lines renders only its lines near the viewport, which follow the scroll and the cursor, so a count or search inside it reaches only the lines rendered around the cursor. A `:` command runs only by its full name (`Tab` completes it); a prefix such as `:a` runs nothing and names the commands it starts. The Description tab lists the PR's top-level comments under the description, oldest first; one you post shows there at once, marked `sending`, and the header counts the writes still being sent (`1 sending`). A comment's editor closes and its draft goes as soon as it is submitted, the comment already on the page. A refusal from the daemon (a name shown escaped, a daemon that cannot be reached) takes the comment off the page and opens its editor again with the text kept (unless a new draft was written meanwhile) and the reason, or, when that editor is not on screen, says it in the status line until another message replaces it, and in the editor once its place is back.

Every write to GitHub shows on the page at once and reaches GitHub even if the page or the daemon closes right after. A new thread or reply shows in its place marked `sending`, `:resolve` flips the thread, `:delete` hides the comment, and `:submit` or `:approve` shows the review and its pending comments as submitted, before GitHub has any of them. `:merge [merge|squash|rebase]` adds the PR to its base branch's merge queue when that has one, else merges it with the method given or the repository's default for you; GitHub refuses it once the PR's head is not the commit the page shows. `:close` closes the PR without merging it, whether or not the inbox lists it; the page shows it closed at its next read of GitHub (within 30 s). The daemon keeps each write in its outbox, `$XDG_CACHE_HOME/graphvim/outbox.json` (else `~/.cache/graphvim/outbox.json`, one file for every PR), before it answers, under an id the page makes, so the same write sent twice is one. A worker per PR sends that PR's writes in order, on the daemon's own context, so closing the page cancels nothing; when the daemon starts it sends those left from before. GitHub out of reach is tried again after 1 s, doubling up to a minute, eight times in all. A write GitHub refuses rolls back on the page, and a red bar says what it was and GitHub's message, with Retry and Dismiss; it stays in the outbox, and on the page after a reload, until one of them is used. A write being sent when the daemon stopped is never sent again by itself: it fails with "may have been sent; check GitHub". Once a PR's writes are sent the daemon reads the PR from GitHub again and pushes the snapshot, then drops the writes it sent; the page shows GitHub's comment in place of its own as soon as the snapshot has it (a done write carries the id of the comment it made). The page's event stream starts with the PR's outbox (an `outbox` event) and gets one at every change, so a page loaded again shows the writes still being sent, or failed. `Download` saves the review as one HTML file that opens offline, read-only (remote images in the description stay remote and do not load); its message closes with Escape or its `×`, and "Saved …" goes by itself. The page's view state (reviewed marks, folds, the tab shown, each tab's cursor and each graph's zoom) is kept per PR by the daemon, in `view.json` in the PR's cache folder, and comes with the PR's document, so the page opens with it. It belongs to the PR's generation: a PR built again from nothing, whose hunk ids start again at `h1`, starts with none. A change shows at once and is written to disk before the daemon answers (`PATCH /api/pr/<owner>/<repo>/<number>/view`, the entries that changed); marks and folds are sent at once, the tab, cursors and zoom once they stop changing for 300 ms, and whatever waits is sent as the page goes away. The daemon merges each map entry by entry, so two pages marking different hunks at once keep both, and sends each write to every page open on the PR as a `view` event: reviewed marks and folds show there as they are made; the other pages leave their tab, cursor and zoom where they are and read the stored ones when they next need them (a tab's cursor on showing that tab, all of them on a load). A write that does not reach the daemon is tried again after 1 s, doubling up to 30 s, and reported once until one gets through. The exported file keeps its view state in memory only. A comment being written survives its place going out of sight (a fold, a reviewed mark from another tab, a tab hidden by an update) and shows again with its text when the place is back. An editor takes focus only when you open it; an update to the PR never moves focus, and an editor that had it keeps it and its caret.

## Suggested comments

An agent can propose review comments for you to send: a `suggestions` block (`graphvim guide suggestions`, and the `suggested-comments` recipe), written with `tab put` or `block put` like any block, from the CLI or the chat. Each one goes on lines of the diff, or on the whole PR. One on lines shows as a dashed draft comment under its last line in every diff on the page: the Review tab, a tab of its own (where the block shows each one with its code) and any tab with a `diff` block that has those lines (with `"inline": true` the block then shows only its counts and the comments on the PR). `Ctrl-y` on one approves it, as it accepts a completion in vim (elsewhere it marks the hunk reviewed, as `x` does), and `dd` denies it (elsewhere it changes nothing); in a visual selection `d` denies every one selected, and `Ctrl-y` approves them when the cursor is on one; the same key again takes the decision back, and a denied one folds to its head. `]d` and `[d` go to the next and previous one not yet approved or denied. It otherwise works as a comment does: `r` replies to it, `e` edits it, or your reply when the cursor is on one, `:delete` deletes your reply under the cursor, else your last one, and `t` or a click on its head folds and unfolds it. Your edits and replies stay with the suggestion and go where it goes: sent with it, replies under its comment in the same thread, and none of them sent while it is denied; take the denial back and they are all there still. `:send [comment|approve|changes] [body]` sends every suggestion not denied, approved or not: those on lines as comments of your pending review, those on the PR in the review's body (your replies after each), then submits the review with the event and body given, as `:submit` does, all through the outbox. A sent one leaves the diff, where its comment shows instead. The decisions, edits and replies are kept with the page's view state (`view.json`, by each suggestion's `id`, so an agent that writes the block again keeps them by keeping the ids; your edit then still replaces its body), and so start again when the PR is built again from nothing.

## Agent chat

Each PR's page has one agent chat. `gc` opens it as a panel on the right with its composer focused, and closes it; `gC` makes it the whole page. `Enter` sends, and the message shows at once, before the daemon answers (a refusal puts its text back in the composer); `Esc` or `Ctrl-h` goes back to the page with the panel open, `Ctrl-l` comes back to the composer, and `Ctrl-c` (or the ■ button) stops the agent; `Ctrl-d` and `Ctrl-u` scroll the chat half a page. A message sent while the agent works is queued: it shows below, dashed, with when it was sent, and runs once the turn ends, or at once with "Send now", which stops the running turn and leaves the other queued ones waiting; the pencil takes it back into the composer and the `×` drops it. Stopping the agent drops the queued ones too. Every message carries where the page's cursor is: the tab, the block, and the diff line or the visual selection (`V`), plus the files, hunks and tabs typed after `@`. A message that starts with `/` is the harness's slash command, such as a skill (`/name args`); typing `/` lists the ones the agent offers, as `@` lists mentions. It goes to the agent as typed, without the cursor, the mentions or graphvim's instructions, which the next message carries. Images attached with the paperclip, pasted or dropped in the composer (PNG, JPEG, GIF or WebP, up to 5 MB each and 10 per message) show above the text, each with a `×` to take it off, and go with the message, which may be images alone; the daemon keeps them in the PR's cache folder (`images/`) and sends them to the agent, and a harness that does not take images fails the turn with that reason.

The agent is Claude Code, Codex or Cursor, run by the daemon through ACP ([Agent Client Protocol](https://agentclientprotocol.com)), and picked from the model menu next to Send. Search the active provider’s models by name or ID, or star a model to find it again in this browser. When the provider offers reasoning levels, choose one for the next turn. A new harness is told the conversation so far. The agent works in a git worktree of the PR's head in the PR's cache folder (`worktree/`), where it may install, build, run and test the code, with every permission it asks for granted. The daemon makes it as soon as it discovers the PR, when the inbox lists it or its page is first loaded, in the background, up to four PRs at a time, each of another repository (a repository's PRs wait for its clone, then go one by one), so a page never waits for it: it takes the checkout the PR was prepared from, else one another PR of the repository was prepared from, else the daemon's own clone of the repository (`<cache>/<owner>/<repo>/clone`, made once with `gh repo clone`); it builds the PR's base again through that checkout when the base came from GitHub alone (a PR with tabs written keeps its base, so they do not go stale: the checkout is only noted in it, and the page's next refresh builds through it); then it makes the worktree at the base's head. A PR whose base was built through a checkout at the head its worktree is at is left alone. After the daemon rebuilds a PR whose head moved, the worktree goes to the new head, dropping changes to tracked files, and so it does at each turn. It is removed with what was made in it once the PR is merged or closed: the daemon looks every 10 minutes, and when it starts, and leaves it while a turn runs; the next message makes it again. The chat stays. How far the checkout got is kept in the PR's cache folder (`checkout.json`) and shown at the right of the page's status line: `◌ checkout queued`, `◌ cloning`, `◌ fetching`, `✓ checkout`, `✕ no checkout` (the error on hover) or `○ checkout removed`. The page gets it when its event stream opens and at each change. A failed checkout is tried again when the PR's head moves, or five minutes later at the next discovery (an inbox read, or the poll of an open page). With no checkout (the clone or the fetch failed), the chat panel says so, with the error. Its graphvim tools (`graphvim mcp`) work either way: it reads the diff, the document and the threads, and what the page shows (`screen`: the tab, and the blocks, diff lines and graph nodes in view, which the page tells the daemon as they change), shows images and videos it made (`media`, which keeps a copy in the PR's cache folder, `media/`, and answers the markdown for the chat or a tab), answers in the chat with blocks (`show`, the same block types as the tabs, plus `html` in a sandboxed frame) and with lines to jump to (`cite`, then `go` on the page), comments on lines of the diff and replies to threads in your pending review on GitHub, as `c` and `r` on the page do, through the same outbox (`comment`, `reply`, which answer that the comment was queued; `:submit` sends the review), and writes tabs as `graphvim tab put` does. `gP` makes the newest answer a tab. Every change to a tab is kept: on a changed tab `u` undoes it, `Ctrl-r` redoes it and `gb` shows the tab before it, and the blocks the change made are marked. The chat is kept in the PR's cache folder (`chat.jsonl`) and comes back after a restart; it is never in a downloaded file.

The panel starts the agent as it opens, so the menu shows its models. A chat starts with the default harness and, for its model, the harness's `model` from the config when the harness offers it, else the first model it lists. The harnesses are commands in the config file, under `agents`; here are the defaults (but Claude's `opus`, which no harness has by default), as nixpkgs names the adapters (`claude-agent-acp`, `codex-acp`; Cursor's CLI speaks ACP itself). A harness whose `command` is not on the daemon's `PATH` runs its `fallback` instead: the adapters from npm through `npx`, which needs Node, and downloads the adapter at its first start. A fallback starts in the cache folder, not in the PR's checkout, so npm does not use the checkout's `.npmrc` or `node_modules`; its session still works in the checkout. With home-manager, `services.graphvim.agentPackages = [ pkgs.claude-agent-acp pkgs.codex-acp ];` puts the adapters on the `PATH`. Each harness must be signed in as its CLI is.

```json
{
  "agents": {
    "default": "claude",
    "harnesses": {
      "claude": {
        "command": ["claude-agent-acp"],
        "fallback": ["npx", "-y", "@agentclientprotocol/claude-agent-acp"],
        "model": "opus"
      },
      "codex": {
        "command": ["codex-acp"],
        "fallback": ["npx", "-y", "@agentclientprotocol/codex-acp"]
      },
      "cursor": { "command": ["cursor-agent", "acp"] }
    }
  }
}
```

## Keys

Every key on the inbox and on a PR's page can be changed in `$XDG_CONFIG_HOME/graphvim/config.json`, else `~/.config/graphvim/config.json` (on macOS too). With no file every key is the default listed below. The daemon reads the file again whenever a page loads, so an edit applies on the next reload, with no restart. With home-manager, `services.graphvim.settings` writes the file:

```json
{
  "keys": {
    "vim": { "move.first": ["gh"], "move.center": [] },
    "review": { "review.toggleReviewed": ["X"], "ui.palette": ["Meta-p", "Ctrl-p"] },
    "inbox": { "inbox.refresh": ["Ctrl-r"], "inbox.help": ["g?"] }
  }
}
```

- `keys` has one object per group: `vim` (the vim package's motions, search, visual mode and command line, on a PR's page), `review` (the rest of a PR's page), `graph` (on a node of a graph, where these come before the page's other keys), `chat` (the agent chat on a PR's page; `chat.focusLeft`, `chat.leave`, `chat.stop`, `chat.scrollDown` and `chat.scrollUp` work in its composer, and the scroll keys also in full screen) and `inbox` (the inbox, which has its own list, so its `move.first` is set under `inbox`, apart from the PR page's under `vim`). Inside a group, a command id maps to its keys. They replace the command's defaults, `[]` unbinds it, and a command left out keeps its defaults.
- Keys are written as the help (`g?`) shows them: characters as typed (`gg`, `G`, `]]`, `{`), the named keys `Enter`, `Escape`, `Space`, `Tab`, `Backspace`, `Delete`, `Insert`, `Home`, `End`, `PageUp`, `PageDown`, `ArrowUp`, `ArrowDown`, `ArrowLeft` and `ArrowRight`, and the modifiers `Ctrl-`, `Alt-`, `Shift-` and `Meta-` (⌘), in that order: `Ctrl-d`, `Meta-k`, `Ctrl-Shift-ArrowDown`. Shift goes only with a named key, since a shifted character is its own key (`G`, `?`). A key cannot start with a digit from 1 to 9, which starts a count; counts (`5j`) are not keys.
- The page runs a key as soon as it matches one, so a key that is the start of another's (`g` alone while `gg` exists) would leave the longer one untypable. Such a file is refused, naming both: give the longer ones other keys first. A key taken by another command on the same page is refused too, except a `graph` key, which applies only on a graph node (as `j` and `Enter` do by default). On a PR's page, `review`'s `ui.cancel` has the same keys as `vim`'s `cancel` and wins; it closes the help, the palette or the type inspector, else runs `cancel`.
- A file that is not JSON, has a setting other than `keys`, `files`, `repos` (see [Folded files](#folded-files)), `inbox` (see [Inbox sections](#inbox-sections)) and `agents` (the agent chat's harnesses, which the daemon reads; see [Agent chat](#agent-chat)), an unknown group or command id, a key no key press can make, or one of the clashes above has none of its keys used: the page runs every default key and says why in a box above the status line (the file, each wrong entry and the reason) until its `×` closes it.
- The help, the palette, the tab bar, the messages and tooltips show the keys in use; a command with none shows no key. An exported file has no daemon and always uses the defaults.
- Not keys here: the `:` commands (`:snooze`, `:close`), counts, and the keys inside the command line, the snooze list, the palette, a comment editor and the chat's composer (`Tab`, `Enter`, `Shift-Enter`, `Escape`, arrows, `Ctrl-n`, `Ctrl-p`, ⌘↵, and `@` for mentions).

| Group | Command | What it does | Default keys |
|---|---|---|---|
| `vim` | `spatial.down` | Next stop; down in a surface | `j` `ArrowDown` |
| `vim` | `spatial.up` | Previous stop; up in a surface | `k` `ArrowUp` |
| `vim` | `spatial.left` | Left in a surface | `h` |
| `vim` | `spatial.right` | Right in a surface | `l` |
| `vim` | `move.first` | First stop | `gg` |
| `vim` | `move.last` | Last stop | `G` |
| `vim` | `move.halfPageDown` | Half page down | `Ctrl-d` |
| `vim` | `move.halfPageUp` | Half page up | `Ctrl-u` |
| `vim` | `move.center` | Centre the cursor | `zz` |
| `vim` | `visual.toggle` | Toggle visual range | `V` |
| `vim` | `search.forward` | Search forward | `/` |
| `vim` | `search.backward` | Search backward | `?` |
| `vim` | `search.next` | Repeat search | `n` |
| `vim` | `search.prev` | Repeat search in reverse | `N` |
| `vim` | `jumplist.back` | Jump back | `Ctrl-o` |
| `vim` | `ex.open` | Command line | `:` |
| `vim` | `cancel` | Cancel | `Escape` `Ctrl-c` |
| `review` | `review.nextUnreviewed` | Next unreviewed hunk | `]u` |
| `review` | `review.prevUnreviewed` | Previous unreviewed hunk | `[u` |
| `review` | `review.nextThread` | Next thread | `]c` |
| `review` | `review.prevThread` | Previous thread | `[c` |
| `review` | `review.stackUp` | Up the GitHub stack: the PR on this one | `]s` `Ctrl-k` |
| `review` | `review.stackDown` | Down the GitHub stack: the PR this one is on | `[s` `Ctrl-j` |
| `review` | `review.nextBlock` | Next block (hunk, excerpt, section) | `}` |
| `review` | `review.prevBlock` | Previous block | `{` |
| `review` | `review.nextSection` | Next file or section | `]]` |
| `review` | `review.prevSection` | Previous file or section | `[[` |
| `review` | `tab.next` | Next tab ({n}gt: tab n) | `gt` |
| `review` | `tab.prev` | Previous tab | `gT` |
| `review` | `review.fold` | Fold or unfold | `za` `o` `Enter` |
| `review` | `review.foldAll` | Fold everything | `zM` |
| `review` | `review.unfoldAll` | Unfold everything | `zR` |
| `review` | `review.toggleReviewed` | Toggle hunk reviewed | `x` `Ctrl-y` |
| `review` | `review.yank` | Yank path:lines, or the text | `y` |
| `review` | `review.comment` | Comment on line or selection | `c` |
| `review` | `review.reply` | Reply to thread | `r` |
| `review` | `review.prComment` | General comment on the PR | `C` |
| `review` | `review.toggleThreads` | Expand or collapse threads | `t` |
| `review` | `suggestion.approve` | Approve the suggested comment, or undo | `Ctrl-y` |
| `review` | `suggestion.deny` | Deny the suggested comment, or undo | `dd` `d` |
| `review` | `suggestion.edit` | Edit the suggested comment, or your reply to it | `e` |
| `review` | `suggestion.next` | Next suggested comment not approved or denied | `]d` |
| `review` | `suggestion.prev` | Previous suggested comment not approved or denied | `[d` |
| `review` | `types.inspect` | Inspect the contract's types | `gd` |
| `review` | `types.pin` | Pin or unpin the inspector | `gp` |
| `review` | `types.close` | Close the inspector | `gq` |
| `review` | `ui.palette` | Command palette | `Meta-k` |
| `review` | `ui.help` | Toggle this help | `g?` |
| `review` | `ui.home` | Go to the inbox | `gi` |
| `review` | `tab.undo` | Undo the tab's last change | `u` |
| `review` | `tab.redo` | Redo a change undone | `Ctrl-r` |
| `review` | `tab.compare` | Show the tab before its last change, or back | `gb` |
| `review` | `tab.1` | Go to tab 1 | `Meta-1` `Ctrl-1` |
| `review` | `tab.2` | Go to tab 2 | `Meta-2` `Ctrl-2` |
| `review` | `tab.3` | Go to tab 3 | `Meta-3` `Ctrl-3` |
| `review` | `tab.4` | Go to tab 4 | `Meta-4` `Ctrl-4` |
| `review` | `tab.5` | Go to tab 5 | `Meta-5` `Ctrl-5` |
| `review` | `tab.6` | Go to tab 6 | `Meta-6` `Ctrl-6` |
| `review` | `tab.7` | Go to tab 7 | `Meta-7` `Ctrl-7` |
| `review` | `tab.8` | Go to tab 8 | `Meta-8` `Ctrl-8` |
| `review` | `tab.9` | Go to tab 9 | `Meta-9` `Ctrl-9` |
| `review` | `ui.cancel` | Cancel; closes help and the palette | `Escape` `Ctrl-c` |
| `graph` | `graph.left` | Node to the left | `h` `ArrowLeft` |
| `graph` | `graph.right` | Node to the right | `l` `ArrowRight` |
| `graph` | `graph.up` | Node above; leaves the graph at the top | `k` `ArrowUp` |
| `graph` | `graph.down` | Node below; leaves the graph at the end | `j` `ArrowDown` |
| `graph` | `graph.zoomIn` | Zoom in (pinch or Ctrl-scroll too) | `+` |
| `graph` | `graph.zoomOut` | Zoom out | `-` |
| `graph` | `graph.fit` | Fit the whole graph on screen | `=` |
| `graph` | `graph.actualSize` | Actual size | `0` |
| `graph` | `graph.activate` | Open the node | `Enter` |
| `chat` | `chat.open` | Open the agent chat, or close it | `gc` |
| `chat` | `chat.full` | Full-screen chat, or back | `gC` |
| `chat` | `chat.focusRight` | Go to the chat's composer | `Ctrl-l` |
| `chat` | `chat.focusLeft` | In the composer: back to the page | `Ctrl-h` |
| `chat` | `chat.leave` | In the composer: back to the page | `Escape` |
| `chat` | `chat.stop` | In the composer: stop the agent | `Ctrl-c` |
| `chat` | `chat.scrollDown` | In the chat: scroll half a page down | `Ctrl-d` |
| `chat` | `chat.scrollUp` | In the chat: scroll half a page up | `Ctrl-u` |
| `chat` | `chat.jumpCite` | Go to the next line the newest answer cites | `go` |
| `chat` | `chat.pin` | Make the newest answer a tab | `gP` |
| `inbox` | `move.next` | Next row ({n}j) | `j` `ArrowDown` |
| `inbox` | `move.prev` | Previous row ({n}k) | `k` `ArrowUp` |
| `inbox` | `move.first` | First row | `gg` |
| `inbox` | `inbox.line` | Last row ({n}G: row n) | `G` |
| `inbox` | `move.halfPageDown` | Down ten rows | `Ctrl-d` |
| `inbox` | `move.halfPageUp` | Up ten rows | `Ctrl-u` |
| `inbox` | `inbox.nextSection` | Next section ({n}]]) | `]]` |
| `inbox` | `inbox.prevSection` | Start of this or the previous section | `[[` |
| `inbox` | `inbox.nextNew` | Next PR with new activity | `]u` |
| `inbox` | `inbox.prevNew` | Previous PR with new activity | `[u` |
| `inbox` | `move.center` | Centre the cursor | `zz` |
| `inbox` | `visual.toggle` | Select PRs from here: moves extend it; s, d and the palette act on them. Esc ends it | `V` |
| `inbox` | `inbox.activate` | Open the PR; on a stack's heading, its first PR; on a section heading, fold it | `Enter` `o` |
| `inbox` | `inbox.yank` | Yank the PR's link | `y` |
| `inbox` | `inbox.close` | Close the PR on GitHub at once (also :close); u reopens it | `dd` `d` |
| `inbox` | `inbox.rule` | Show the rule behind the section under the cursor | `K` |
| `inbox` | `inbox.fold` | Fold or unfold the section | `za` `Ctrl-y` |
| `inbox` | `inbox.foldAll` | Fold every section | `zM` |
| `inbox` | `inbox.unfoldAll` | Unfold every section | `zR` |
| `inbox` | `inbox.snooze` | Snooze: opens :snooze with a list to filter as you type, or a time like 2.5h. On a snoozed PR: wake it | `s` |
| `inbox` | `inbox.toggleSnoozed` | Open or close the Snoozed section | `gs` |
| `inbox` | `inbox.undo` | Undo the last snooze, wake or close (a close is undone by reopening on GitHub) | `u` |
| `inbox` | `inbox.filter` | Filter as you type. Enter keeps it, Esc clears it | `/` |
| `inbox` | `inbox.ex` | Command line | `:` |
| `inbox` | `inbox.refresh` | Read GitHub again now (also :refresh) | `R` |
| `inbox` | `inbox.palette` | Command palette | `Meta-k` `Ctrl-k` |
| `inbox` | `inbox.help` | Toggle this help | `g?` `?` |
| `inbox` | `inbox.cancel` | Cancel; closes help, ends visual mode, then clears the filter | `Escape` `Ctrl-c` |

## Folded files

On a PR's page, test files start folded: `foo.test.ts`, `foo_test.go`, `test_foo.py`, and anything under `__tests__/`, `test/`, `tests/` or `spec/`. The same config file can fold other files, and count their hunks as reviewed, for every repository or for some:

```json
{
  "files": [
    { "match": "(^|/)pnpm-lock\\.yaml$|\\.lock$", "reviewed": true },
    { "match": "\\.gen\\.(ts|go)$" }
  ],
  "repos": {
    "oudwins/*": { "files": [{ "match": "(^|/)tests?/", "fold": false }] },
    "oudwins/graphvim": { "files": [{ "match": "^apps/web/src/prototype/" }] }
  }
}
```

- A rule's `match` is a JavaScript regular expression, tested on the file's path from the repository's root. A file it matches starts folded, unless the rule has `"fold": false`. With `"reviewed": true` (or `false`) its hunks count as reviewed (or not) until you mark them with `x`; your mark wins and is kept like any other.
- `repos` holds rules for one repository (`owner/repo`) or for every repository of an owner (`owner/*`), in any letter case, as the PR's page address names it (`/pr/owner/repo/7`).
- The rules apply in order: the built-in one for test files, then `files`, then the owner's, then the repository's. Every rule that matches a file sets `fold` (to `true` unless it says `false`) and, when it has one, `reviewed`: the last matching rule decides `fold`, and the last one with `reviewed` decides that. `{ "match": "", "fold": false }` matches every file, so it undoes every rule before it, the built-in one too.
- Folding is where a file starts: `za` still folds and unfolds it, and that is kept. A downloaded review folds and counts files as the page did.
- A wrong rule (a `match` that is not a regular expression, an unknown setting, a key of `repos` that is not `owner/repo` or `owner/*`) leaves only the built-in rule, and the page says why in the box above the status line.

## Inbox sections

The config file's `inbox` setting chooses the repositories the inbox lists and its sections. This one lists three sections, of the repositories of `acme` but `acme/legacy`, and of `oudwins/graphvim`:

```json
{
  "inbox": {
    "repos": ["acme/*", "!acme/legacy", "oudwins/graphvim"],
    "sections": [
      { "id": "attention", "name": "Needs your attention", "author": ["me"], "reviewers": ["none", "approved", "changes_requested", "commented"] },
      { "id": "review", "name": "To review", "description": "Asked of you, and not reviewed since.", "author": ["others"], "myReview": ["requested"] },
      { "id": "waiting", "name": "Waiting on author", "author": ["others"], "myReview": ["changes_requested", "commented"] }
    ]
  }
}
```

- `repos` lists `owner/repo` and `owner/*`, in any letter case; one with a leading `!` leaves those repositories out, whatever the order. A PR of a repository left out, or of none listed, is in no section, snoozed or not. With only `!` entries, every other repository is listed. Left out: every repository.
- `sections` is the sections in order. A PR is in the first one it matches, and is not listed when it matches none: above, PRs you approved. Left out: the four sections above. Snoozed always comes last.
- A section has an `id` (lower-case letters, digits and dashes, not `snoozed`), a `name`, an optional `description` (shown by `K` and the help), and up to four conditions. A PR matches when every condition the section has holds, each by any one of its values. A section with no conditions takes every PR left.
  - `author`: `me` (you wrote the PR) or `others`.
  - `myReview`: where your own review stands: `requested` (asked directly or through a team, and not reviewed since), `approved`, `changes_requested`, `commented` (comments only, or a dismissed verdict) or `none`.
  - `reviewers`: holds when a reviewer other than you and the author, and not a bot, is in one of the states `myReview` takes; `none` holds when there is no such reviewer. A reviewer asked again after reviewing is `requested`.
  - `approval`: whether the PR has the approval it needs: `approved`, `required` (it needs one or more) or `changes_requested`, as GitHub decides it from the branch rules. When GitHub gives no decision (the rules ask for no review), a standing change request by a reviewer other than you and the author (not a bot) makes it `changes_requested`, else an approval `approved`, else `required`. A section `{ "myReview": ["requested"], "approval": ["approved"] }` before one with only `"myReview": ["requested"]` splits optional reviews from the ones a merge waits for.
- The daemon reads this setting again on every read of the inbox. When it is wrong (an unknown key, a bad value, an empty list), the inbox shows the default sections of every repository, and the box above the status line says why. The daemon prepares only the PRs the inbox lists.

## How it is put together

A document is tabs. A tab is a title and an ordered list of blocks. A block type is a schema and guide in the server plus a view in the web, under one name:
`description`, `prose`, `diff`, `highlights`, `pseudocode`, `graph`, `interfaces`, `entities`, `findings`, `suggestions`, `excerpt`, `table`, `section`, `html` (the author's own markup, in a frame sandboxed to scripts whose document loads nothing from the network and cannot reach the page; it can still navigate itself to another address, which no browser setting can stop).

```
apps/server      Go: daemon + CLI. Block schemas (Zog), doc store, GitHub and git access
apps/web         Solid SPA shell: routes, API client, live host, single-file export
apps/storybook   A story for every block type and the inbox
packages/
  protocol       TypeScript types generated from the Go types; no hand-written code
  vim            Modal key engine; no dependencies
  ui             Status line, prompt, palette, help
  graph          Diagram canvas; knows nothing about PRs
  engines        Highlighting, markdown and graph layout, run in a worker
  review         The review surface; no router, API client or engines
  inbox          The home page's inbox; no router or API client
skill/           Agent skill stub (generated from apps/server/internal/skill)
nix/             Package and home-manager module
```

More detail, and the reasons, are in [docs/architecture.html](docs/architecture.html).

## Develop

Needs Go 1.24+, Node 24+ and pnpm 12, or `nix develop`.

```sh
pnpm install
pnpm build                                # writes dist/graphvim
pnpm dev                                  # the daemon from source on :4222 and Vite on :4333, which proxies /api to it
pnpm --filter @graphvim/storybook dev     # Storybook on :6006
pnpm gen                                  # regenerate packages/protocol and the skill copy from Go
pnpm test                                 # package tests, then go test
pnpm typecheck
```

Adding a block type: a folder in `apps/server/internal/catalog/<type>` (schema, guide, register in `catalog/all`), `pnpm gen`, then a view in `packages/review/src/blocks` (the build fails until one is registered) and a story in `apps/storybook/src/blocks`.

After changing `pnpm-lock.yaml` or `go.sum`, update the hashes in `nix/package.nix`.
