import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  SLACK_SIGNATURE_TOLERANCE_MS,
  SLACK_TEXT_LIMIT,
  SlackTransport,
  splitSlackText,
  verifySlackWebhook,
} from "../src/transports/slack.js";

const SIGNING_SECRET = "slack-signing-secret";
const BOT_TOKEN = "xoxb-slack-bot-token";
const NOW = 1_750_000_000_000;

test("verifies Slack raw-body signatures before handling URL challenges", () => {
  const transport = new SlackTransport({
    signingSecret: SIGNING_SECRET,
    botToken: BOT_TOKEN,
    clock: () => NOW,
  });
  const rawBody = Buffer.from('{ "type": "url_verification", "challenge": "challenge-value" }');
  const headers = slackHeaders(rawBody);

  assert.deepEqual(transport.receive({ headers, rawBody }), {
    kind: "challenge",
    status: 200,
    contentType: "text/plain; charset=utf-8",
    body: "challenge-value",
    challenge: "challenge-value",
  });
  assert.deepEqual(
    transport.receive({ headers, rawBody: Buffer.from('{"type":"url_verification"}') }),
    { kind: "unauthorized", status: 401, error: "invalid_signature" },
  );

  const staleTimestamp = Math.floor((NOW - SLACK_SIGNATURE_TOLERANCE_MS - 1_000) / 1_000);
  const staleHeaders = slackHeaders(rawBody, staleTimestamp);
  assert.deepEqual(
    transport.receive({ headers: staleHeaders, rawBody }),
    { kind: "unauthorized", status: 401, error: "stale_timestamp" },
  );

  const boundaryTimestamp = Math.floor((NOW - SLACK_SIGNATURE_TOLERANCE_MS) / 1_000);
  assert.equal(
    transport.receive({ headers: slackHeaders(rawBody, boundaryTimestamp), rawBody }).kind,
    "challenge",
  );
  assert.deepEqual(
    transport.receive({
      headers: slackHeaders(Buffer.from("not-json")),
      rawBody: Buffer.from("not-json"),
    }),
    { kind: "invalid", status: 400, error: "invalid_json" },
  );
  assert.deepEqual(
    verifySlackWebhook({
      headers,
      rawBody,
      signingSecret: SIGNING_SECRET,
      clock: () => NOW,
    }),
    { ok: true },
  );
  assert.equal(JSON.stringify(transport.receive({ headers, rawBody })).includes(SIGNING_SECRET), false);
  assert.equal(JSON.stringify(transport).includes(SIGNING_SECRET), false);
  assert.equal(JSON.stringify(transport).includes(BOT_TOKEN), false);
});

test("normalizes Slack message and app_mention events with stable route and thread identity", () => {
  const transport = slackTransport();
  const payload = slackEvent({
    eventId: "Ev-1",
    eventType: "message",
    text: "  hello Slack  ",
    threadTs: "1700000000.000001",
    ts: "1700000001.000002",
  });
  const result = receiveSlack(transport, payload);

  assert.equal(result.kind, "incoming");
  assert.equal(result.incoming.transport, "slack");
  assert.equal(result.incoming.guid, "slack:T1:C1:1700000001.000002");
  assert.equal(result.incoming.dedupeKey, result.incoming.guid);
  assert.equal(result.incoming.text, "hello Slack");
  assert.equal(result.incoming.senderId, "U1");
  assert.equal(result.incoming.conversationId, "C1");
  assert.equal(result.incoming.chatGuid, "slack:T1:C1:thread:1700000000.000001");
  assert.deepEqual(result.incoming.route, {
    transport: "slack",
    teamId: "T1",
    channelId: "C1",
    threadTs: "1700000000.000001",
    userId: "U1",
  });
  assert.deepEqual(result.incoming.replyContext, {
    targetGuid: "slack:T1:C1:1700000000.000001",
    targetMessageId: "1700000000.000001",
  });
  assert.equal(result.incoming.metadata.deliveryId, "Ev-1");

  assert.deepEqual(receiveSlack(transport, payload), {
    kind: "ignored",
    reason: "duplicate",
  });

  const mention = receiveSlack(transport, slackEvent({
    eventId: "Ev-2",
    eventType: "app_mention",
    ts: "1700000002.000003",
    text: "<@B1> help",
  }));
  assert.equal(mention.kind, "incoming");
  assert.equal(mention.incoming.metadata.eventType, "app_mention");
  assert.equal(mention.incoming.route.threadTs, null);

  const retryPayload = slackEvent({ eventId: "Ev-3", ts: "1700000003.000004" });
  const retryRaw = Buffer.from(JSON.stringify(retryPayload));
  const retry = transport.receive({
    headers: {
      ...slackHeaders(retryRaw),
      "x-slack-retry-num": "1",
      "x-slack-retry-reason": "http_timeout",
    },
    rawBody: retryRaw,
  });
  assert.equal(retry.kind, "incoming");
  assert.equal(retry.incoming.metadata.retryNum, "1");
  assert.equal(retry.incoming.metadata.retryReason, "http_timeout");

  const durableAdmissionTransport = new SlackTransport({
    signingSecret: SIGNING_SECRET,
    clock: () => NOW,
  });
  assert.equal(durableAdmissionTransport.parseEventPayload(payload).kind, "incoming");
  assert.equal(durableAdmissionTransport.parseEventPayload(payload).kind, "incoming");
});

test("requires every configured Slack allowlist and returns explicit ignore signals", () => {
  const transport = slackTransport();

  assert.deepEqual(
    transport.parseEventPayload(slackEvent({ teamId: "T2", ts: "1.1" })),
    { kind: "ignored", reason: "not_allowed" },
  );
  assert.deepEqual(
    transport.parseEventPayload(slackEvent({ channelId: "C2", ts: "1.2" })),
    { kind: "ignored", reason: "not_allowed" },
  );
  assert.deepEqual(
    transport.parseEventPayload(slackEvent({ userId: "U2", ts: "1.3" })),
    { kind: "ignored", reason: "not_allowed" },
  );
  assert.deepEqual(
    transport.parseEventPayload(slackEvent({ userId: "B1", ts: "1.4" })),
    { kind: "ignored", reason: "from_me" },
  );
  assert.deepEqual(
    transport.parseEventPayload(slackEvent({ botId: "BOT", ts: "1.5" })),
    { kind: "ignored", reason: "bot_message" },
  );
  assert.deepEqual(
    transport.parseEventPayload(slackEvent({ subtype: "message_changed", ts: "1.6" })),
    { kind: "ignored", reason: "subtype" },
  );
  assert.deepEqual(
    transport.parseEventPayload(slackEvent({ text: "   ", ts: "1.7" })),
    { kind: "ignored", reason: "empty_text" },
  );
});

test("splits Slack text within the recommended 4000 code units without breaking graphemes", () => {
  const text = `${"a".repeat(3_995)}👨‍👩‍👧‍👦 ${"b".repeat(4_100)}\r\nend`;
  const chunks = splitSlackText(text);
  assert.ok(chunks.length >= 3);
  assert.equal(chunks.join(""), text);
  assert.ok(chunks.every((chunk) => chunk.length <= SLACK_TEXT_LIMIT));
  assertChunkEndsAreGraphemeBoundaries(text, chunks);

  const oversizedGrapheme = `a${"\u0301".repeat(SLACK_TEXT_LIMIT)}`;
  assert.throws(
    () => splitSlackText(oversizedGrapheme),
    { code: "slack_text_grapheme_too_long" },
  );
});

test("sends split Slack text through chat.postMessage while preserving allowlisted thread route", async () => {
  const calls = [];
  const transport = slackTransport({
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({ ok: true, channel: "C1", ts: `sent-${calls.length}` });
    },
  });
  const text = `${"x".repeat(3_995)}👨‍👩‍👧‍👦${"y".repeat(100)}`;
  const route = {
    transport: "slack",
    teamId: "T1",
    channelId: "C1",
    userId: "U1",
    threadTs: "1700000000.000001",
  };

  const result = await transport.sendText({ route, text });
  assert.equal(result.count, calls.length);
  assert.ok(calls.length > 1);
  assert.ok(calls.every(({ url }) => url === "https://slack.com/api/chat.postMessage"));
  const bodies = calls.map(({ options }) => {
    assert.equal(options.method, "POST");
    assert.equal(options.headers.authorization, `Bearer ${BOT_TOKEN}`);
    assert.ok(options.signal instanceof AbortSignal);
    return JSON.parse(options.body);
  });
  assert.equal(bodies.map((body) => body.text).join(""), text);
  assert.ok(bodies.every((body) => body.text.length <= SLACK_TEXT_LIMIT));
  assert.ok(bodies.every((body) => body.channel === "C1"));
  assert.ok(bodies.every((body) => body.thread_ts === "1700000000.000001"));
  assert.ok(bodies.every((body) => body.mrkdwn === false));
  assert.equal(JSON.stringify(result).includes(BOT_TOKEN), false);
  assert.equal(JSON.stringify(result).includes(SIGNING_SECRET), false);

  await assert.rejects(
    transport.sendText({ route: { ...route, teamId: "T2" }, text: "blocked" }),
    { code: "slack_destination_not_allowed" },
  );
  assert.equal(calls.length, result.count);
});

test("bounds Slack send time and response size without exposing credentials", async () => {
  const timed = new SlackTransport({
    botToken: BOT_TOKEN,
    requestTimeoutMs: 10,
    clock: () => NOW,
    fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(abortError()), { once: true });
    }),
  });
  await assert.rejects(
    timed.sendText({ channelId: "C1", text: "timeout" }),
    (error) => {
      assert.equal(error.code, "slack_send_failed");
      assert.equal(error.ambiguous, true);
      assert.equal(JSON.stringify(safeError(error)).includes(BOT_TOKEN), false);
      return true;
    },
  );

  const bounded = new SlackTransport({
    botToken: BOT_TOKEN,
    responseMaxBytes: 32,
    clock: () => NOW,
    fetchImpl: async () => new Response("x".repeat(33), { status: 200 }),
  });
  await assert.rejects(
    bounded.sendText({ channelId: "C1", text: "bounded" }),
    { code: "slack_send_failed", ambiguous: true },
  );

  let chunkLimitCalls = 0;
  const chunkLimited = new SlackTransport({
    botToken: BOT_TOKEN,
    maxOutboundChunks: 1,
    clock: () => NOW,
    fetchImpl: async () => {
      chunkLimitCalls += 1;
      return jsonResponse({ ok: true });
    },
  });
  await assert.rejects(
    chunkLimited.sendText({ channelId: "C1", text: "z".repeat(SLACK_TEXT_LIMIT + 1) }),
    { code: "slack_too_many_chunks" },
  );
  assert.equal(chunkLimitCalls, 0);

  const rejected = new SlackTransport({
    botToken: BOT_TOKEN,
    clock: () => NOW,
    fetchImpl: async () => jsonResponse({ ok: false, error: BOT_TOKEN }),
  });
  await assert.rejects(
    rejected.sendText({ channelId: "C1", text: "rejected" }),
    (error) => {
      assert.equal(error.code, "slack_send_rejected");
      assert.equal(JSON.stringify(safeError(error)).includes(BOT_TOKEN), false);
      return true;
    },
  );
});

function slackTransport(overrides = {}) {
  return new SlackTransport({
    signingSecret: SIGNING_SECRET,
    botToken: BOT_TOKEN,
    botUserId: "B1",
    allowedTeamIds: ["T1"],
    allowedChannelIds: ["C1"],
    allowedUserIds: ["U1"],
    clock: () => NOW,
    dedupeEnabled: true,
    ...overrides,
  });
}

function receiveSlack(transport, payload, extraHeaders = {}) {
  const rawBody = Buffer.from(JSON.stringify(payload));
  return transport.receive({
    headers: { ...slackHeaders(rawBody), ...extraHeaders },
    rawBody,
  });
}

function slackHeaders(rawBody, timestamp = Math.floor(NOW / 1_000)) {
  return {
    "X-Slack-Request-Timestamp": String(timestamp),
    "X-Slack-Signature": slackSignature(rawBody, timestamp),
  };
}

function slackSignature(rawBody, timestamp) {
  return `v0=${crypto
    .createHmac("sha256", SIGNING_SECRET)
    .update(Buffer.from(`v0:${timestamp}:`))
    .update(rawBody)
    .digest("hex")}`;
}

function slackEvent({
  eventId = "Ev-default",
  eventType = "message",
  teamId = "T1",
  channelId = "C1",
  userId = "U1",
  text = "hello",
  ts = "1700000000.000001",
  threadTs,
  subtype,
  botId,
} = {}) {
  return {
    type: "event_callback",
    team_id: teamId,
    event_id: eventId,
    event_time: 1_700_000_000,
    event: {
      type: eventType,
      channel: channelId,
      user: userId,
      text,
      ts,
      ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
      ...(subtype === undefined ? {} : { subtype }),
      ...(botId === undefined ? {} : { bot_id: botId }),
    },
  };
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function abortError() {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

function safeError(error) {
  return {
    message: error.message,
    code: error.code,
    status: error.status,
    sentReceipts: error.sentReceipts,
    unsentChunks: error.unsentChunks,
    ambiguous: error.ambiguous,
  };
}

function assertChunkEndsAreGraphemeBoundaries(text, chunks) {
  const boundaries = new Set([0, text.length]);
  for (const part of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    boundaries.add(part.index);
    boundaries.add(part.index + part.segment.length);
  }
  let offset = 0;
  for (const chunk of chunks) {
    offset += chunk.length;
    assert.ok(boundaries.has(offset));
  }
}
