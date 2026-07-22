# Messaging transports

## Shared rules

Every enabled transport must bind one owner and one conversation. Incoming provider authentication is checked before the payload is accepted, and outbound routes are rechecked against the current allowlists before delivery.

Telegram, Slack, WhatsApp, and Teams enter a private replayable inbox. The event identity is hashed, while the normalized message text and reply-route metadata are stored until processing completes. Raw webhook bodies and provider credentials are not stored there. Completion atomically scrubs the normalized payload and keeps only a bounded dedupe record. BlueBubbles uses a separate ten-minute process-memory inbound retry cache in version 0.3.

Public providers need HTTPS. Expose only the selected `/webhook/...` path through a local reverse proxy or authenticated tunnel. Preserve raw request bytes and authentication headers, rewrite `Host` to the local bridge host and port, and never expose operator or Codex debug endpoints.

Provider application registration and exact identifier discovery are administrative prerequisites. The bridge intentionally has no unauthenticated capture mode, open allowlist, or rejected-identifier logging. Obtain identifiers from the provider dashboard, a private authenticated test payload, or the provider's authenticated API, then configure the exact values before enabling the transport.

Version 0.3 supports text messages and replies on the new cloud transports. BlueBubbles remains the attachment-capable transport. Unsupported media events are ignored rather than silently converted.

## Telegram

Mode: Bot API webhook.

```dotenv
TELEGRAM_ENABLED=true
TELEGRAM_BOT_TOKEN=YOUR_BOT_TOKEN
TELEGRAM_WEBHOOK_SECRET=YOUR_RANDOM_SECRET_TOKEN
TELEGRAM_ALLOWED_CHAT_IDS=ONE_CHAT_ID
TELEGRAM_ALLOWED_USER_IDS=ONE_USER_ID
```

Register the HTTPS callback as `/webhook/telegram` and supply the configured secret through Telegram's `secret_token` webhook option. The bridge checks `X-Telegram-Bot-Api-Secret-Token`, the chat id, and the user id. Text and captions are accepted. Bot, anonymous, unsupported, empty, or wrong-route events are ignored.

Before setting the webhook, send the bot one private test message and inspect the authenticated `getUpdates` result. Copy `result[].message.chat.id` into `TELEGRAM_ALLOWED_CHAT_IDS` and `result[].message.from.id` into `TELEGRAM_ALLOWED_USER_IDS`. The values can be equal in a private chat, but configure and verify both independently. Keep the bot token private. Telegram does not allow `getUpdates` while a webhook is active, so remove or postpone the webhook while doing this one-time discovery.

Official API:

https://core.telegram.org/bots/api#setwebhook

## Slack

Mode: HTTP Events API, not Socket Mode.

```dotenv
SLACK_ENABLED=true
SLACK_BOT_TOKEN=YOUR_BOT_TOKEN
SLACK_SIGNING_SECRET=YOUR_SIGNING_SECRET
SLACK_BOT_USER_ID=YOUR_BOT_USER_ID
SLACK_ALLOWED_TEAM_IDS=ONE_WORKSPACE_ID
SLACK_ALLOWED_CHANNEL_IDS=ONE_CHANNEL_OR_DM_ID
SLACK_ALLOWED_USER_IDS=ONE_USER_ID
```

Set the Slack Request URL to the HTTPS `/webhook/slack` endpoint. The bridge verifies the v0 signature over the exact raw body and rejects timestamps outside the replay window before parsing a challenge or event. Configure the smallest event subscriptions needed for message events and grant the bot permission to post to the selected conversation.

Slack expects a fast acknowledgement. The bridge acknowledges after authentication, allowlist checks, and a flushed private inbox admission, while Codex processing continues in the ordered local queue. Provider retries still pass through the durable inbox and are not blanket-discarded.

Official references:

- https://docs.slack.dev/authentication/verifying-requests-from-slack/
- https://docs.slack.dev/apis/events-api/using-http-request-urls/

Register a Slack app in the one intended workspace. From an authenticated test event, copy the outer `team_id`, then the inner `event.channel` and human `event.user`. Slack also exposes a member's ID through **Copy member ID**, and a channel or DM identifier through its copied link. `SLACK_BOT_USER_ID` is the bot's own user ID, not the owner's ID. Bind one DM or one channel only; do not point this personal release at a shared channel.

## WhatsApp

Mode: official WhatsApp Business Cloud API. Unofficial WhatsApp Web automation is not used.

```dotenv
WHATSAPP_ENABLED=true
WHATSAPP_ACCESS_TOKEN=YOUR_ACCESS_TOKEN
WHATSAPP_APP_SECRET=YOUR_META_APP_SECRET
WHATSAPP_VERIFY_TOKEN=YOUR_RANDOM_VERIFY_TOKEN
WHATSAPP_GRAPH_API_VERSION=v25.0
WHATSAPP_ALLOWED_PHONE_NUMBER_IDS=ONE_BUSINESS_PHONE_NUMBER_ID
WHATSAPP_ALLOWED_SENDER_IDS=ONE_OWNER_WA_ID
```

Use the HTTPS `/webhook/whatsapp` endpoint for both the GET subscription challenge and POST events. GET requires the exact verify token. POST requires `X-Hub-Signature-256`, computed over the exact raw body with the Meta app secret. The configured business phone-number id and sender are checked independently.

Only text messages are accepted. Status, media, reaction, system, empty, and wrong-principal records are ignored. Outbound text uses the fixed Graph API origin and the configured business phone-number id. WhatsApp's customer-service window and template requirements still apply. The bridge does not invent or send a fallback template.

Create a Meta app with WhatsApp Business Cloud API access even for this personal bridge. In the API setup page, copy the business **phone number ID**, not the display phone number. A private authenticated webhook test exposes the same value as `metadata.phone_number_id` and the owner sender as `messages[].from`. The app secret, access token, and webhook verify token are three different secrets and must remain distinct.

Official overview:

https://developers.facebook.com/docs/whatsapp/cloud-api/

## Microsoft Teams

Mode: Microsoft Teams SDK and Bot Framework callback.

```dotenv
TEAMS_ENABLED=true
TEAMS_APP_ID=YOUR_MICROSOFT_APP_ID
TEAMS_APP_PASSWORD=YOUR_MICROSOFT_APP_SECRET
TEAMS_SERVICE_URL=ONE_EXACT_HTTPS_BOT_CONNECTOR_SERVICE_URL
TEAMS_ALLOWED_SERVICE_URL_ORIGINS=ONE_EXPECTED_HTTPS_ORIGIN
TEAMS_ALLOWED_TENANT_IDS=ONE_TENANT_ID
TEAMS_ALLOWED_TEAM_IDS=
TEAMS_ALLOWED_CONVERSATION_IDS=ONE_CONVERSATION_ID
TEAMS_ALLOWED_USER_IDS=ONE_USER_ID
```

Register the bot messaging endpoint as the HTTPS `/webhook/teams` path. The official SDK owns Bot Connector bearer authentication and reply token acquisition. Set `TEAMS_SERVICE_URL` to the exact HTTPS Bot Connector service URL observed for the bound conversation, without query or fragment, and set `TEAMS_ALLOWED_SERVICE_URL_ORIGINS` to its exact origin. The bridge requires both values to agree, then applies tenant, optional team, conversation, and user checks to the authenticated activity. A shared secret in the URL is not Teams authentication, and `skipAuth` is forbidden.

The exact service URL is retained in the private normalized route so the pinned SDK can reply after a bridge restart. An authenticated inbound activity whose service URL differs from the configured exact value is rejected.

For a personal one-to-one Teams chat, leave the optional team allowlist blank and bind the tenant, conversation, and user. For a channel, bind one team as well. The callback must remain available over HTTPS even though the Node bridge itself stays on loopback.

Teams setup is the most administration-heavy option. Register a Teams app and bot, enable the Teams channel, install the app into the intended personal chat, then send one authenticated test activity. Copy its `serviceUrl`, `conversation.id`, tenant ID, and human `from.id`; use the team ID only for a channel. `TEAMS_SERVICE_URL` must come from that same authenticated activity and must not be guessed from a regional default.

Official references:

- https://github.com/microsoft/teams-sdk
- https://learn.microsoft.com/en-us/microsoftteams/platform/teams-sdk/get-started/quickstart-register
- https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-api-reference?view=azure-bot-service-4.0

## Multiple transports

You may enable several transports when they all represent the same personal assistant owner and all route into the same dedicated Codex App task. Each still needs its own exact conversation and owner binding. This release does not merge identities automatically and must not be used by multiple people.

Set `BLUEBUBBLES_ENABLED=false` when only cloud transports are enabled. Leave every unused transport disabled and its credentials blank.

## Interrupted cloud events

An `admitted` event is replayed automatically after restart. A `claimed` event is held for operator attention because the Codex turn may already have started. Inspect the dedicated Codex App task and the durable pending queue, then explicitly retry only when the original turn did not complete.

```sh
node scripts/operator-request.js /transport-inbox/attention
node scripts/operator-request.js \
  /transport-inbox/ONE_64_CHARACTER_KEY/retry \
  '{"confirm":true}'
```

The normalized cloud message text and route are private local state until completion. Review replies are separately stored in `PENDING_REPLY_PATH` and survive a normal bridge restart. If a provider accepted an outbound send immediately before the process stopped, inspect the conversation before sending the same pending reply again.
