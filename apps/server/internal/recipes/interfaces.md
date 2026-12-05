# interfaces

**Suggested title:** Interfaces

**Required:** no — build this when contracts change: stored or wire shapes
(schemas, routes, events, config), or interfaces unrelated code uses.

**Blocks:**
- `interfaces` — the graph of contracts.

## Guidance

An interface is a contract when changing its shape would force changes in
code, services or data outside the part of the codebase that owns it.

`tier` is `stored-or-wire` (outlives one deploy or crosses a process) or
`cross-feature` (in-process, used by unrelated code).

- Give each node's `signature` as declared at the head commit, in the file's language. Trim it to the contract itself; cards show up to 12 lines of up to 72 characters.
- `previousSignature` is the same declaration at the base, for a `modified` node only.
- Edges go from the user of a contract to the contract, labelled with the relationship: "calls", "renders", "emits", "consumes", "reads", "writes", "implements".
- Put referenced type definitions in the block's top-level `types` array, once per source identity. Each node lists the definitions its signature uses in its own `types` list.

## Example

```json
{
  "id": "interfaces",
  "title": "Interfaces",
  "blocks": [
    {
      "type": "interfaces",
      "nodes": [
        {
          "id": "delivery-event",
          "label": "webhook.delivery.requested",
          "kind": "event",
          "tier": "stored-or-wire",
          "group": "src/webhooks/",
          "changed": "modified",
          "description": "Consumers now see an attempt counter.",
          "signature": "type DeliveryRequested = { endpointId: string; payload: unknown; attempt: number }",
          "previousSignature": "type DeliveryRequested = { endpointId: string; payload: unknown }",
          "refs": [{ "hunk": "h3", "lines": [12, 40] }]
        }
      ],
      "edges": [{ "from": "delivery-event", "to": "delivery-event" }],
      "types": []
    }
  ]
}
```
