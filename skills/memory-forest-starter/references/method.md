# Memory Forest method

## Layers

- XLTM is the root map and cross-domain contract layer.
- LTM owns durable domain rules and stable knowledge.
- MTM owns active projects, procedures, and medium-horizon operating state.
- STM owns short-lived actionable state and dated implementation evidence.
- Daily is the append-oriented capture layer for recent source-bound events.

The layers represent responsibility and expected lifetime, not truth rank. Every claim still needs provenance and freshness appropriate to its use.

## Provenance fields

Record the smallest useful set:

- source or exact local pointer
- source timestamp and capture timestamp
- scope or bounded window
- observed fact
- derived conclusion, if any
- uncertainty or known evidence limit
- promotion destination and reason

## Retrieval

Start at the root map, infer the likely domain and branch, then search the smallest relevant leaf set. Return path, title, type, line, and routing reason. Open the selected source before using its body as evidence.

## Promotion

Promote only when a fact or rule has a durable owner and is likely to be reused. Preserve the source pointer. Consolidate instead of duplicating. Expire or supersede mutable state explicitly rather than silently treating an older layer as current.

## Bridge boundary

The bridge should receive route advice as helper context. The assistant remains responsible for opening the source, checking freshness, resolving conflicts, and applying current authority. Memory never outranks the current user request or governing instructions.

The included lexical router is intentionally small. It is useful for a fresh private forest and for validating the helper contract. Large forests should replace its bounded scan with an index or domain-first router while retaining relative route output, source provenance, caps, symlink rejection, and canonical-source inspection.
