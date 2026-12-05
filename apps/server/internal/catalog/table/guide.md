# table

A simple grid of markdown cells. Use it for anything the reviewer reads row
by row and column by column: a before/after comparison, a mapping between
values, a short enumeration of flags, a compact list of trade-offs. For
items with their own structure (severity, refs, code), use `findings` or
`highlights` instead.

```json
{
  "type": "table",
  "columns": ["Area", "Before", "After"],
  "rows": [
    ["Delivery", "synchronous in request", "queue consumer"],
    ["Retry", "none", "exponential backoff"]
  ]
}
```

- `columns` is the header row. At least one column.
- `rows` is a list of at least one row; each row has one cell per column. Cells are markdown strings.
- Keep cells short: a sentence or two, a code span, a path. Use `prose` for long writing.
