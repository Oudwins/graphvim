# interfaces

A graph of the contracts this PR adds or changes: the seams other code,
services or stored data depend on. Code behind a good contract can be
refactored later without touching anything else, so this block is where the
reviewer checks what is expensive to get wrong. Internals stay out.

```json
{
  "type": "interfaces",
  "summary": "markdown, optional",
  "nodes": [
    {
      "id": "delivery-event",
      "label": "webhook.delivery.requested",
      "kind": "event",
      "tier": "stored-or-wire",
      "group": "src/webhooks/",
      "changed": "modified",
      "description": "markdown",
      "signature": "type DeliveryRequested = { endpointId: string; payload: unknown; attempt: number }",
      "previousSignature": "type DeliveryRequested = { endpointId: string; payload: unknown }",
      "refs": [{ "hunk": "h3", "lines": [12, 40] }],
      "types": [{ "id": "delivery-mode", "expanded": [] }]
    }
  ],
  "edges": [{ "from": "api-route", "to": "delivery-event", "label": "emits" }],
  "types": [
    {
      "id": "delivery-mode",
      "name": "DeliveryMode",
      "source": { "path": "src/webhooks/types.ts", "line": 3, "side": "head" },
      "type": "\"immediate\" | \"queued\""
    }
  ]
}
```

## What is a contract

An interface is a contract when changing its shape would force changes in
code, services or data outside the part of the codebase that owns it. Judge
by that blast radius, not by whether it is exported.

`tier`:
- `stored-or-wire`: shapes that outlive one deploy or cross a process.
  Database and CMS schemas, migrations and generated types; HTTP routes with
  their request and response shapes; events, queue and job payloads; URLs,
  env and config keys; a package's public API.
- `cross-feature`: in-process interfaces used by unrelated code. A component,
  hook, function or type that a different feature imports, renders or calls.

Not contracts: helpers, sub-components, private types and the steps of one
job or flow that only their own feature uses. Those are reviewed in the diff.

## Fields

- At least one node. Each node needs `id`, `label`, `tier`, `changed` (`added`, `modified`, `removed` or `unchanged`) and `description`, and each edge `from` and `to`. `kind`, `group`, `signature`, `previousSignature`, `pseudocode`, `refs`, `types`, `edges` and an edge's `label` are optional.
- Nodes are contracts. Include every contract the PR adds, changes or removes. Add an `unchanged` contract only when the PR starts depending on it or when it explains a changed one.
- `signature` is the contract as declared at the head commit (before the PR for removed ones), in the file's language. Trim it to the contract itself; cards show up to 12 lines of up to 72 characters.
- `previousSignature`: for a `modified` contract, the same declaration at the base commit. Leave it out for added, removed and unchanged ones.
- `description`: what the contract is for, what changed in it, and what its callers or consumers must now do differently.
- Edges go from the user of a contract to the contract, labelled with the relationship ("calls", "renders", "emits", "consumes", "reads", "writes", "implements").
- `summary`: one or two sentences on which seams the PR touches, naming the `stored-or-wire` ones first.

## Referenced types

Put referenced definitions in the block's top-level `types` array, once per
source identity. Each node lists the definitions its signature uses in
`types`, ordered by relevance.

- Each definition needs `id`, `name` and `source` with `path` and `line`; each type reference on a node needs `id`, naming a definition in `types`.
- Give each definition either `type` (a resolved alias, union or function type) or `fields` (every top-level object property). Preserve literal values, optional properties, nullability and union branches.
- A short one-line alias shows its value beside its name in the signature, so the card reads `type: FlowRunResultType = "image" | "video" | "audio"`. `inline` defaults to `true`; set `"inline": false` on an alias too long or noisy for that.
- Nested objects start collapsed except branches needed to understand the PR. Set `"expanded": ["outputs", "request.headers"]` on the node's type reference.
- Read definitions from the reviewed commits. `source` points to the exact file and declaration line; `side` defaults to `head`, or is `base` for a removed definition. Sources are checked against the checkout, so a block with `types` needs `graphvim prepare --repo <checkout>`, as excerpts do. Supply `previous: { "type": "..." }` or `previous: { "fields": [...] }` when an existing definition changes.
