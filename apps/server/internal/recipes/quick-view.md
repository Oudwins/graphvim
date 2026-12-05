# quick-view

**Suggested title:** Quick view

**Required:** yes.

**Blocks:**
- `highlights` — the code the reviewer has to read when they don't read the
  whole PR.

## Guidance

The reviewer spot-checks two things above all: that every endpoint is
secure, and that no database call will cause trouble (a query in a loop,
dependent fetches, short intervals). Surface the code they need to read,
changed or not. See the `highlights` block guide for the concerns and the
rules for writing items.

- Group items under `concern`: `outside`, `endpoints`, `data`, `security`, `performance`. Shown in that order.
- You surface code; the reviewer judges it. Don't rate, rank or reassure.
- Order items along the flow: entry point first, storage last.

## Example

```json
{
  "id": "quick-view",
  "title": "Quick view",
  "blocks": [
    {
      "type": "highlights",
      "items": [
        {
          "concern": "endpoints",
          "title": "POST /prompts/batch",
          "note": "Handles batch prompt submissions. Reads `projectId` from the body and writes to `prompts`.",
          "code": [{ "hunk": "h12" }]
        }
      ]
    }
  ]
}
```
