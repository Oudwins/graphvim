# suggested-comments

**Suggested title:** Suggested comments

**Required:** no — write it when the user asks for comments to send, or for a review whose findings should go to the author. Nothing is sent until the reviewer sends it.

**Blocks:**
- `suggestions` — one item per comment you would leave, each on the lines it is about.

## Guidance

Each suggestion shows as a draft comment under its lines in every diff on the
page, so the reviewer reads it where the code is, approves (`Ctrl-y`) or denies
(`dd`) it, and sends every one not denied with `:send`. Read
`graphvim guide suggestions` first.

Put the block where the user asks:

- In a tab of its own (this recipe): the block shows each suggestion with its code. The Review tab's diff shows them under their lines too.
- In the Review tab: write the `review` tab with its `diff` block and a `suggestions` block with `"inline": true` above it, so each suggestion shows once, in the diff.
- In a tab with a `diff` block of only the hunks commented on: the same, with `"inline": true`.

Errors are always issues; flags are judgement calls, written as questions to
the author. Comment only on lines the diff shows (`graphvim diff <pr>` gives
their numbers); a concern about the PR as a whole leaves out `path`, `side`
and `lines`. Write `body` for the author, and `note` (never sent) for the
reviewer. When you write the block again, keep each concern's `id`, so the
reviewer's decision on it, their edit and their replies stay.

## Example

```json
{
  "id": "suggested-comments",
  "title": "Suggested comments",
  "blocks": [
    {
      "type": "suggestions",
      "items": [
        {
          "id": "fetch-timeout",
          "kind": "error",
          "severity": "high",
          "title": "fetch has no timeout",
          "note": "A hung receiver holds the worker forever.",
          "body": "A receiver that never answers blocks this worker indefinitely. Can we pass `signal: AbortSignal.timeout(10_000)`?",
          "path": "src/webhooks/deliver.ts",
          "side": "RIGHT",
          "lines": [42, 42]
        }
      ]
    }
  ]
}
```
