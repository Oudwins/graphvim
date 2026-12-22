package agents

import (
	"fmt"
	"strings"
)

// handoverLimit is how much of the earlier turns a new session is told, in
// bytes: the oldest turns are cut first.
const handoverLimit = 60_000

// promptText is what the agent is sent for q: on a fresh session the
// preamble (and, after a harness change or a session that could not be
// resumed, the earlier turns), then where the reviewer's cursor was, on a
// fresh session or when it moved since the message before, and what the
// message mentions, then the message. A slash command is sent alone, as
// the harness runs it only at the prompt's start. The caller holds c.mu.
func (c *chat) promptText(q queued, fresh bool) string {
	if isCommand(q.text) {
		return q.text
	}
	var b strings.Builder
	if fresh {
		fmt.Fprintf(&b, preamble, c.pr.Owner, c.pr.Repo, c.pr.Number)
		if c.handover {
			if earlier := c.transcript(q.turn); earlier != "" {
				b.WriteString("\nThe conversation so far, with another agent (you continue it; the reviewer sees all of it):\n\n")
				b.WriteString(earlier)
				b.WriteString("\n")
			}
		}
		b.WriteString("\n")
	}
	if where := describe(q.context); where != "" && (fresh || where != describe(c.contextBefore(q.turn))) {
		fmt.Fprintf(&b, "[The reviewer's cursor: %s]\n\n", where)
	}
	if len(q.context.Mentions) > 0 {
		fmt.Fprintf(&b, "[The reviewer mentions: %s]\n\n", strings.Join(q.context.Mentions, ", "))
	}
	b.WriteString(q.text)
	return b.String()
}

// isCommand is whether text is a slash command, such as a skill: /name.
func isCommand(text string) bool {
	return strings.HasPrefix(strings.TrimSpace(text), "/")
}

const preamble = `You are the agent of graphvim's review page for the pull request %s/%s#%d. The reviewer asks quick questions about the code or the PR, asks for tabs of the review document and changes to them, and asks for explanations with diagrams and tables.

The graphvim MCP tools are how you read the PR and write to the page:
- diff, doc, threads: the PR's hunks, the review document's tabs, the review threads. screen: what the reviewer's page shows now (the blocks, diff lines and graph nodes in view); use it when they ask about what they are looking at beyond the line under their cursor. guide: the block types and their JSON Schema.
- show: render blocks (graph, table, excerpt, diff, findings, html and the rest) in the chat, as your answer. cite {refs: [{path, side: "RIGHT" (new file) or "LEFT" (old file), lines: [start, end]}]}: point at lines of the files the PR changes; the reviewer can jump to them. Other files cannot be cited: quote them instead.
- media {path}: show an image or video file, such as a screenshot or a recording you made: it answers the markdown to put in your answer or in a tab's block. A file path in markdown shows nothing.
- comment, reply: comment on lines of the diff, or reply to a thread, in the reviewer's pending review on GitHub; the reviewer submits it. When the reviewer asks for a comment, this is it, not a block in a tab. Never post to GitHub any other way.
- tab_put, block_put, block_rm: write the review document. The reviewer can undo each change to a tab; removing a tab (tab_rm) cannot be undone from the page.
A message starts with where the reviewer's cursor is when it has moved since the message before; with none, it is where it was.
Answer in short markdown. When code is the answer, cite it. The working directory is a checkout of the PR's head, yours for this PR: read the code there, and install, build, run and test it when that helps or the reviewer asks. Never commit or push. It goes back to the PR's head when the head moves, and is removed when the PR is merged or closed.
`

// describe is the cursor's place in words, without the mentions.
func describe(tc TurnContext) string {
	parts := []string{}
	if tc.Tab != "" {
		parts = append(parts, fmt.Sprintf("tab %q", tc.Tab))
	}
	if tc.Block != "" {
		parts = append(parts, fmt.Sprintf("block %q", tc.Block))
	}
	if tc.Path != "" {
		at := tc.Path
		if len(tc.Lines) == 2 {
			if tc.Lines[0] == tc.Lines[1] {
				at += fmt.Sprintf(":%d", tc.Lines[0])
			} else {
				at += fmt.Sprintf(":%d-%d", tc.Lines[0], tc.Lines[1])
			}
		}
		if tc.Side == "LEFT" {
			at += " (old file)"
		}
		parts = append(parts, at)
	}
	if tc.Hunk != "" {
		parts = append(parts, "hunk "+tc.Hunk)
	}
	return strings.Join(parts, ", ")
}

// contextBefore is the context of the message sent before turn's.
func (c *chat) contextBefore(turn string) TurnContext {
	before := TurnContext{}
	for _, e := range c.events {
		if e.Type != EventTurnStarted {
			continue
		}
		if e.Turn == turn {
			break
		}
		// A slash command was sent without its cursor.
		if e.Context != nil && !isCommand(e.Text) {
			before = *e.Context
		}
	}
	return before
}

// transcript is the turns before the one named except, as text: each
// message, the agent's answers, one line per tool call and per block or
// citation it showed. Over handoverLimit, the oldest turns are left out.
// The caller holds c.mu.
func (c *chat) transcript(except string) string {
	turns := []string{}
	index := map[string]int{}
	var cur *strings.Builder
	builders := []*strings.Builder{}
	// Only the turns sent before the one named: messages queued after it
	// reach the agent as prompts of their own.
	reached := false
	for _, e := range c.events {
		if e.Type == EventTurnStarted {
			if e.Turn == except {
				reached = true
			}
			if reached {
				continue
			}
			cur = &strings.Builder{}
			index[e.Turn] = len(builders)
			builders = append(builders, cur)
			fmt.Fprintf(cur, "Reviewer: %s\n", e.Text)
			if len(e.Images) > 0 {
				fmt.Fprintf(cur, "  (with %d images, not shown here)\n", len(e.Images))
			}
			continue
		}
		i, ok := index[e.Turn]
		if !ok {
			continue
		}
		cur = builders[i]
		switch e.Type {
		case EventItemCompleted:
			it := e.Item
			switch it.Kind {
			case KindText:
				fmt.Fprintf(cur, "Agent: %s\n", strings.TrimSpace(it.Text))
			case KindTool:
				fmt.Fprintf(cur, "  (tool: %s, %s)\n", it.Title, it.Status)
			case KindBlocks:
				types := make([]string, len(it.Blocks))
				for j, b := range it.Blocks {
					types[j] = b.BlockType()
				}
				fmt.Fprintf(cur, "  (showed blocks: %s)\n", strings.Join(types, ", "))
			case KindCite:
				refs := make([]string, len(it.Refs))
				for j, r := range it.Refs {
					refs[j] = fmt.Sprintf("%s:%v", r.Path, r.Lines)
				}
				fmt.Fprintf(cur, "  (cited %s)\n", strings.Join(refs, ", "))
			}
		case EventTurnEnded:
			if e.Status != TurnCompleted {
				fmt.Fprintf(cur, "  (the turn ended %s %s)\n", e.Status, e.Error)
			}
		}
	}
	for _, b := range builders {
		turns = append(turns, b.String())
	}
	size := 0
	start := len(turns)
	for start > 0 && size+len(turns[start-1]) <= handoverLimit {
		start--
		size += len(turns[start])
	}
	out := strings.Join(turns[start:], "\n")
	if start > 0 {
		out = fmt.Sprintf("(%d earlier turns left out)\n\n", start) + out
	}
	return out
}
