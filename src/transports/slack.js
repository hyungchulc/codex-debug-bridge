import crypto from "node:crypto";

export const SLACK_TEXT_LIMIT = 4_000;
export const SLACK_SIGNATURE_TOLERANCE_MS = 5 * 60 * 1_000;

const DEFAULT_DEDUPE_TTL_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_MAX_SEEN_EVENTS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_RESPONSE_MAX_BYTES = 64 * 1_024;
const DEFAULT_MAX_OUTBOUND_CHUNKS = 100;
const SLACK_POST_MESSAGE_URL = "https://slack.com/api/chat.postMessage";

export class SlackTransport {
  #signingSecret;
  #botToken;

  constructor(options = {}) {
    this.#signingSecret = optionalText(options.signingSecret);
    this.#botToken = optionalText(options.botToken);
    this.botUserId = identifier(options.botUserId);
    this.allowedTeamIds = normalizeAllowlist(
      options.allowedTeamIds ?? options.teamAllowlist,
    );
    this.allowedChannelIds = normalizeAllowlist(
      options.allowedChannelIds ?? options.channelAllowlist,
    );
    this.allowedUserIds = normalizeAllowlist(
      options.allowedUserIds ?? options.userAllowlist,
    );
    this.fetchImpl = options.fetchImpl ?? options.fetch ?? globalThis.fetch;
    this.clock = normalizeClock(options.clock ?? options.now ?? Date.now);
    this.signatureToleranceMs = positiveInteger(
      options.signatureToleranceMs ?? SLACK_SIGNATURE_TOLERANCE_MS,
      "slack_signature_tolerance_invalid",
    );
    this.dedupeTtlMs = positiveInteger(
      options.dedupeTtlMs ?? DEFAULT_DEDUPE_TTL_MS,
      "slack_dedupe_ttl_invalid",
    );
    this.maxSeenEvents = positiveInteger(
      options.maxSeenEvents ?? DEFAULT_MAX_SEEN_EVENTS,
      "slack_max_seen_events_invalid",
    );
    this.requestTimeoutMs = positiveInteger(
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      "slack_request_timeout_invalid",
    );
    this.responseMaxBytes = positiveInteger(
      options.responseMaxBytes ?? DEFAULT_RESPONSE_MAX_BYTES,
      "slack_response_max_bytes_invalid",
    );
    this.maxOutboundChunks = positiveInteger(
      options.maxOutboundChunks ?? DEFAULT_MAX_OUTBOUND_CHUNKS,
      "slack_max_outbound_chunks_invalid",
    );
    this.dedupeEnabled = options.dedupeEnabled === true;
    this.seenEvents = new Map();
  }

  verifyWebhook({ headers, rawBody } = {}) {
    return verifySlackWebhook({
      headers,
      rawBody,
      signingSecret: this.#signingSecret,
      clock: this.clock,
      toleranceMs: this.signatureToleranceMs,
    });
  }

  receive({ headers, rawBody } = {}) {
    const verification = this.verifyWebhook({ headers, rawBody });
    if (!verification.ok) {
      return unauthorized(verification.error);
    }

    const payload = parseRawJson(rawBody);
    if (!payload.ok) return invalid("invalid_json");
    return this.parseEventPayload(payload.value, {
      retryNum: slackRetryNumber(headerValue(headers, "x-slack-retry-num")),
      retryReason: slackRetryReason(headerValue(headers, "x-slack-retry-reason")),
    });
  }

  parseEventPayload(payload, { retryNum = null, retryReason = null } = {}) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return invalid("invalid_event_shape");
    }

    if (payload.type === "url_verification") {
      const challenge = typeof payload.challenge === "string" ? payload.challenge : "";
      if (!challenge) return invalid("invalid_challenge");
      return {
        kind: "challenge",
        status: 200,
        contentType: "text/plain; charset=utf-8",
        body: challenge,
        challenge,
      };
    }

    if (payload.type !== "event_callback") return ignored("unsupported_event");
    const event = payload.event;
    if (!event || typeof event !== "object") return invalid("invalid_event_shape");
    if (event.type !== "message" && event.type !== "app_mention") {
      return ignored("unsupported_event");
    }
    if (optionalText(event.subtype)) return ignored("subtype");

    const teamId = identifier(payload.team_id ?? payload.team?.id);
    const channelId = identifier(event.channel);
    const userId = identifier(event.user);
    const messageTs = identifier(event.ts ?? event.event_ts);
    if (event.bot_id || event.bot_profile || event.app_id) return ignored("bot_message");
    if (!teamId || !channelId || !userId || !messageTs) {
      return invalid("invalid_event_shape");
    }

    if (this.botUserId && userId === this.botUserId) return ignored("from_me");

    const text = typeof event.text === "string" ? event.text.trim() : "";
    if (!text) return ignored("empty_text");

    if (
      (this.allowedTeamIds.size > 0 && !this.allowedTeamIds.has(teamId)) ||
      (this.allowedChannelIds.size > 0 && !this.allowedChannelIds.has(channelId)) ||
      (this.allowedUserIds.size > 0 && !this.allowedUserIds.has(userId))
    ) {
      return ignored("not_allowed");
    }

    const guid = `slack:${teamId}:${channelId}:${messageTs}`;
    if (this.dedupeEnabled && this.isDuplicate(guid)) return ignored("duplicate");

    const threadTs = identifier(event.thread_ts);
    const chatGuid = threadTs
      ? `slack:${teamId}:${channelId}:thread:${threadTs}`
      : `slack:${teamId}:${channelId}`;

    return {
      kind: "incoming",
      incoming: {
        transport: "slack",
        event: "new-message",
        guid,
        dedupeKey: guid,
        text,
        attachments: [],
        chatGuid,
        handle: `slack:${userId}`,
        senderId: userId,
        conversationId: channelId,
        isFromMe: false,
        partIndex: 0,
        route: {
          transport: "slack",
          teamId,
          channelId,
          threadTs,
          userId,
        },
        replyContext: {
          targetGuid: threadTs ? `slack:${teamId}:${channelId}:${threadTs}` : null,
          targetMessageId: threadTs,
        },
        metadata: {
          deliveryId: identifier(payload.event_id),
          eventType: event.type,
          eventTime: payload.event_time ?? null,
          messageTs,
          retryNum: identifier(retryNum),
          retryReason: optionalText(retryReason) || null,
        },
      },
    };
  }

  async sendText({
    route = {},
    text,
    teamId = route?.teamId,
    channelId = route?.channelId,
    threadTs = route?.threadTs,
    userId = route?.userId,
  } = {}) {
    if (!this.#botToken) throw transportError("slack_bot_token_required");
    if (typeof this.fetchImpl !== "function") {
      throw transportError("slack_fetch_required");
    }

    const targetChannelId = identifier(channelId);
    if (!targetChannelId) throw transportError("slack_channel_id_required");
    const targetTeamId = identifier(teamId);
    const targetUserId = identifier(userId);
    if (
      (this.allowedTeamIds.size > 0 && !this.allowedTeamIds.has(targetTeamId)) ||
      (this.allowedChannelIds.size > 0 && !this.allowedChannelIds.has(targetChannelId)) ||
      (this.allowedUserIds.size > 0 && !this.allowedUserIds.has(targetUserId))
    ) {
      throw transportError("slack_destination_not_allowed");
    }
    if (typeof text !== "string" || !text.trim()) {
      throw transportError("slack_text_required");
    }

    const chunks = splitSlackText(text);
    if (chunks.length > this.maxOutboundChunks) {
      throw transportError("slack_too_many_chunks");
    }
    const sentReceipts = [];
    for (let index = 0; index < chunks.length; index += 1) {
      const requestBody = {
        channel: targetChannelId,
        text: chunks[index],
        mrkdwn: false,
      };
      if (identifier(threadTs)) requestBody.thread_ts = identifier(threadTs);

      let response;
      let data;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
      timeout.unref?.();
      try {
        response = await this.fetchImpl(SLACK_POST_MESSAGE_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.#botToken}`,
            "content-type": "application/json; charset=utf-8",
          },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
        data = await readJsonResponse(response, this.responseMaxBytes);
      } catch {
        throw transportError("slack_send_failed", {
          sentReceipts,
          unsentChunks: chunks.length - index,
          ambiguous: true,
        });
      } finally {
        clearTimeout(timeout);
      }

      if (!response?.ok || data?.ok !== true) {
        throw transportError("slack_send_rejected", {
          status: safeStatus(response?.status),
          sentReceipts,
          unsentChunks: chunks.length - index,
          ambiguous: false,
        });
      }

      sentReceipts.push({
        channelId: safeReceiptIdentifier(data?.channel ?? targetChannelId, [
          this.#botToken,
          this.#signingSecret,
        ], /^(?:C|D|G)[A-Z0-9]+$/),
        messageTs: safeReceiptIdentifier(data?.ts, [
          this.#botToken,
          this.#signingSecret,
        ], /^\d+\.\d+$/),
      });
    }

    return {
      ok: true,
      transport: "slack",
      count: sentReceipts.length,
      sentReceipts,
    };
  }

  isDuplicate(guid) {
    const now = clockMilliseconds(this.clock);
    const existingExpiry = this.seenEvents.get(guid);
    if (existingExpiry && existingExpiry > now) return true;
    if (existingExpiry) this.seenEvents.delete(guid);

    for (const [key, expiry] of this.seenEvents) {
      if (expiry > now) break;
      this.seenEvents.delete(key);
    }

    this.seenEvents.set(guid, now + this.dedupeTtlMs);
    while (this.seenEvents.size > this.maxSeenEvents) {
      const oldest = this.seenEvents.keys().next().value;
      this.seenEvents.delete(oldest);
    }
    return false;
  }
}

export function verifySlackWebhook({
  headers,
  rawBody,
  signingSecret,
  clock = Date.now,
  toleranceMs = SLACK_SIGNATURE_TOLERANCE_MS,
} = {}) {
  const secret = optionalText(signingSecret);
  if (!secret) return { ok: false, error: "invalid_signature" };

  const timestamp = headerValue(headers, "x-slack-request-timestamp");
  const suppliedSignature = headerValue(headers, "x-slack-signature");
  if (!timestamp || !/^\d+$/.test(timestamp)) {
    return { ok: false, error: "invalid_timestamp" };
  }
  if (!suppliedSignature || !/^v0=[0-9a-f]{64}$/.test(suppliedSignature)) {
    return { ok: false, error: "invalid_signature" };
  }

  const body = rawBodyBuffer(rawBody);
  if (!body) return { ok: false, error: "invalid_raw_body" };

  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds)) {
    return { ok: false, error: "invalid_timestamp" };
  }
  const tolerance = Number(toleranceMs);
  if (!Number.isSafeInteger(tolerance) || tolerance <= 0) {
    return { ok: false, error: "invalid_tolerance" };
  }

  const now = clockMilliseconds(normalizeClock(clock));
  if (Math.abs(now - timestampSeconds * 1_000) > tolerance) {
    return { ok: false, error: "stale_timestamp" };
  }

  const digest = crypto
    .createHmac("sha256", secret)
    .update(Buffer.from(`v0:${timestamp}:`, "utf8"))
    .update(body)
    .digest();
  const suppliedDigest = Buffer.from(suppliedSignature.slice(3), "hex");
  if (!crypto.timingSafeEqual(digest, suppliedDigest)) {
    return { ok: false, error: "invalid_signature" };
  }
  return { ok: true };
}

export function splitSlackText(text, limit = SLACK_TEXT_LIMIT) {
  return splitTextAtSafeBoundaries(text, limit, "slack_text_grapheme_too_long");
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

function parseRawJson(rawBody) {
  const body = rawBodyBuffer(rawBody);
  if (!body) return { ok: false };
  try {
    const value = JSON.parse(body.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value)
      ? { ok: true, value }
      : { ok: false };
  } catch {
    return { ok: false };
  }
}

function rawBodyBuffer(value) {
  if (typeof value === "string") return Buffer.from(value, "utf8");
  if (Buffer.isBuffer(value)) return value;
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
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

function identifier(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function optionalText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function safeReceiptIdentifier(value, secrets, pattern) {
  const text = identifier(value);
  if (
    !text ||
    !pattern.test(text) ||
    secrets.some((secret) => secret && text === secret)
  ) {
    return null;
  }
  return text;
}

function slackRetryNumber(value) {
  const text = identifier(value);
  return text && /^\d+$/.test(text) ? text : null;
}

function slackRetryReason(value) {
  const text = optionalText(value);
  return /^[a-z_]{1,64}$/.test(text) ? text : null;
}

function positiveInteger(value, code) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw transportError(code);
  return number;
}

function normalizeClock(clock) {
  if (typeof clock === "function") return clock;
  if (clock && typeof clock.now === "function") return () => clock.now();
  throw transportError("slack_clock_invalid");
}

function clockMilliseconds(clock) {
  const value = clock();
  const milliseconds = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(milliseconds)) throw transportError("slack_clock_invalid");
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
    throw transportError("slack_response_too_large");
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
        throw transportError("slack_response_too_large");
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  }

  const text = String((await response?.text?.()) ?? "");
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > maxBytes) throw transportError("slack_response_too_large");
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
