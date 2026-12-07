# performance

**Suggested title:** Performance

**Required:** no — build this when queries, hot paths, loops doing I/O,
rendering of large lists, bundle size or caching change.

**Blocks:**
- `findings` — one item per concern. `kind` carries a label like `query`,
  `rendering`, `bundle`.

## Guidance

- Backend: N+1 queries, new queries without an index, unbounded queries or missing pagination, I/O inside loops, large payloads, slow work on the request path that could be deferred, missing timeouts on external calls.
- Frontend: re-renders from unstable props or context, rendering of large lists, new dependencies or large imports added to the bundle, request waterfalls, heavy computation on the main thread, layout thrashing.
- `note`: what happens, at what size it starts to matter (rows, items, requests per second), and the cheapest fix. Estimate from the code; say when you can't tell how large the input gets.
- Leave out micro-optimisations that don't change behaviour at realistic sizes.
- Omit the tab when there is nothing to report.

## Example

```json
{
  "id": "performance",
  "title": "Performance",
  "blocks": [
    {
      "type": "findings",
      "items": [
        {
          "title": "One query per delivery when listing endpoints",
          "kind": "query",
          "severity": "medium",
          "note": "N sequential reads per request. Matters past ~50 endpoints. Join or batch.",
          "refs": [{ "hunk": "h7" }]
        }
      ]
    }
  ]
}
```
