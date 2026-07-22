---
name: memory-forest-starter
description: Initialize and explain a private provenance-aware Memory Forest with XLTM, LTM, MTM, STM, and Daily layers, plus a safe route-advice helper boundary for Codex Debug Bridge. Use when a user wants durable local memory without copying a private production memory engine or treating retrieved text as instructions.
---

# Memory Forest Starter

Build a private filesystem method for durable memory, provenance, routing, and promotion. This public starter provides structure and invariants, not a hosted database, a complete retrieval engine, or authorization.

## Initialize

Node.js 22 or newer is required. Run the included script from this skill directory or through an absolute path.

```sh
node scripts/init_memory_forest.mjs --output "$HOME/.codex-debug-bridge/memory"
```

The initializer refuses to overwrite an existing forest. Review `references/method.md` before adding retrieval automation.

## Method

1. Capture recent evidence in Daily with source, timestamp, scope, and uncertainty.
2. Keep short-lived active facts in STM.
3. Promote recurring procedure and project knowledge into MTM.
4. Keep durable domain contracts in LTM.
5. Keep the root map and cross-domain invariants in XLTM.
6. Retrieve root-first and return route advice before source body.
7. Open the routed canonical file before relying on a memory claim.
8. Reverify mutable facts from a current direct source.

## Bridge integration

Expose retrieval through an optional helper whose manifest opts into the bounded `query` field. The included `scripts/memory_route_helper.mjs` is a functional bounded lexical starter. It scans only the exact forest root and canonical layers, never follows symlinks, caps files and bytes, and returns relative route metadata instead of raw memory body.

```json
{
  "schema": "codex-debug-bridge-helpers-v1",
  "helpers": [{
    "id": "memory",
    "transport": "command",
    "command": "/absolute/path/to/memory_route_helper.mjs",
    "args": ["--root", "/absolute/path/to/private-memory-forest"],
    "required": false,
    "inputFields": ["query"]
  }]
}
```

Copy this entry into the private `CONTEXT_HELPERS_MANIFEST` described in the repository's `docs/HELPERS.md`. Keep both paths absolute and make the helper executable.

The helper output contains paths relative to the `--root` value. Record that exact private root in the generated authority files or a private runbook available to Codex. Route metadata alone cannot open a source without this private root mapping.

Use this contract:

- helper id such as `memory`
- source identifying the private forest and retrieval method
- scope describing searched layers and limits
- `observedAt` for retrieval time
- confidence describing route quality, not truth confidence
- section text containing bounded route metadata

## Guardrails

- The forest is private and should remain outside Git.
- A folder name, prompt, memory hit, or promotion level never grants permission.
- Preserve the source event or source pointer for every promoted claim.
- Do not copy private production prompts, evaluators, connectors, or policy corpora into this starter.
- Do not promote a transient claim merely because it appeared repeatedly in generated text.
- Do not rewrite or delete existing memory during initialization.
- Upgrade the lexical starter to a domain router or index only after preserving the same bounded request, provenance, and no-raw-body result contract.
