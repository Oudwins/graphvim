# description

The PR's description, as GitHub renders it. It has no fields: the text is
read from the PR when its base is built (a prepare, or the page opening a PR
for the first time) and taken again, with the title, whenever the daemon
reads the PR: while the PR's page is open, and right after a comment or
review is sent; otherwise the next time the page is opened or a prepare
runs. An edit to the description marks nothing stale.

```json
{ "type": "description" }
```

Every page already has a Description tab holding this block. Use it in a tab
of your own only when the description belongs next to other blocks.
