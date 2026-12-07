# pseudocode

**Suggested title:** Pseudocode

**Required:** no — build this when the PR has backend logic (branches, loops,
async work, state changes, error handling, side effects), especially if that
logic is complex. Leave it out for frontend-only PRs and backend logic the
diff already makes obvious.

**Blocks:**
- `pseudocode` — the PR's logic grouped into sections.

## Guidance

Group by concern, not by file. `title` names the concern. `why` is 1-3
sentences on what the section does and where it sits in the chain, plus
anything easy to miss. Don't narrate the diff line by line.

Order sections and their hunks as in the review flow. Cover every hunk in
the section, in the same order, so the code below reads as the expansion
of the steps above it. 3-15 lines per section.

## Example

```json
{
  "id": "pseudocode",
  "title": "Pseudocode",
  "blocks": [
    {
      "type": "pseudocode",
      "sections": [
        {
          "title": "Retry loop for webhook delivery",
          "why": "Runs when a delivery times out.",
          "pseudocode": [
            "for each pending delivery:",
            "  POST payload with signature header",
            "  on 5xx: schedule retry with backoff"
          ],
          "hunks": ["h3", "h7"]
        }
      ]
    }
  ]
}
```
