import assert from "node:assert/strict";
import test from "node:test";
import {
  TELEGRAM_TEXT_LIMIT,
  TelegramTransport,
  splitTelegramText,
  verifyTelegramWebhook,
} from "../src/transports/telegram.js";

const SECRET = "telegram-webhook-secret";
const BOT_TOKEN = "123456:telegram-bot-token";
const NOW = 1_750_000_000_000;

test("verifies Telegram webhook secrets and normalizes text, caption, route, and reply context", () => {
  const transport = new TelegramTransport({
    webhookSecret: SECRET,
    botToken: BOT_TOKEN,
    allowedChatIds: ["-1001"],
    allowedUserIds: ["42"],
    clock: () => NOW,
    dedupeEnabled: true,
  });
  const payload = telegramUpdate({
    updateId: 100,
    messageId: 12,
    text: "  hello Telegram  ",
    threadId: 7,
    replyToMessageId: 8,
    directMessagesTopicId: 3,
    businessConnectionId: "business-1",
  });
  const result = transport.receive({
    headers: telegramHeaders(),
    body: Buffer.from(JSON.stringify(payload)),
  });

  assert.equal(result.kind, "incoming");
  assert.equal(result.incoming.transport, "telegram");
  assert.equal(result.incoming.guid, "telegram:update:100");
  assert.equal(result.incoming.dedupeKey, result.incoming.guid);
  assert.equal(result.incoming.text, "hello Telegram");
  assert.equal(result.incoming.senderId, "42");
  assert.equal(result.incoming.conversationId, "-1001");
  assert.equal(result.incoming.chatGuid, "telegram:-1001:thread:7");
  assert.deepEqual(result.incoming.route, {
    transport: "telegram",
    chatId: "-1001",
    messageThreadId: "7",
    directMessagesTopicId: "3",
    businessConnectionId: "business-1",
    replyToMessageId: "12",
    userId: "42",
  });
  assert.deepEqual(result.incoming.replyContext, {
    targetGuid: "telegram:message:-1001:8",
    targetMessageId: "8",
  });
  assert.equal(JSON.stringify(result).includes(SECRET), false);
  assert.equal(JSON.stringify(result).includes(BOT_TOKEN), false);
  assert.equal(JSON.stringify(transport).includes(SECRET), false);
  assert.equal(JSON.stringify(transport).includes(BOT_TOKEN), false);

  assert.deepEqual(
    transport.receive({ headers: telegramHeaders(), body: JSON.stringify(payload) }),
    { kind: "ignored", reason: "duplicate" },
  );

  const caption = transport.receive({
    headers: telegramHeaders(),
    body: telegramUpdate({ updateId: 101, messageId: 13, text: null, caption: "photo caption" }),
  });
  assert.equal(caption.kind, "incoming");
  assert.equal(caption.incoming.text, "photo caption");

  const bareMessage = transport.parseUpdate(
    telegramUpdate({ updateId: 102, messageId: 14, text: "bare" }).message,
  );
  assert.equal(bareMessage.kind, "incoming");
  assert.equal(bareMessage.incoming.guid, "telegram:message:-1001:14");

  assert.equal(verifyTelegramWebhook(telegramHeaders(), SECRET), true);
  assert.equal(verifyTelegramWebhook(telegramHeaders("wrong"), SECRET), false);
  assert.equal(verifyTelegramWebhook(telegramHeaders("different-length"), SECRET), false);
  assert.deepEqual(
    transport.receive({ headers: telegramHeaders("wrong"), body: payload }),
    { kind: "unauthorized", status: 401, error: "invalid_webhook_secret" },
  );

  const durableAdmissionTransport = new TelegramTransport({
    webhookSecret: SECRET,
    clock: () => NOW,
  });
  assert.equal(durableAdmissionTransport.parseUpdate(payload).kind, "incoming");
  assert.equal(durableAdmissionTransport.parseUpdate(payload).kind, "incoming");
});

test("requires every configured Telegram allowlist and returns explicit ignore signals", () => {
  const transport = new TelegramTransport({
    webhookSecret: SECRET,
    botUserId: "99",
    allowedChatIds: ["-1001"],
    allowedUserIds: ["42"],
    clock: () => NOW,
  });

  assert.deepEqual(
    transport.parseUpdate(telegramUpdate({ updateId: 1, chatId: "-2002" })),
    { kind: "ignored", reason: "not_allowed" },
  );
  assert.deepEqual(
    transport.parseUpdate(telegramUpdate({ updateId: 2, userId: "43" })),
    { kind: "ignored", reason: "not_allowed" },
  );
  assert.deepEqual(
    transport.parseUpdate(telegramUpdate({ updateId: 3, userId: "99" })),
    { kind: "ignored", reason: "from_me" },
  );
  assert.deepEqual(
    transport.parseUpdate(telegramUpdate({ updateId: 4, isBot: true })),
    { kind: "ignored", reason: "bot_message" },
  );
  assert.deepEqual(
    transport.parseUpdate(telegramUpdate({ updateId: 5, text: "   " })),
    { kind: "ignored", reason: "empty_text" },
  );
  assert.deepEqual(
    transport.parseUpdate({ update_id: 6, callback_query: {} }),
    { kind: "ignored", reason: "unsupported_update" },
  );
  const anonymous = telegramUpdate({ updateId: 7 });
  anonymous.message.sender_chat = { id: 42 };
  delete anonymous.message.from;
  assert.deepEqual(
    transport.parseUpdate(anonymous),
    { kind: "ignored", reason: "anonymous_sender" },
  );
});

test("splits Telegram text within 4096 code units without breaking grapheme boundaries", () => {
  const text = `${"a".repeat(4_090)}👩‍💻 ${"b".repeat(4_200)}\nend`;
  const chunks = splitTelegramText(text);
  assert.ok(chunks.length >= 3);
  assert.equal(chunks.join(""), text);
  assert.ok(chunks.every((chunk) => chunk.length <= TELEGRAM_TEXT_LIMIT));
  assertChunkEndsAreGraphemeBoundaries(text, chunks);

  const oversizedGrapheme = `a${"\u0301".repeat(TELEGRAM_TEXT_LIMIT)}`;
  assert.throws(
    () => splitTelegramText(oversizedGrapheme),
    { code: "telegram_text_grapheme_too_long" },
  );
});

test("sends split Telegram text through sendMessage while preserving destination and reply route", async () => {
  const calls = [];
  const transport = new TelegramTransport({
    botToken: BOT_TOKEN,
    webhookSecret: SECRET,
    allowedChatIds: ["-1001"],
    allowedUserIds: ["42"],
    clock: () => NOW,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({
        ok: true,
        result: { message_id: calls.length, chat: { id: -1001 } },
      });
    },
  });
  const text = `${"x".repeat(4_090)}👩‍💻${"y".repeat(100)}`;
  const route = {
    transport: "telegram",
    chatId: "-1001",
    userId: "42",
    messageThreadId: "7",
    directMessagesTopicId: "3",
    businessConnectionId: "business-1",
    replyToMessageId: "12",
  };

  const result = await transport.sendText({ route, text });
  assert.equal(result.count, calls.length);
  assert.ok(calls.length > 1);
  assert.ok(calls.every(({ url }) => url === `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`));
  const bodies = calls.map(({ options }) => {
    assert.equal(options.method, "POST");
    assert.ok(options.signal instanceof AbortSignal);
    return JSON.parse(options.body);
  });
  assert.equal(bodies.map((body) => body.text).join(""), text);
  assert.ok(bodies.every((body) => body.text.length <= TELEGRAM_TEXT_LIMIT));
  assert.ok(bodies.every((body) => body.chat_id === "-1001"));
  assert.ok(bodies.every((body) => body.message_thread_id === 7));
  assert.ok(bodies.every((body) => body.direct_messages_topic_id === 3));
  assert.ok(bodies.every((body) => body.business_connection_id === "business-1"));
  assert.ok(bodies.every((body) => body.reply_parameters.message_id === 12));
  assert.equal(JSON.stringify(result).includes(BOT_TOKEN), false);
  assert.equal(JSON.stringify(result).includes(SECRET), false);

  await assert.rejects(
    transport.sendText({ route: { ...route, userId: "43" }, text: "blocked" }),
    { code: "telegram_destination_not_allowed" },
  );
  assert.equal(calls.length, result.count);
});

test("bounds Telegram send time and response size without exposing credentials", async () => {
  const timed = new TelegramTransport({
    botToken: BOT_TOKEN,
    requestTimeoutMs: 10,
    clock: () => NOW,
    fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(abortError()), { once: true });
    }),
  });
  await assert.rejects(
    timed.sendText({ chatId: "1", text: "timeout" }),
    (error) => {
      assert.equal(error.code, "telegram_send_failed");
      assert.equal(error.ambiguous, true);
      assert.equal(JSON.stringify(safeError(error)).includes(BOT_TOKEN), false);
      return true;
    },
  );

  const bounded = new TelegramTransport({
    botToken: BOT_TOKEN,
    responseMaxBytes: 32,
    clock: () => NOW,
    fetchImpl: async () => new Response("x".repeat(33), { status: 200 }),
  });
  await assert.rejects(
    bounded.sendText({ chatId: "1", text: "bounded" }),
    { code: "telegram_send_failed", ambiguous: true },
  );

  let chunkLimitCalls = 0;
  const chunkLimited = new TelegramTransport({
    botToken: BOT_TOKEN,
    maxOutboundChunks: 1,
    clock: () => NOW,
    fetchImpl: async () => {
      chunkLimitCalls += 1;
      return jsonResponse({ ok: true, result: {} });
    },
  });
  await assert.rejects(
    chunkLimited.sendText({ chatId: "1", text: "z".repeat(TELEGRAM_TEXT_LIMIT + 1) }),
    { code: "telegram_too_many_chunks" },
  );
  assert.equal(chunkLimitCalls, 0);

  const rejected = new TelegramTransport({
    botToken: BOT_TOKEN,
    clock: () => NOW,
    fetchImpl: async () => jsonResponse({ ok: false, description: BOT_TOKEN }),
  });
  await assert.rejects(
    rejected.sendText({ chatId: "1", text: "rejected" }),
    (error) => {
      assert.equal(error.code, "telegram_send_rejected");
      assert.equal(JSON.stringify(safeError(error)).includes(BOT_TOKEN), false);
      return true;
    },
  );
});

function telegramHeaders(secret = SECRET) {
  return { "X-Telegram-Bot-Api-Secret-Token": secret };
}

function telegramUpdate({
  updateId = 1,
  messageId = 10,
  chatId = "-1001",
  userId = "42",
  text = "hello",
  caption,
  isBot = false,
  threadId,
  replyToMessageId,
  directMessagesTopicId,
  businessConnectionId,
} = {}) {
  return {
    update_id: updateId,
    message: {
      message_id: Number(messageId),
      chat: { id: Number(chatId) },
      from: { id: Number(userId), is_bot: isBot },
      ...(text === undefined ? {} : { text }),
      ...(caption === undefined ? {} : { caption }),
      ...(threadId === undefined ? {} : { message_thread_id: threadId }),
      ...(replyToMessageId === undefined
        ? {}
        : { reply_to_message: { message_id: replyToMessageId } }),
      ...(directMessagesTopicId === undefined
        ? {}
        : { direct_messages_topic_id: directMessagesTopicId }),
      ...(businessConnectionId === undefined
        ? {}
        : { business_connection_id: businessConnectionId }),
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
