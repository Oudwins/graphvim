# section

A titled container of other blocks. Use it to group a lead-in and the
blocks it introduces so the tab is scannable, for example a `prose` block
plus the `excerpt` and `findings` blocks that back it up. Sections may not
contain other sections.

```json
{
  "type": "section",
  "title": "Delivery path",
  "blocks": [
    { "type": "prose", "markdown": "Delivery moves from the request path to a queue." },
    { "type": "diff", "hunks": ["h3", "h7"] }
  ]
}
```

- `title` is required: a short heading, plain text.
- `blocks` is at least one block of any other type.
- Nesting a section inside a section is rejected.
