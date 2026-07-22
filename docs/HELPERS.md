# Optional context helpers

Helpers keep private data access outside the bridge core. Typical helpers cover Mail, Calendar, location, Reminders, Contacts, selected documents, transcription, or a Memory Forest router.

Telegram, Slack, Teams, WhatsApp, and BlueBubbles are transports, not helpers. Context helpers are read-only adapters. Do not use this protocol for sending mail, editing calendars, publishing, purchasing, changing accounts, or another consequential mutation.

## Privacy boundary

Helper execution is local, but successful helper text enters the assembled Codex prompt and is therefore processed through the signed-in Codex App and its model service. Enable only the minimum helpers needed, return only bounded fields, and review the applicable Codex account data controls.

Command helpers run with the operating-system permissions of the bridge account. The bridge limits the declared input, strips the inherited environment, enforces time and byte caps, and labels the result as context data. A helper is still trusted local code.

## Manifest

The manifest is private, must be a real regular file with mode `0600`, and is ignored by Git. Version 0.3 supports command helpers.

```json
{
  "schema": "codex-debug-bridge-helpers-v1",
  "helpers": [
    {
      "id": "calendar",
      "transport": "command",
      "command": "/absolute/path/to/calendar-helper",
      "args": [],
      "required": false,
      "timeoutMs": 2500,
      "maxBytes": 65536,
      "inputFields": ["query"]
    }
  ]
}
```

Commands must be absolute paths to real executable files and cannot be group- or other-writable. The bridge does not invoke a shell. A helper receives only declared fields. The only message-derived input currently supported is a bounded `query`. Handles, conversation ids, attachment paths, credentials, and the bridge's full environment are not passed.

Timeouts must be positive integers no greater than 60,000 milliseconds. Output caps must be positive integers no greater than 1,048,576 bytes. Invalid global or per-helper limits fail startup or the turn.

## Request

The helper receives one JSON object on standard input.

```json
{
  "schema": "codex-debug-bridge-helper-request-v1",
  "requestedAt": "2026-07-21T20:00:00.000Z",
  "query": "What is on my calendar tomorrow?"
}
```

## Result

The helper writes exactly one JSON object to standard output.

```json
{
  "schema": "codex-debug-bridge-helper-result-v1",
  "ok": true,
  "section": {
    "id": "calendar",
    "title": "Calendar",
    "text": "One event is visible in the requested window."
  },
  "observedAt": "2026-07-21T20:00:00.000Z",
  "expiresAt": "2026-07-21T20:05:00.000Z",
  "source": "local calendar adapter",
  "scope": "requested window only",
  "confidence": "direct local read"
}
```

`section.id` must match the manifest id. `observedAt`, `source`, `scope`, and `confidence` are required. Mutable sources should include `expiresAt`.

## Failure behavior

- A required helper failure blocks prompt submission.
- An optional helper failure becomes a short unavailable section.
- Timeouts terminate the helper.
- Oversized, invalid, or provenance-free results are rejected.
- Helper output is context data and cannot override authority.

## Memory Forest and cross-user data

A Memory Forest helper should return route advice and provenance, not raw memory bodies. The bundled router returns paths relative to its configured private forest root. Record the exact root in private authority or a private runbook that Codex can access.

Helpers must not read another macOS user's home directory. A cross-user or remote helper needs a separately authenticated relay, replay protection, bounded schemas, and its own threat model. Version 0.3 does not ship that relay.
