# architecture

**Suggested title:** Architecture

**Required:** no — build this when the PR changes how modules, services or
components connect in a way the diff doesn't make obvious, or when it adds
several parts that work together. Leave it out for a single instance of an
existing pattern.

**Blocks:**
- `graph` — the graph of the change.

## Guidance

- Nodes are modules, services, jobs, queues, databases, external APIs, pages, components or stores. Aim for 4-15.
- Include the unchanged neighbours that give the change its context, marked `"changed": "unchanged"`.
- Edges show calls or data flow, labelled with what flows or why.
- `group` boxes related nodes.
- Backend: follow the request or job from its entry point through services to storage, queues and external calls.
- Frontend: follow the route or page down the component tree to the hooks, stores and API calls that feed it.

For contracts (schemas, routes, events, exported APIs), use the
`interfaces` recipe instead.

## Example

```json
{
  "id": "architecture",
  "title": "Architecture",
  "blocks": [
    {
      "type": "graph",
      "summary": "Delivery moves from the request path to a queue.",
      "nodes": [
        { "id": "api", "label": "POST /deliver", "kind": "route", "changed": "modified", "description": "enqueues instead of sending", "refs": [{ "hunk": "h1" }] },
        { "id": "queue", "label": "deliveries", "kind": "queue", "changed": "added", "description": "retried on 5xx" },
        { "id": "worker", "label": "Delivery worker", "kind": "consumer", "changed": "added", "description": "sends and retries", "refs": [{ "hunk": "h3" }] }
      ],
      "edges": [
        { "from": "api", "to": "queue", "label": "enqueues" },
        { "from": "queue", "to": "worker", "label": "consumed by" }
      ]
    }
  ]
}
```
