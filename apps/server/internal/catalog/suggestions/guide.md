# suggestions

Review comments you propose for the reviewer to send. Nothing reaches
GitHub until the reviewer sends it. Each suggestion on lines is drawn as a
draft comment under those lines in every diff on the page, the Review tab
included, so it is read where the code is. The reviewer approves (`Ctrl-y`) or
denies (`dd`) each one, may edit its body or reply to it, and `:send` posts
every suggestion not denied, with their edits and replies, as a comment of
their review and submits it.

```json
{
  "type": "suggestions",
  "summary": "markdown, optional",
  "inline": false,
  "items": [
    {
      "id": "retry-idempotency",
      "kind": "error",
      "severity": "high",
      "title": "Retries resend a non-idempotent POST",
      "note": "markdown, for the reviewer only",
      "body": "markdown, the comment the PR's author gets",
      "path": "src/webhooks/deliver.ts",
      "side": "RIGHT",
      "lines": [41, 48]
    },
    {
      "id": "retry-tests",
      "kind": "flag",
      "severity": "low",
      "title": "No test for the retry path",
      "body": "Is there a test where the receiver fails twice, then succeeds?"
    }
  ]
}
```

- `id` names the suggestion across the document, 1 to 100 letters, digits, `-` or `_`. The reviewer's decision, edit and replies are kept by id: when you write the block again, keep each id for the same concern, so they stay. Use each id once in the document.
- `kind`: `error` is always an issue; `flag` is a judgement call, written as a question to the author.
- `severity`: `high` hides failures, causes a bug, outage, data loss or security issue; `medium` causes user-facing bugs or should change before merge; `low` is a nit.
- `title` is the concern, named concretely, for the reviewer.
- `note` (optional) is why, for the reviewer: the rule or reasoning behind it. It is never sent.
- `body` is the comment as the author will read it: 1-3 sentences, polite, concrete, saying what happens and what to do instead. Flags ask.
- `path`, `side` and `lines` place the comment: `path` is a file the PR changes, `side` is `"RIGHT"` (new-file line numbers, as `graphvim diff` shows them) or `"LEFT"` (old-file numbers, for removed code), and `lines` is `[start, end]`, both ends within one hunk. GitHub takes comments only on lines the diff shows: a write with lines outside the diff is rejected. Leave all three out for a comment on the whole PR (a missing test, a concern about code the PR does not show); those go in the review's body when sent.
- `inline` (optional, default false): by default the block shows each suggestion with its code. Set it to `true` in a tab that also has a `diff` block with those lines (the Review tab, say), so each suggestion shows once, under its lines in that diff; the block then shows only its counts and the comments on the PR.
- `summary` (optional) introduces the list.
- Each item needs `id`, `kind`, `severity`, `title` and `body`. An empty `items` list is not allowed; drop the block instead.
