# at-a-glance

**Suggested title:** At a glance

**Required:** yes — build this for every review unless the user asks for a
narrowly scoped one.

**Blocks:**
- `prose` — one short paragraph on the problem being solved and how things
  behaved before.

## Guidance

What the PR does and why, readable in under a minute.

Take the problem statement from the PR description and linked issues. If
they don't say, infer it from the code and say that it is inferred. One
short paragraph, GitHub-flavoured markdown. Put paths, symbols, routes and
flags in backticks.

## Example

```json
{
  "id": "at-a-glance",
  "title": "At a glance",
  "blocks": [
    { "type": "prose", "markdown": "Webhook delivery was happening on the request path, blocking the response until every endpoint replied. This PR moves it to a queue consumer with retries." }
  ]
}
```
