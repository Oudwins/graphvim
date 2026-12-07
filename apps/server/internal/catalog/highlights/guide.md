# highlights

The code the reviewer has to read when they don't read the whole PR. A change
that stays inside its feature can be refactored later without touching
anything else. What needs a human's eyes is where it reaches outside the
feature, exposes an endpoint, touches the database, sits on a security
boundary or runs often. The reviewer spot-checks two things above all: that
every endpoint is secure, and that no database call will cause trouble (a
query in a loop, dependent fetches, short intervals). This block collects
that code, changed or not, so the reviewer can read and judge it.

You surface code; the reviewer judges it. Don't rate, rank or reassure: no
severities, no "this is fine", no "looks safe". Captions state facts. Flags
point at something you saw.

```json
{
  "type": "highlights",
  "summary": "markdown, optional",
  "items": [
    {
      "concern": "outside | endpoints | data | security | performance",
      "title": "POST /prompts/batch handler",
      "note": "markdown: what the code is, when it runs, what it touches",
      "flag": "markdown, optional: something the reviewer should look at",
      "code": [
        { "hunk": "h12", "lines": [40, 66] },
        { "path": "src/auth/gate.ts", "lines": [10, 32], "side": "head" }
      ]
    }
  ]
}
```

- The feature is the code this PR adds plus the existing code only it uses. Existing code with other callers counts as `outside`.
- `summary`: where the feature lives and, in a sentence, how much reaches outside it.
- Each item needs `concern`, `title`, `note` and `code`. At least one item.
- `concern` is one of `outside`, `endpoints`, `data`, `security` or `performance`, and groups items into sections, shown in that order.
- `title` names the code: a route, function, query, migration or component.
- `note` is facts only: what the code does, what triggers it, how often, what it reads and writes, who else uses it. Say so when something is inferred.
- `flag` is optional: an observation, not a verdict. "`projectId` comes from the query string and is not checked against the prompt's project" rather than "insecure".
- `code` is what the reviewer reads, at least one entry: hunk refs (`{ "hunk": "h3", "lines": [12, 20] }`, lines in new-file order; omit `lines` for the whole hunk) for changed code and `{ "path", "lines": [start, end], "side": "head" | "base" }` (`side` defaults to `head`) for code the PR doesn't change. Use several entries when the lines that matter are far apart; one Code entry may be only unchanged code.
- Leave out test files and client-side cache plumbing. Order endpoints, data, security and performance items along the flow: entry point first, storage last.
