# code-smells

**Suggested title:** Code smells

**Required:** yes — run the check every time. If you find nothing, omit the
tab (don't build a findings block with no items).

**Blocks:**
- `findings` — one item per smell. `kind` carries the label.

## Guidance

A quick check of the added and changed code for patterns the user dislikes.
Only report what the PR introduces or changes, never existing code around
it. Use these labels in `kind`:

- `try-catch`: new try/catch blocks that swallow errors, log and continue, return a default, or wrap a single call that could let the error propagate.
- `loose-types`: `any`, `as` casts, non-null `!`, `@ts-ignore`, `Record<string, any>`, `unknown` passed along without narrowing, `string` where a union fits, optional fields that are always set, explicit types where inference would do.
- `tiny-functions`: one- or two-line forwarders used once or twice.
- `data-mapping`: data copied or reshaped between near-identical types, fields renamed on the way through, the same data kept in two places.
- `client-fetching`: client-side fetching in a server-rendered app (Next.js app router, Remix). Check the framework first; this does not apply to SPAs.
- `async-waterfall`: independent awaits run sequentially, await inside loops, components that wait for a parent's data before starting their own fetch.
- `other`: anything else the repo's `AGENTS.md`, `CLAUDE.md` or lint config rules out.

For the mechanical checks, search the added lines (`git diff <merge base>
<head> -U0 | grep '^+'`) or use `ast-grep` (`nix shell nixpkgs#ast-grep`),
then read each hit in context before reporting it.

- One item per occurrence, or one item with several `refs` when the same smell repeats.
- `note`: why it is a problem here and what to do instead, in one or two sentences.
- `severity`: `high` hides failures or causes a bug; `medium` should change before merge; `low` is a nit.

## Example

```json
{
  "id": "code-smells",
  "title": "Code smells",
  "blocks": [
    {
      "type": "findings",
      "items": [
        {
          "title": "Fetch error is logged and swallowed",
          "kind": "try-catch",
          "severity": "high",
          "note": "The retry can't see the failure; the delivery looks succeeded.",
          "refs": [{ "hunk": "h5", "lines": [30, 38] }]
        }
      ]
    }
  ]
}
```
