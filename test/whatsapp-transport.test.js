import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import {
  DEFAULT_WHATSAPP_GRAPH_API_VERSION,
  WHATSAPP_MAX_TEXT_LENGTH,
  WhatsAppCloudApiClient,
  parseWhatsAppWebhook,
  splitWhatsAppText,
  verifyWhatsAppSubscription,
  verifyWhatsAppWebhookSignature,
} from "../src/transports/whatsapp.js";

const PHONE_NUMBER_ID = "109876543210987";
const SECOND_PHONE_NUMBER_ID = "109876543210988";
const SENDER_WA_ID = "15551230001";
const SECOND_SENDER_WA_ID = "15551230002";

function webhookFixture() {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "123456789012345",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15550001111",
                phone_number_id: PHONE_NUMBER_ID,
              },
              contacts: [
                {
                  profile: { name: "Ada Example" },
                  wa_id: SENDER_WA_ID,
                },
              ],
              messages: [
                {
                  context: {
                    from: "15550001111",
                    id: "wamid.parent",
                  },
                  from: SENDER_WA_ID,
                  id: "wamid.first",
                  timestamp: "1784637600",
                  text: { body: "  hello from WhatsApp  " },
                  type: "text",
                },
                {
                  from: SENDER_WA_ID,
                  id: "wamid.image",
                  timestamp: "1784637601",
                  image: { id: "media-id" },
                  type: "image",
                },
                {
                  from: SENDER_WA_ID,
                  id: "wamid.empty",
                  timestamp: "1784637602",
                  text: { body: " \n " },
                  type: "text",
                },
                {
                  from: SENDER_WA_ID,
                  id: "wamid.first",
                  timestamp: "1784637600",
                  text: { body: "duplicate delivery" },
                  type: "text",
                },
              ],
              statuses: [
                {
                  id: "wamid.outbound",
                  status: "delivered",
                  timestamp: "1784637603",
                  recipient_id: SENDER_WA_ID,
                },
              ],
            },
          },
          {
            field: "account_update",
            value: { event: "DISABLED_UPDATE" },
          },
        ],
      },
      {
        id: "123456789012346",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15550002222",
                phone_number_id: SECOND_PHONE_NUMBER_ID,
              },
              messages: [
                {
                  from: SECOND_SENDER_WA_ID,
                  id: "wamid.second",
                  text: { body: "second conversation" },
                  type: "text",
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

test("verifies Meta subscription challenges without exposing the verify token", () => {
  const verifyToken = "fixture-verify-token";
  const query = new URLSearchParams({
    "hub.mode": "subscribe",
    "hub.verify_token": verifyToken,
    "hub.challenge": "0",
  });

  assert.equal(verifyWhatsAppSubscription(query, verifyToken), "0");
  assert.equal(
    verifyWhatsAppSubscription(
      {
        "hub.mode": "subscribe",
        "hub.verify_token": verifyToken,
        "hub.challenge": 12345,
      },
      verifyToken,
    ),
    "12345",
  );
  assert.equal(
    verifyWhatsAppSubscription(query, `${verifyToken}-wrong`),
    null,
  );
  assert.equal(
    verifyWhatsAppSubscription(
      new URLSearchParams({
        "hub.mode": "unsubscribe",
        "hub.verify_token": verifyToken,
        "hub.challenge": "challenge",
      }),
      verifyToken,
    ),
    null,
  );
  assert.equal(
    verifyWhatsAppSubscription(
      new URLSearchParams({
        "hub.mode": "subscribe",
        "hub.verify_token": verifyToken,
      }),
      verifyToken,
    ),
    null,
  );
  assert.equal(verifyWhatsAppSubscription(query, ""), null);
});

test("verifies the exact raw webhook bytes with the Meta app secret", () => {
  const appSecret = "fixture-meta-app-secret";
  const rawBody = Buffer.from(
    '{\n  "object": "whatsapp_business_account",\n  "text": "안녕"\n}\n',
  );
  const signature = `sha256=${createHmac("sha256", appSecret)
    .update(rawBody)
    .digest("hex")}`;

  assert.equal(
    verifyWhatsAppWebhookSignature(rawBody, signature, appSecret),
    true,
  );
  assert.equal(
    verifyWhatsAppWebhookSignature(
      Buffer.from(JSON.stringify(JSON.parse(rawBody.toString("utf8")))),
      signature,
      appSecret,
    ),
    false,
  );
  assert.equal(
    verifyWhatsAppWebhookSignature(rawBody, signature, `${appSecret}-wrong`),
    false,
  );
  assert.equal(
    verifyWhatsAppWebhookSignature(rawBody, "sha256=not-hex", appSecret),
    false,
  );
  assert.equal(
    verifyWhatsAppWebhookSignature({ parsed: true }, signature, appSecret),
    false,
  );
  assert.equal(
    verifyWhatsAppWebhookSignature(rawBody, signature, ""),
    false,
  );
});

test("normalizes every official text message and ignores unsupported records", () => {
  const incoming = parseWhatsAppWebhook(webhookFixture());

  assert.equal(incoming.length, 2);
  assert.deepEqual(incoming[0], {
    transport: "whatsapp",
    event: "new-message",
    guid: "wamid.first",
    dedupeKey: `whatsapp:${PHONE_NUMBER_ID}:wamid.first`,
    text: "hello from WhatsApp",
    attachments: [],
    senderId: SENDER_WA_ID,
    conversationId: SENDER_WA_ID,
    chatGuid: SENDER_WA_ID,
    handle: SENDER_WA_ID,
    isFromMe: false,
    partIndex: 0,
    timestamp: "1784637600",
    profileName: "Ada Example",
    route: {
      transport: "whatsapp",
      phoneNumberId: PHONE_NUMBER_ID,
      senderWaId: SENDER_WA_ID,
      to: SENDER_WA_ID,
      conversationId: SENDER_WA_ID,
      replyMessageId: "wamid.first",
    },
    replyContext: {
      targetGuid: "wamid.parent",
      replyToGuid: "wamid.parent",
      threadOriginatorGuid: null,
      associatedMessageGuid: null,
      associatedMessageType: null,
      subjectGuid: null,
    },
  });
  assert.equal(incoming[1].guid, "wamid.second");
  assert.equal(incoming[1].route.phoneNumberId, SECOND_PHONE_NUMBER_ID);
  assert.equal(incoming[1].replyContext.targetGuid, null);
});

test("accepts raw JSON input only after it has the official webhook shape", () => {
  const rawBody = Buffer.from(JSON.stringify(webhookFixture()));

  assert.equal(parseWhatsAppWebhook(rawBody).length, 2);
  assert.deepEqual(parseWhatsAppWebhook(Buffer.from("not-json")), []);
  assert.deepEqual(parseWhatsAppWebhook({ entry: webhookFixture().entry }), []);
  assert.deepEqual(
    parseWhatsAppWebhook({
      ...webhookFixture(),
      object: "page",
    }),
    [],
  );
});

test("applies phone-number and sender allowlists as independent constraints", () => {
  const payload = webhookFixture();

  assert.equal(
    parseWhatsAppWebhook(payload, {
      allowedPhoneNumberIds: new Set([PHONE_NUMBER_ID]),
      allowedSenderWaIds: new Set([SENDER_WA_ID]),
    }).length,
    1,
  );
  assert.deepEqual(
    parseWhatsAppWebhook(payload, {
      allowedPhoneNumberIds: new Set([SECOND_PHONE_NUMBER_ID]),
      allowedSenderWaIds: new Set([SENDER_WA_ID]),
    }),
    [],
  );
  assert.deepEqual(
    parseWhatsAppWebhook(payload, {
      allowedPhoneNumberIds: new Set([PHONE_NUMBER_ID]),
      allowedSenderWaIds: new Set([SECOND_SENDER_WA_ID]),
    }),
    [],
  );
  assert.equal(
    parseWhatsAppWebhook(payload, {
      allowedPhoneNumberIds: PHONE_NUMBER_ID,
    }).length,
    1,
  );
  assert.deepEqual(
    parseWhatsAppWebhook(payload, {
      allowedSenderWaIds: new Set([123]),
    }),
    [],
  );
});

test("ignores status-only, non-text, empty, and invalid-principal payloads", () => {
  const statusOnly = webhookFixture();
  delete statusOnly.entry[0].changes[0].value.messages;
  statusOnly.entry.length = 1;
  assert.deepEqual(parseWhatsAppWebhook(statusOnly), []);

  const invalidSender = webhookFixture();
  invalidSender.entry[0].changes[0].value.messages = [
    {
      from: "invalid-owner-id",
      id: "wamid.invalid-sender",
      text: { body: "must not be accepted" },
      type: "text",
    },
  ];
  invalidSender.entry.length = 1;
  assert.deepEqual(parseWhatsAppWebhook(invalidSender), []);
});

test("splits at the official limit and preserves the exact text", () => {
  const text = `${"a".repeat(WHATSAPP_MAX_TEXT_LENGTH)}b`;
  const parts = splitWhatsAppText(text);

  assert.deepEqual(parts.map((part) => part.length), [4096, 1]);
  assert.equal(parts.join(""), text);
});

test("keeps emoji and combining graphemes intact while splitting", () => {
  const family = "👨‍👩‍👧‍👦";
  const accented = "e\u0301";
  const text = `alpha ${family}\nbeta ${accented} gamma ${family}`;
  const parts = splitWhatsAppText(text, 18);

  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.length <= 18));
  assert.equal(parts.join(""), text);
  assert.ok(parts.some((part) => part.includes(family)));
  assert.ok(parts.some((part) => part.includes(accented)));
  assert.throws(
    () => splitWhatsAppText(family, family.length - 1),
    /grapheme cluster longer/,
  );
});

test("sends official Cloud API text payloads through the fixed Graph origin", async () => {
  const accessToken = "fixture-access-token";
  const calls = [];
  const client = new WhatsAppCloudApiClient({
    accessToken,
    graphApiVersion: "v24.0",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      assert.equal(options.signal instanceof AbortSignal, true);
      return new Response(
        JSON.stringify({
          messaging_product: "whatsapp",
          contacts: [{ input: SENDER_WA_ID, wa_id: SENDER_WA_ID }],
          messages: [{ id: "wamid.outbound" }],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    },
  });

  const result = await client.sendText({
    phoneNumberId: PHONE_NUMBER_ID,
    to: SENDER_WA_ID,
    text: "hello back",
    replyMessageId: "wamid.first",
    previewUrl: true,
  });

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    `https://graph.facebook.com/v24.0/${PHONE_NUMBER_ID}/messages`,
  );
  assert.equal(calls[0].options.method, "POST");
  assert.equal(
    calls[0].options.headers.authorization,
    `Bearer ${accessToken}`,
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: SENDER_WA_ID,
    type: "text",
    text: {
      preview_url: true,
      body: "hello back",
    },
    context: { message_id: "wamid.first" },
  });
  assert.deepEqual(result, [
    {
      status: 200,
      messageId: "wamid.outbound",
      partNumber: 1,
      partCount: 1,
    },
  ]);
  assert.equal(client.graphApiVersion, "v24.0");
  assert.equal(Object.values(client).includes(accessToken), false);
});

test("uses the current default version and rejects endpoint injection", () => {
  const fetchImpl = async () => assert.fail("fetch must not run");
  const client = new WhatsAppCloudApiClient({
    accessToken: "fixture-access-token",
    fetchImpl,
  });

  assert.equal(
    client.graphApiVersion,
    DEFAULT_WHATSAPP_GRAPH_API_VERSION,
  );
  assert.throws(
    () =>
      new WhatsAppCloudApiClient({
        accessToken: "fixture-access-token",
        graphApiVersion: "v25.0/https://example.test",
        fetchImpl,
      }),
    /vN\.N format/,
  );
  assert.throws(
    () =>
      new WhatsAppCloudApiClient({
        accessToken: "",
        fetchImpl,
      }),
    /access token is required/,
  );
});

test("pre-splits multipart sends, sends serially, and replies only once", async () => {
  const calls = [];
  let active = 0;
  let maximumActive = 0;
  const client = new WhatsAppCloudApiClient({
    accessToken: "fixture-access-token",
    maxTextLength: 12,
    fetchImpl: async (_url, options) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      const body = JSON.parse(options.body);
      calls.push(body);
      await Promise.resolve();
      active -= 1;
      return new Response(
        JSON.stringify({ messages: [{ id: `wamid.part-${calls.length}` }] }),
        { status: 200 },
      );
    },
  });
  const text = "first line\nsecond line 👋 third line";

  const result = await client.sendText({
    phoneNumberId: PHONE_NUMBER_ID,
    to: SENDER_WA_ID,
    text,
    replyMessageId: "wamid.incoming",
  });

  assert.ok(calls.length > 1);
  assert.equal(maximumActive, 1);
  assert.equal(calls.map((body) => body.text.body).join(""), text);
  assert.ok(calls.every((body) => body.text.body.length <= 12));
  assert.deepEqual(calls[0].context, { message_id: "wamid.incoming" });
  assert.ok(calls.slice(1).every((body) => !("context" in body)));
  assert.deepEqual(
    result.map(({ partNumber, partCount }) => ({ partNumber, partCount })),
    result.map((_, index) => ({
      partNumber: index + 1,
      partCount: result.length,
    })),
  );
});

test("rechecks both outbound allowlists before contacting Graph", async () => {
  let calls = 0;
  const client = new WhatsAppCloudApiClient({
    accessToken: "fixture-access-token",
    allowedPhoneNumberIds: new Set([PHONE_NUMBER_ID]),
    allowedSenderWaIds: new Set([SENDER_WA_ID]),
    fetchImpl: async () => {
      calls += 1;
      return new Response(
        JSON.stringify({ messages: [{ id: `wamid.allowed-${calls}` }] }),
        { status: 200 },
      );
    },
  });

  await client.sendText({
    phoneNumberId: PHONE_NUMBER_ID,
    to: SENDER_WA_ID,
    text: "allowed",
  });
  await assert.rejects(
    client.sendText({
      phoneNumberId: SECOND_PHONE_NUMBER_ID,
      to: SENDER_WA_ID,
      text: "tampered phone route",
    }),
    /route is not allowlisted/,
  );
  await assert.rejects(
    client.sendText({
      phoneNumberId: PHONE_NUMBER_ID,
      to: SECOND_SENDER_WA_ID,
      text: "tampered sender route",
    }),
    /route is not allowlisted/,
  );
  assert.equal(calls, 1);
});

test("treats malformed non-empty outbound allowlists as deny-all", async () => {
  let called = false;
  const client = new WhatsAppCloudApiClient({
    accessToken: "fixture-access-token",
    allowedSenderWaIds: new Set([123]),
    fetchImpl: async () => {
      called = true;
      return new Response(
        JSON.stringify({ messages: [{ id: "wamid.unexpected" }] }),
        { status: 200 },
      );
    },
  });

  await assert.rejects(
    client.sendText({
      phoneNumberId: PHONE_NUMBER_ID,
      to: SENDER_WA_ID,
      text: "must not send",
    }),
    /route is not allowlisted/,
  );
  assert.equal(called, false);
});

test("applies one absolute timeout to fetch and response reading", async () => {
  let fetchSignal;
  const fetchTimeoutClient = new WhatsAppCloudApiClient({
    accessToken: "fixture-access-token",
    requestTimeoutMs: 15,
    fetchImpl: async (_url, options) => {
      fetchSignal = options.signal;
      return await new Promise(() => {});
    },
  });

  await assert.rejects(
    fetchTimeoutClient.sendText({
      phoneNumberId: PHONE_NUMBER_ID,
      to: SENDER_WA_ID,
      text: "timeout",
    }),
    (error) => {
      assert.equal(error.name, "WhatsAppCloudApiError");
      assert.equal(error.ambiguous, true);
      assert.equal(error.timedOut, true);
      assert.match(error.message, /timed out/);
      return true;
    },
  );
  assert.equal(fetchSignal.aborted, true);

  const bodyTimeoutClient = new WhatsAppCloudApiClient({
    accessToken: "fixture-access-token",
    requestTimeoutMs: 15,
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"messages":['));
          },
        }),
        { status: 200 },
      ),
  });

  await assert.rejects(
    bodyTimeoutClient.sendText({
      phoneNumberId: PHONE_NUMBER_ID,
      to: SENDER_WA_ID,
      text: "body timeout",
    }),
    (error) => {
      assert.equal(error.ambiguous, true);
      assert.equal(error.timedOut, true);
      assert.match(error.message, /timed out/);
      return true;
    },
  );
});

test("bounds Graph response bodies before parsing or returning data", async () => {
  const client = new WhatsAppCloudApiClient({
    accessToken: "fixture-access-token",
    responseMaxBytes: 16,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          messages: [{ id: "wamid.response-that-is-too-large" }],
        }),
        { status: 200 },
      ),
  });

  await assert.rejects(
    client.sendText({
      phoneNumberId: PHONE_NUMBER_ID,
      to: SENDER_WA_ID,
      text: "bounded response",
    }),
    (error) => {
      assert.equal(error.name, "WhatsAppCloudApiError");
      assert.equal(error.ambiguous, true);
      assert.match(error.message, /exceeded the configured limit/);
      assert.equal("responseBody" in error, false);
      return true;
    },
  );
});

test("never returns Graph error bodies or configured secrets", async () => {
  const accessToken = "fixture-secret-access-token";
  const client = new WhatsAppCloudApiClient({
    accessToken,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 131000,
            message: `upstream reflected ${accessToken}`,
            access_token: accessToken,
          },
        }),
        { status: 400 },
      ),
  });

  await assert.rejects(
    client.sendText({
      phoneNumberId: PHONE_NUMBER_ID,
      to: SENDER_WA_ID,
      text: "hello",
    }),
    (error) => {
      assert.equal(error.name, "WhatsAppCloudApiError");
      assert.equal(error.status, 400);
      assert.equal(error.code, 131000);
      assert.deepEqual(error.sentParts, []);
      assert.doesNotMatch(String(error), new RegExp(accessToken));
      assert.doesNotMatch(JSON.stringify(error), new RegExp(accessToken));
      return true;
    },
  );
});

test("wraps ambiguous network failures without reflecting thrown secrets", async () => {
  const accessToken = "fixture-secret-access-token";
  const client = new WhatsAppCloudApiClient({
    accessToken,
    fetchImpl: async () => {
      throw new Error(`network failure with ${accessToken}`);
    },
  });

  await assert.rejects(
    client.sendText({
      phoneNumberId: PHONE_NUMBER_ID,
      to: SENDER_WA_ID,
      text: "hello",
    }),
    (error) => {
      assert.equal(error.name, "WhatsAppCloudApiError");
      assert.equal(error.ambiguous, true);
      assert.equal(error.partNumber, 1);
      assert.doesNotMatch(String(error), new RegExp(accessToken));
      return true;
    },
  );
});

test("fails closed on successful HTTP responses without a safe message ID", async () => {
  const accessToken = "fixture-secret-access-token";
  const responses = [
    { messages: [] },
    { messages: [{ id: accessToken }] },
  ];
  const client = new WhatsAppCloudApiClient({
    accessToken,
    fetchImpl: async () =>
      new Response(JSON.stringify(responses.shift()), { status: 200 }),
  });

  for (let index = 0; index < 2; index += 1) {
    await assert.rejects(
      client.sendText({
        phoneNumberId: PHONE_NUMBER_ID,
        to: SENDER_WA_ID,
        text: "hello",
      }),
      (error) => {
        assert.match(error.message, /returned no message ID/);
        assert.doesNotMatch(String(error), new RegExp(accessToken));
        return true;
      },
    );
  }
});

test("reports completed parts when a later multipart request fails", async () => {
  let callCount = 0;
  const client = new WhatsAppCloudApiClient({
    accessToken: "fixture-access-token",
    maxTextLength: 5,
    fetchImpl: async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({ messages: [{ id: "wamid.first-part" }] }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ error: { code: 131000 } }),
        { status: 500 },
      );
    },
  });

  await assert.rejects(
    client.sendText({
      phoneNumberId: PHONE_NUMBER_ID,
      to: SENDER_WA_ID,
      text: "abcdefghij",
    }),
    (error) => {
      assert.equal(error.partNumber, 2);
      assert.equal(error.partCount, 2);
      assert.deepEqual(error.sentParts, [
        {
          status: 200,
          messageId: "wamid.first-part",
          partNumber: 1,
          partCount: 2,
        },
      ]);
      return true;
    },
  );
});

test("rejects invalid outbound identifiers and excessive part counts before fetch", async () => {
  let called = false;
  const client = new WhatsAppCloudApiClient({
    accessToken: "fixture-access-token",
    maxTextLength: 1,
    fetchImpl: async () => {
      called = true;
      return new Response(
        JSON.stringify({ messages: [{ id: "wamid.unexpected" }] }),
        { status: 200 },
      );
    },
  });

  await assert.rejects(
    client.sendText({
      phoneNumberId: "../example.test",
      to: SENDER_WA_ID,
      text: "hello",
    }),
    /valid phoneNumberId/,
  );
  await assert.rejects(
    client.sendText({
      phoneNumberId: PHONE_NUMBER_ID,
      to: `+${SENDER_WA_ID}`,
      text: "hello",
    }),
    /valid recipient/,
  );
  await assert.rejects(
    client.sendText({
      phoneNumberId: PHONE_NUMBER_ID,
      to: SENDER_WA_ID,
      text: "x".repeat(33),
    }),
    /maximum text part count/,
  );
  assert.equal(called, false);
});
