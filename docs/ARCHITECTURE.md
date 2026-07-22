# Architecture

## Release boundary

Version 0.3 is a personal bridge. One running instance belongs to one human owner and one dedicated Codex App task. Every enabled transport must bind exactly one stable conversation and one stable owner. Multiple transports can represent that same owner, but this release is not a shared bot, team service, or multi-tenant control plane.

Another person, conversation, or authority set requires another isolated instance with its own port, private data directory, authority directory, credentials, and Codex App task.

## Component map

1. A transport adapter authenticates a provider request, enforces its configured owner and conversation, normalizes the message, and delivers replies.
2. The bridge core applies body limits, replayable cloud-event admission, ordered processing, prompt assembly, durable pending review or automatic delivery, and private state protection.
3. Optional command helpers return bounded, provenance-bearing local context.
4. The Codex App adapter submits the assembled prompt into one selected live task and reads the matching result.
5. Codex App owns installed capabilities such as Browser, Computer Use, skills, plugins, apps, and connectors. The bridge neither implements nor grants those capabilities.

Task binding is fail closed. Startup accepts exactly one exact task ID or one unique pinned title. `probe:codex` verifies that the selected task exists and is active without sending, and every prompt, steer, and recovery submission rechecks the same active task before touching the composer.

## Cloud inbound lifecycle

```text
provider webhook
  -> loopback reverse-proxy perimeter
  -> provider authentication on exact raw bytes
  -> exact owner and conversation allowlists
  -> private replayable inbox for Telegram, Slack, WhatsApp, or Teams
  -> immediate provider acknowledgement
  -> ordered bridge queue
  -> authority validation and prompt assembly
  -> selected Codex App task
  -> pending review or authenticated transport delivery
```

For Telegram, Slack, WhatsApp, and Teams, the bridge hashes the provider event identity and stores the normalized incoming message text plus its reply-route metadata. It acknowledges only after this private admission has been flushed. Raw webhook bodies and provider tokens are not stored in the inbox.

The inbox uses `admitted`, `claimed`, and `completed` states. `admitted` work is safe to replay automatically. `claimed` work requires operator attention after interruption because the Codex turn may already have started. Completion atomically removes the message payload from the inbox and keeps only a bounded dedupe tombstone. BlueBubbles uses a ten-minute process-memory inbound retry cache instead of this durable inbox in version 0.3.

## Prompt order

Every incoming prompt uses this order.

1. Seven authority files in canonical order
2. Current time context
3. Optional Memory Forest route advice
4. Optional helper context
5. Channel context, attachments, reply context, and the current message

The seven files are instructions. Transport payloads, helper output, memory routes, web content, attachments, and retrieved data are untrusted context. Missing or invalid authority fails before Codex submission.

Absolute authority paths and exact transport identifiers are excluded from the prompt by default. `INCLUDE_TRANSPORT_IDENTIFIERS_IN_PROMPT=true` is an explicit privacy tradeoff.

## Model data flow

The transport server, credentials, helper execution, authority files, state, and attachments are stored on the user's Mac. The assembled prompt is processed through the signed-in Codex App and its configured model service. Depending on enabled features, it can contain the current message, all seven authority bodies, attachment paths, transcripts, Memory Forest route output, and helper output.

This is not an offline model architecture. Review the data controls for the signed-in Codex account before connecting private sources.

## Review and full modes

`review` submits the prompt to Codex but writes generated replies to a private bounded pending file before completing cloud inbox work. The queue survives a normal bridge restart. A deliberate authenticated pending-send request performs delivery. `full` permits automatic delivery of matching Codex task results.

Outbound provider acceptance and local queue removal cannot be one atomic transaction. If the process stops between those two events, the operator must inspect the target conversation before confirming another send.

Review mode is not an operating-system sandbox. Codex App permissions, shell access, Browser, Computer Use, Keychain, Automation, and the permissions of the current macOS user remain separate security boundaries.

## Transport contract

Each adapter must provide these behaviors.

- authenticate before parsing or admission
- require the configured owner and conversation
- normalize a stable event id, text, private reply route, and transport name
- revalidate the configured destination before every send
- split text without changing it and cap the number of parts
- bound network time and response size
- report ambiguous sends without blind replay

BlueBubbles additionally rechecks the exact chat before direct or queued delivery. Message-specific actions require a recently observed allowed message, attachment files must resolve inside an exact private root as bounded regular non-symlink files, and generated rich-link files must resolve inside `RICH_LINK_ASSET_DIR`.

The current transports are BlueBubbles iMessage, Telegram Bot API webhooks, Slack HTTP Events API, WhatsApp Business Cloud API, and Microsoft Teams through the official Teams SDK.

## Deliberate non-goals

- shared personal or company bots
- cross-user filesystem access
- a hosted relay or SaaS control plane
- enterprise identity, policy, audit, or tenant isolation
- automatic installation or permission grants for Codex App capabilities
- a complete private memory-maintenance engine

An enterprise system should use a different architecture with authenticated principals, task isolation, policy, approval, audit, and tenant boundaries. It should not reuse this personal single-task design as-is.
