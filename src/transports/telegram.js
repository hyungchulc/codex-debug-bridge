import crypto from "node:crypto";

export const TELEGRAM_TEXT_LIMIT = 4_096;

const DEFAULT_DEDUPE_TTL_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_MAX_SEEN_UPDATES = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_RESPONSE_MAX_BYTES = 64 * 1_024;
const DEFAULT_MAX_OUTBOUND_CHUNKS = 100;
const TELEGRAM_API_ROOT = "https://api.telegram.org";

export class TelegramTransport {
  #botToken;
  #webhookSecret;

  constructor(options = {}) {
    this.#botToken = optionalText(options.botToken);
    this.#webhookSecret = optionalText(options.webhookSecret);
    this.botUserId = identifier(options.botUserId);
    this.allowedChatIds = normalizeAllowlist(
      options.allowedChatIds ?? options.chatAllowlist,
    );
    this.allowedUserIds = normalizeAllowlist(
      options.allowedUserIds ?? options.userAllowlist,
    );
    this.fetchImpl = options.fetchImpl ?? options.fetch ?? globalThis.fetch;
    this.clock = normalizeClock(options.clock ?? options.now ?? Date.now);
    this.dedupeTtlMs = positiveInteger(
      options.dedupeTtlMs ?? DEFAULT_DEDUPE_TTL_MS,
      "telegram_dedupe_ttl_invalid",
    );
    this.maxSeenUpdates = positiveInteger(
      options.maxSeenUpdates ?? DEFAULT_MAX_SEEN_UPDATES,
      "telegram_max_seen_updates_invalid",
    );
    this.requestTimeoutMs = positiveInteger(
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      "telegram_request_timeout_invalid",
    );
    this.responseMaxBytes = positiveInteger(
      options.responseMaxBytes ?? DEFAULT_RESPONSE_MAX_BYTES,
      "telegram_response_max_bytes_invalid",
    );
    this.maxOutboundChunks = positiveInteger(
      options.maxOutboundChunks ?? DEFAULT_MAX_OUTBOUND_CHUNKS,
      "telegram_max_outbound_chunks_invalid",
    );
    this.dedupeEnabled = options.dedupeEnabled === true;
    this.seenUpdates = new Map();
  }

  verifyWebhook(headers) {
    return verifyTelegramWebhook(headers, this.#webhookSecret);
  }

  receive({ headers, body, rawBody } = {}) {
    if (!this.verifyWebhook(headers)) {
      return unauthorized("invalid_webhook_secret");
    }

    const parsed = parseJsonBody(body ?? rawBody);
    if (!parsed.ok) return invalid("invalid_json");
    return this.parseUpdate(parsed.value);
  }

  parseUpdate(payload) {
    const selected = selectMessage(payload);
    if (!selected) return ignored("unsupported_update");

    const { message, updateId, updateType } = selected;
    const chatId = identifier(message?.chat?.id);
    const messageId = identifier(message?.message_id);
    const fromUserId = identifier(message?.from?.id);
    const senderChatId = identifier(message?.sender_chat?.id);
    const senderId = fromUserId;

    if (!chatId || !messageId || !senderId) {
      return senderChatId
        ? ignored("anonymous_sender")
        : invalid("invalid_message_shape");
    }

    const fromMe = Boolean(
      message?.isFromMe === true ||
        message?.fromMe === true ||
        message?.is_from_me === true ||
        (this.botUserId && senderId === this.botUserId),
    );
    if (fromMe) return ignored("from_me");

    if (
      message?.from?.is_bot === true ||
      message?.via_bot?.is_bot === true ||
      message?.sender_business_bot?.is_bot === true
    ) {
      return ignored("bot_message");
    }

    const text = firstNonEmptyString(message?.text, message?.caption);
    if (!text) return ignored("empty_text");

    if (
      (this.allowedChatIds.size > 0 && !this.allowedChatIds.has(chatId)) ||
      (this.allowedUserIds.size > 0 && !this.allowedUserIds.has(senderId))
    ) {
      return ignored("not_allowed");
    }

    const guid = updateId
      ? `telegram:update:${updateId}`
      : `telegram:message:${chatId}:${messageId}`;
    if (this.dedupeEnabled && this.isDuplicate(guid)) return ignored("duplicate");

    const messageThreadId = identifier(message?.message_thread_id);
    const directMessagesTopicId = identifier(
      message?.direct_messages_topic_id ?? message?.direct_messages_topic?.topic_id,
    );
    const businessConnectionId = optionalText(message?.business_connection_id);
    const replyTargetId = identifier(message?.reply_to_message?.message_id);
    const chatGuid = messageThreadId
      ? `telegram:${chatId}:thread:${messageThreadId}`
      : `telegram:${chatId}`;

    const route = {
      transport: "telegram",
      chatId,
      messageThreadId,
      directMessagesTopicId,
      businessConnectionId,
      replyToMessageId: messageId,
      userId: senderId,
    };

    return {
      kind: "incoming",
      incoming: {
        transport: "telegram",
        event: "new-message",
        guid,
        dedupeKey: guid,
        text,
        attachments: [],
        chatGuid,
        handle: `telegram:${senderId}`,
        senderId,
        conversationId: chatId,
        isFromMe: false,
        partIndex: 0,
        route,
        replyContext: {
          targetGuid: replyTargetId
            ? `telegram:message:${chatId}:${replyTargetId}`
            : null,
          targetMessageId: replyTargetId,
        },
        metadata: {
          updateId,
          updateType,
          messageId,
          senderChatId,
        },
      },
    };
  }

  async sendText({
    route = {},
    text,
    chatId = route?.chatId,
    messageThreadId = route?.messageThreadId,
    directMessagesTopicId = route?.directMessagesTopicId,
    businessConnectionId = route?.businessConnectionId,
    replyToMessageId = route?.replyToMessageId,
    userId = route?.userId,
  } = {}) {
    if (!this.#botToken) throw transportError("telegram_bot_token_required");
    if (typeof this.fetchImpl !== "function") {
      throw transportError("telegram_fetch_required");
    }

    const targetChatId = identifier(chatId);
    if (!targetChatId) throw transportError("telegram_chat_id_required");
    const targetUserId = identifier(userId);
    if (
      (this.allowedChatIds.size > 0 && !this.allowedChatIds.has(targetChatId)) ||
      (this.allowedUserIds.size > 0 && !this.allowedUserIds.has(targetUserId))
    ) {
      throw transportError("telegram_destination_not_allowed");
    }
    if (typeof text !== "string" || !text.trim()) {
      throw transportError("telegram_text_required");
    }

    const chunks = splitTelegramText(text);
    if (chunks.length > this.maxOutboundChunks) {
      throw transportError("telegram_too_many_chunks");
    }
    const sentReceipts = [];
    const endpoint = `${TELEGRAM_API_ROOT}/bot${this.#botToken}/sendMessage`;

    for (let index = 0; index < chunks.length; index += 1) {
      const requestBody = {
        chat_id: targetChatId,
        text: chunks[index],
      };
      assignTelegramInteger(requestBody, "message_thread_id", messageThreadId);
      assignTelegramInteger(requestBody, "direct_messages_topic_id", directMessagesTopicId);
      if (optionalText(businessConnectionId)) {
        requestBody.business_connection_id = optionalText(businessConnectionId);
      }
      if (identifier(replyToMessageId)) {
        requestBody.reply_parameters = {
          message_id: telegramInteger(replyToMessageId),
        };
      }

      let response;
      let data;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
      timeout.unref?.();
      try {
        response = await this.fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json; charset=utf-8" },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
        data = await readJsonResponse(response, this.responseMaxBytes);
      } catch {
        throw transportError("telegram_send_failed", {
          sentReceipts,
          unsentChunks: chunks.length - index,
          ambiguous: true,
        });
      } finally {
        clearTimeout(timeout);
      }

      if (!response?.ok || data?.ok !== true) {
        throw transportError("telegram_send_rejected", {
          status: safeStatus(response?.status),
          sentReceipts,
          unsentChunks: chunks.length - index,
          ambiguous: false,
        });
      }

      sentReceipts.push({
        messageId: safeReceiptIdentifier(data?.result?.message_id, [
          this.#botToken,
          this.#webhookSecret,
        ]),
        chatId: safeReceiptIdentifier(
          data?.result?.chat?.id ?? targetChatId,
          [this.#botToken, this.#webhookSecret],
        ),
      });
    }

    return {
      ok: true,
      transport: "telegram",
      count: sentReceipts.length,
      sentReceipts,
    };
  }

  isDuplicate(guid) {
    const now = clockMilliseconds(this.clock);
    const existingExpiry = this.seenUpdates.get(guid);
    if (existingExpiry && existingExpiry > now) return true;
    if (existingExpiry) this.seenUpdates.delete(guid);

    for (const [key, expiry] of this.seenUpdates) {
      if (expiry > now) break;
      this.seenUpdates.delete(key);
    }

    this.seenUpdates.set(guid, now + this.dedupeTtlMs);
    while (this.seenUpdates.size > this.maxSeenUpdates) {
      const oldest = this.seenUpdates.keys().next().value;
      this.seenUpdates.delete(oldest);
    }
    return false;
  }
}

export function verifyTelegramWebhook(headers, expectedSecret) {
  const expected = optionalText(expectedSecret);
  const supplied = headerValue(headers, "x-telegram-bot-api-secret-token");
  if (!expected || supplied == null) return false;
  return constantTimeTextEqual(supplied, expected);
}

export function splitTelegramText(text, limit = TELEGRAM_TEXT_LIMIT) {
  return splitTextAtSafeBoundaries(text, limit, "telegram_text_grapheme_too_long");
}

function selectMessage(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const updateId = identifier(payload.update_id);
  for (const key of [
    "message",
    "edited_message",
    "channel_post",
    "edited_channel_post",
    "business_message",
    "edited_business_message",
  ]) {
    if (payload[key] && typeof payload[key] === "object") {
      return { message: payload[key], updateId, updateType: key };
    }
  }
  if (payload.chat && payload.message_id != null) {
    return { message: payload, updateId: null, updateType: "message" };
  }
  return null;
}

function splitTextAtSafeBoundaries(value, limit, oversizedCode) {
  if (typeof value !== "string" || value.length === 0) return [];
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw transportError("text_split_limit_invalid");
  }
  if (value.length <= limit) return [value];

  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const chunks = [];
  let offset = 0;
  while (offset < value.length) {
    const remaining = value.slice(offset);
    let hardEnd = offset;
    let preferredEnd = offset;

    for (const part of segmenter.segment(remaining)) {
      const end = offset + part.index + part.segment.length;
      if (end - offset > limit) break;
      hardEnd = end;
      if (/\s$/u.test(part.segment)) preferredEnd = end;
    }

    if (hardEnd === offset) throw transportError(oversizedCode);
    if (hardEnd === value.length) {
      chunks.push(value.slice(offset));
      break;
    }

    const minimumSoftBreak = offset + Math.floor(limit / 2);
    const end = preferredEnd >= minimumSoftBreak ? preferredEnd : hardEnd;
    chunks.push(value.slice(offset, end));
    offset = end;
  }
  return chunks;
}

function normalizeAllowlist(value) {
  if (value == null || value === "") return new Set();
  const entries = typeof value === "string"
    ? value.split(",")
    : value instanceof Set || Array.isArray(value)
      ? value
      : [value];
  return new Set(Array.from(entries, identifier).filter(Boolean));
}

function parseJsonBody(value) {
  if (value && typeof value === "object" && !Buffer.isBuffer(value) && !ArrayBuffer.isView(value)) {
    return Array.isArray(value) ? { ok: false } : { ok: true, value };
  }
  if (value == null) return { ok: false };
  try {
    const text = Buffer.isBuffer(value) || ArrayBuffer.isView(value)
      ? Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("utf8")
      : String(value);
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? { ok: true, value: parsed }
      : { ok: false };
  } catch {
    return { ok: false };
  }
}

function headerValue(headers, wantedName) {
  if (!headers) return null;
  if (typeof headers.get === "function") {
    const value = headers.get(wantedName);
    return typeof value === "string" ? value : null;
  }
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== wantedName) continue;
    return typeof value === "string" ? value : null;
  }
  return null;
}

function constantTimeTextEqual(left, right) {
  const leftText = String(left);
  const rightText = String(right);
  const leftDigest = crypto.createHash("sha256").update(leftText, "utf8").digest();
  const rightDigest = crypto.createHash("sha256").update(rightText, "utf8").digest();
  const digestsMatch = crypto.timingSafeEqual(leftDigest, rightDigest);
  return digestsMatch && Buffer.byteLength(leftText) === Buffer.byteLength(rightText);
}

function firstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function identifier(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function optionalText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function safeReceiptIdentifier(value, secrets) {
  const text = identifier(value);
  if (
    !text ||
    !/^-?\d+$/.test(text) ||
    secrets.some((secret) => secret && text === secret)
  ) {
    return null;
  }
  return text;
}

function assignTelegramInteger(target, key, value) {
  if (identifier(value)) target[key] = telegramInteger(value);
}

function telegramInteger(value) {
  const text = identifier(value);
  if (!text || !/^-?\d+$/.test(text)) {
    throw transportError("telegram_integer_invalid");
  }
  const number = Number(text);
  if (!Number.isSafeInteger(number)) throw transportError("telegram_integer_invalid");
  return number;
}

function positiveInteger(value, code) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw transportError(code);
  return number;
}

function normalizeClock(clock) {
  if (typeof clock === "function") return clock;
  if (clock && typeof clock.now === "function") return () => clock.now();
  throw transportError("telegram_clock_invalid");
}

function clockMilliseconds(clock) {
  const value = clock();
  const milliseconds = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(milliseconds)) throw transportError("telegram_clock_invalid");
  return milliseconds;
}

async function readJsonResponse(response, maxBytes) {
  const bytes = await readBoundedResponse(response, maxBytes);
  if (bytes.length === 0) return null;
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
}

async function readBoundedResponse(response, maxBytes) {
  const declaredLength = response?.headers?.get?.("content-length");
  if (/^\d+$/.test(String(declaredLength || "")) && Number(declaredLength) > maxBytes) {
    throw transportError("telegram_response_too_large");
  }

  if (response?.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      total += chunk.length;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {}
        throw transportError("telegram_response_too_large");
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  }

  const text = String((await response?.text?.()) ?? "");
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > maxBytes) throw transportError("telegram_response_too_large");
  return bytes;
}

function safeStatus(value) {
  const status = Number(value);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

function ignored(reason) {
  return { kind: "ignored", reason };
}

function unauthorized(error) {
  return { kind: "unauthorized", status: 401, error };
}

function invalid(error) {
  return { kind: "invalid", status: 400, error };
}

function transportError(code, details = {}) {
  const error = new Error(code);
  error.code = code;
  Object.assign(error, details);
  return error;
}
