# Prototype: an agent in the PR review (round 2)

Throwaway UI prototype. Nothing here connects to Claude Code, Codex or any
harness: `fake-session.ts` replays scripted turns with timers, and nothing
is written to the daemon.

## The question

Round 1 asked where a chat sits in the review page. The owner liked none
of the four answers (the docked panel came closest) and named three jobs
instead:

1. Quick, simple questions about the code, the PR in general or a
   specific part: what the PR is doing, whether an intuition about the
   code is right.
2. Ask for new tabs or sections, and iterate on them (improve, change,
   fix).
3. A full chat whose answers can render visualizations.

So the question is now: **what UI serves these three jobs together?**

## How to run

With the dev server (`pnpm dev`), open a PR page with `?variant=`:

    http://localhost:3000/pr/<owner>/<repo>/<number>?variant=A

`A`, `B` or `C`; no `variant` is today's page, unchanged. In dev builds a
switcher sits on the middle of the status line: Alt-← / Alt-→ cycle the
variants (not while typing in a field), × goes back to today's page. `g?`
lists every prototype key under "Agent (prototype)".

The fake agent answers by the words of the request:

| Ask | It does |
| --- | --- |
| "What is this PR doing?" | a two-sentence answer |
| "… Is my intuition right?" | **"Partly"**, with three cited diff lines |
| anything else, quickly | a short answer about the block under the cursor |
| "Make me a tab that explains the data flow" | writes a draft tab: prose, a graph diagram, a steps table, the entry code |
| "make the diagram show the retry path" | version 2: only the diagram changes |
| "shorter, bullet points" | version 3: bullets, the table removed |
| "add a section to the existing Review tab" | appends a findings section to the document's Review tab |
| "Show the change at a glance" | a rich answer: a diagram, a table, highlighted code, a small diff |
| "find bugs", "draft the review", "why could CI fail" | round 1's turns: approval, plan, question, error + retry |

## The three variants

Each covers all three jobs; they differ in where each job lives.

| | A — Docked panel | B — Chat as a tab | C — Canvas |
| --- | --- | --- | --- |
| Quick question | composer at the panel's foot (`ga`), compact answer card above it | popover under the cursor's row (`ga`), answers in place | spotlight overlay (`⌘/` / `Ctrl-/` / `ga`), answers inside |
| Tab writing | the tab opens in the main area, history in the panel | draft tabs in the tab bar ("· draft v2"), history bar at the foot | a narrow chat column beside the tab (the canvas), history at its top |
| Full chat | the panel widens (`gA`) | the "Chat" tab, part of the document | a full-screen view (`gA`) |

**A — Docked panel.** The round-1 panel the owner half liked, redesigned.
Narrow (400 px), its composer asks quick questions: the answer comes back
as a compact card right above the composer, with its cited lines (`go`
jumps to the next one in the diff), `Esc` dismisses it, `gm` takes the
exchange into the full chat. When the agent writes or changes a tab, the
tab opens in the main area with the changed blocks marked, and the panel
shows the tab's history (v1 v2 v3, undo, before/after, keep, discard)
above the conversation. `gA` widens the panel into the full chat (55 % of
the page; a tab the agent then writes narrows it again, to give the tab
room), answers rendered as document blocks; again, it hides.

**B — Chat as a tab.** The full chat is a tab of the review itself,
"Chat", after the document's tabs: `gt` / `⌘n` reach it like any tab. Each
exchange is a section block of the document, rendered by the review's own
views, so `j`/`k`, folds, `]]` and search work in the chat; `i` types a
message there. Quick questions open a popover anchored under the cursor's
row (`ga`): it answers in place, `Esc` closes it, `gm` sends the exchange
on into the Chat tab (`⌃↵` asks there directly). The popover sits to the
right of the code, level with the row, and follows the cursor (`go`). Tabs the agent writes
appear in the tab bar titled "· draft" (with the version) until kept
(`gk`); a history bar at the foot of a draft tab has undo, before/after,
keep, discard. `gA` goes to the Chat tab and back.

**C — Canvas.** After Claude's artifacts and ChatGPT's canvas. Quick
questions use a spotlight overlay (`⌘/` or `Ctrl-/`, also `ga`) that
answers inside itself; `Tab` or `gm` expands it into the full chat. When a
tab is being written or changed, a narrow chat column opens beside it (the
canvas): the tab updates live as you ask for changes, the changes marked,
with the version history (v1 v2 v3, undo, before/after, keep) at the
column's top; `i`
types in the column. `gA` cycles canvas → full-screen chat → off; `Esc`
leaves the full-screen chat (for the canvas when a tab is open) and closes
the canvas. `go` from the spotlight closes it, so the cited line shows;
while the full chat covers the review, the review's keys are held back.

### Shared, in every variant

- **One history**: a quick question stays where it was asked, but a
  request to write a tab or for a rich answer, wherever it is typed, goes
  to the main chat, so the conversation behind every tab is in one place
  (A shows it in the panel, B in the Chat tab, C in the canvas column or
  the full chat).
- **Context chips** on every question: the PR, the tab, the file, the
  hunk, the selection (`V` before asking).
- **Citations**: an answer can cite diff lines (code, not comments); each
  is a link, and `go` jumps to the next one of the newest cited answer in
  the diff (switching tab if needed).
- **The agent's questions**: `g1`–`g9` answer them, in every variant.
- **Routing**: one place decides where a question goes (quick, a tab
  being written, a rich answer); a word like "diagram" in a question only
  revises a tab together with an editing verb.
- **Tab authoring**: the agent's tabs are data in the document's own
  format (tabs of blocks: prose, section, graph, table, excerpt, diff,
  findings), built from the loaded PR's files and hunks, and rendered by
  the review's own block views. Each version records the blocks it
  changed; the changed blocks are marked in the page (a bar, a tint, a
  dashed outline; the history bar says how many changed or were removed)
  and the page scrolls to the start of the first; version 1 of a new tab
  is not marked (it is all new), nor is a kept version. A revision goes to the new tab shown
  or the last one written, never to a document tab the agent only added a
  section to; a kept tab the agent changes again is a draft again. Keys on a draft tab: `u` / `Ctrl-r` previous
  / next version, `gb` before/after, `gk` keep, `gX` discard.
- **One renderer**: chat answers are document blocks too (their text a
  prose block, then diagrams, tables, code, diffs), rendered by the same
  views (`ReviewProvider` + `Blocks`), so there is one source of truth for
  rendering. Any answer, or one block of it, can be pinned as a tab (`gP`,
  or the "pin" buttons), which starts the authoring loop.
- **Secondary**, as in round 1: harness and model pickers (Claude Code /
  Codex / other harness; `gH` cycles), streaming, one-line tool-call
  summaries, approvals (`gy` / `gn`), stop (`gs`), error and retry (`gr`).

## What a real version would write, and where

Nothing is saved here: the agent's tabs live in an overlay over the
document the page loaded (`overlay.ts`), gone on reload. A real version
would write them the way the review doc skill does today: `graphvim tab
put <pr> <file>` for a new tab and `graphvim block put|mv|rm` for an edit,
into the daemon's per-PR document store, where every write is validated
against the whole document (a block id already used anywhere is rejected,
so the agent's block ids would need a namespace). Drafts would need a
state the store does not have yet: either kept beside the document until
"keep" turns them into a `tab put`, or written with a draft flag the page
shows and the export leaves out. The chat itself (B's Chat tab) would stay
out of the document.

## What t3code, artifacts and canvas lend

- **t3code**: the thread timeline with collapsed tool calls, the pending
  approval panel, plan mode, interrupt, the provider/model picker, context
  chips, the urgency-sorted thread list (round 1).
- **Claude's artifacts**: an answer becomes a separate, versioned object
  beside the chat (C's canvas, every variant's draft tabs, "pin as tab").
- **ChatGPT's canvas**: editing that object by conversation beside it,
  with version arrows and "show changes" (C; A's and B's history bars).
- **Spotlight / ⌘K launchers**: C's quick question overlay.

## What a real harness adapter has to provide

From t3code's `providerRuntime` contract (canonical events it maps Claude
Code, Codex and ACP harnesses into): session and turn lifecycle (started,
completed, aborted), items (user and assistant messages, reasoning, plan,
command execution, file change, file read / search, error) with content
deltas for streaming, requests for approvals and user input with their
decisions, runtime errors with whether the turn can be retried, and
interrupt. On top of that, these jobs need: the context of a question
(PR, tab, file, hunk, selection), citations as structured data (path,
line, hunk) rather than text, and the agent's document edits as tool calls
that produce blocks in the document format, so the page can show them as
drafts and versions.

## Round 1, in short

Round 1 compared four placements (a docked panel, a vim command line,
threads inline in the review, a full agent-sessions view); a council of
four models ranked the inline threads first and the vim command line
last. What carried over: answers anchored to the code they are about and
citing it; review-native outcomes (a suggestion, a comment); requests
shown before they are answered (no blind approvals); the urgency-sorted
list; keys that never shadow the review's own unless scoped.

## Council review (round 2)

Four models (Claude Opus 5.5, GPT 6.2 Sol, GLM 5.3, Gemini 4 Neon)
reviewed the variants against the three jobs, read-only, in three rounds;
the final report has the scores per job and the findings applied and
rejected. Where they ended up:

- Job 1, quick questions: B's popover by the cursor was rated best by
  most (it sits by the code it answers about); C's spotlight covers that
  code; A's card is far from it.
- Job 2, tabs: C's canvas column and A's panel beside the tab being
  written beat B, where the conversation is on another tab.
- Job 3, full chat: split; B's chat as a document tab (vim keys, folds,
  search for free) against A's wide panel and C's full-screen view.
- What they would build: a mix, every time. Most often B's popover for
  quick questions with a conversation beside the tab being written (C's
  canvas column or A's panel) for tabs, and either B's Chat tab or A's
  wide panel for the full chat.

## Notes from building it

- No change was needed in `packages/review` for the draft tabs: the
  prototype wraps the page's host (`overlay.ts`) so the review renders the
  agent's tabs and edits like its own, and finds a block's element by the
  keys the review gives its rows (`tab/block…`) to mark changes. The one
  change there is still round 1's optional `onEngine` prop on `Review`.
- Solid 2 refuses signal writes during render and `onCleanup` in a ref or
  in `onSettled` (return the cleanup instead); a crash in a variant takes
  the whole page down, so a real version wants an error boundary.

## Verdict

(for the owner)
