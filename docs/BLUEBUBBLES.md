# BlueBubbles integration

## Standard route

The recommended iMessage route uses BlueBubbles Server's standard REST API and New Messages webhook. It supports inbound messages, normal text replies, bounded attachment downloads, review delivery, and the core Codex App flow without requiring BlueBubbles Private API.

Official setup references:

- https://bluebubbles.app/install
- https://docs.bluebubbles.app/server/developer-guides/rest-api-and-webhooks

## Required values

```dotenv
BLUEBUBBLES_ENABLED=true
BLUEBUBBLES_BASE_URL=http://127.0.0.1:1234
BLUEBUBBLES_PASSWORD=YOUR_SERVER_PASSWORD
BLUEBUBBLES_WEBHOOK_SECRET=YOUR_SEPARATE_RANDOM_SECRET
ALLOWED_CHAT_GUIDS=ONE_EXACT_CHAT_GUID
ALLOWED_HANDLES=ONE_EXACT_OWNER_HANDLE
```

Both allowlists are required. The chat binds one conversation and the handle binds one owner inside it. The server password and bridge webhook secret must be different values.

Send one private test message, then inspect it through BlueBubbles Server's authenticated REST API, the authenticated Postman collection, or a temporary private local New Messages webhook. Copy `data.chats[0].guid` as the chat GUID and the exact sender handle as the owner. Do not guess from the visible chat title and do not publish the payload. The bridge deliberately has no open discovery mode or rejected-identifier log.

The bridge rechecks both current allowlists again before sending a pending or automatic reply. A pending reply created under an older chat or handle configuration fails closed after the allowlist changes.

Add a New Messages webhook that targets:

```text
http://127.0.0.1:3099/webhook/bluebubbles?token=YOUR_SEPARATE_RANDOM_SECRET
```

When custom headers are available, prefer `x-bridge-webhook-token` and omit the query token. Keep the bridge and BlueBubbles ports on loopback.

Authenticated operator routes recheck the exact configured chat before every action. Attachment send, voice send, and audio transcription accept only real regular non-symlink files under `ATTACHMENT_DIR`; generated attachments use only the documented generated-file roots. Manual attachment downloads choose their own destination under `ATTACHMENT_DIR`, and the requested attachment GUID must already have been observed on an allowed message. Direct FaceTime operator routes are disabled in the public personal release.

## Connection checklist

1. Run `npm run probe:bluebubbles` and confirm the configured REST credentials work.
2. Start the bridge in review mode.
3. Send from the exact owner handle into the exact chat GUID.
4. Confirm one pending result appears.
5. Confirm a different handle in the same chat is ignored.
6. Confirm the same owner in another chat is ignored.
7. Deliver the pending result once and verify it appears in the exact target chat.

BlueBubbles inbound duplicate detection is a ten-minute process-memory cache in version 0.3. A bridge restart clears that cache. Before replaying the same webhook payload after restart, inspect the dedicated Codex App task and `/pending` so the same request is not submitted twice.

## Optional Private API and paired forks

Exact-message read or played receipts and richer metadata can use paired experimental BlueBubbles forks maintained separately from this repository.

- Server branch, https://github.com/hyungchulc/bluebubbles-server/tree/aria/played-receipts
- Inspected server commit, `68d602c2dbc36be617f0d819a86d2342c5819bc4`
- Helper branch, https://github.com/hyungchulc/bluebubbles-helper/tree/aria/played-receipts
- Inspected helper commit, `19fe4ddad7907ea447c5262d27db7dc585768a1d`

Install those components as one pinned pair and read each fork's patch and build records. Do not mix arbitrary server and helper revisions.

BlueBubbles Private API installation can require disabling System Integrity Protection and Library Validation. That materially weakens macOS protections and is not required for the standard bridge.

Official warning and installation guide:

https://docs.bluebubbles.app/private-api/installation

The paired forks retain upstream Apache-2.0 licensing. Codex Debug Bridge is
separate GPLv3-licensed integration code.
