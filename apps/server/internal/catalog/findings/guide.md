# findings

One list of concerns the reviewer should check, with severities. Used for
code smells, performance and risks. Each item is small and points at the
code that shows it.

```json
{
  "type": "findings",
  "summary": "markdown, optional",
  "items": [
    {
      "title": "Migration locks the deliveries table",
      "kind": "data",
      "severity": "high",
      "note": "markdown",
      "refs": [{ "hunk": "h2" }]
    }
  ]
}
```

- `kind` is an optional free-text label used only to group the tab. Keep it short. For a code-smells block, use these labels: `try-catch` (new try/catch that swallows errors, logs and continues, returns a default, or wraps a single call that could let the error propagate); `loose-types` (`any`, `as` casts, non-null `!`, `@ts-ignore`, `Record<string, any>`); `tiny-functions` (one- or two-line forwarders with no explanation); `data-mapping` (data copied or reshaped between near-identical types); `client-fetching` (client-side fetching in an app that renders on the server); `async-waterfall` (independent `await`s run sequentially, `await` inside loops, components that wait for a parent's data before starting their own fetch); `other`. For a risks block, use labels like `data`, `rollout`, `correctness`, `security`, `blast-radius`, `gaps`. For a performance block, use labels like `query`, `rendering`, `bundle`.
- `severity`: `high` hides failures, causes a bug, outage, data loss or security issue; `medium` causes user-facing bugs or should change before merge; `low` is a nit.
- `title` is the concern, named concretely, not the fix.
- `note` is 1-3 sentences: what the problem is, where it happens, and what to do instead. Give counts or scale where you can work them out ("1 + N sequential reads per request, N = rows in `projects` for the org"). Say so when something is inferred.
- `refs` (optional) points at the code the finding is about.
- Code smells: only report what the PR introduces or changes, never existing code around it. For the mechanical checks, search the added lines (`git diff <merge base> <head> -U0 | grep '^+'`) or use `ast-grep`, then read each hit in context.
- Performance: backend N+1, new queries without an index, unbounded queries or missing pagination, I/O inside loops, missing timeouts; frontend re-renders from unstable props or context, large lists, bundle size, request waterfalls, heavy main-thread work. Leave out micro-optimisations that don't change behaviour at realistic sizes.
- Risks: data (migrations that are slow, lock, can't be rolled back, need a backfill); rollout (deploy order, old clients, flags, secrets); correctness (races, non-idempotent retries, partial failures, time zones); security (missing auth checks, unvalidated input, secrets in code or logs); blast radius; gaps (changed behaviour without tests, missing logs or metrics).
- Each item needs `title`, `severity` and `note`.
- An empty `items` list is not allowed; drop the block instead.
