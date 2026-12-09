# html

A view you write yourself, as HTML with inline CSS and scripts, for what no
other block can show: a chart of numbers from the PR, a timeline, an
interactive explorer. Prefer the typed blocks: a `graph` for parts and how
they connect, a `table` for a grid, `pseudocode` for logic, `excerpt` for
code. They follow the reviewer's keys, themes and export by themselves.

```json
{
  "type": "html",
  "title": "Retry delays",
  "html": "<svg viewBox=\"0 0 200 60\" width=\"100%\"><rect x=\"0\" y=\"40\" width=\"30\" height=\"20\" fill=\"var(--gv-accent)\"/></svg>",
  "height": 160
}
```

- `html` (required): the markup, at most 256 KiB. It is put in the body of a sandboxed frame.
- `title` (optional): a short label shown above the frame.
- `height` (optional): the frame's height in pixels, 80 to 2000. Left out, the frame grows with its content up to 70% of the window.
- The frame is sandboxed: scripts run, but the document loads nothing from the network (no `fetch`, XHR or WebSocket, no external script, style, font or image; only `data:` and `blob:` URIs), cannot open windows, submit forms or navigate the page, and cannot reach the page around it or its storage. Inline everything a script needs. The frame could still navigate itself to another address, which no sandbox stops; never do that.
- It gets the page's theme: every `--gv-*` CSS variable (`--gv-fg`, `--gv-bg`, `--gv-muted`, `--gv-accent`, `--gv-border`, …) and `color-scheme`, kept current when the reviewer switches between light and dark. Use them rather than fixed colours.
- Size it with CSS (`width: 100%`, a `viewBox` on an SVG); the body has no margin.
- The reviewer reaches it with `Enter` on its title row and leaves with `Escape`.
