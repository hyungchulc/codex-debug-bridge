import {
  createHash,
  createHmac,
  timingSafeEqual,
} from "node:crypto";

export const DEFAULT_WHATSAPP_GRAPH_API_VERSION = "v25.0";
export const WHATSAPP_MAX_TEXT_LENGTH = 4096;
export const DEFAULT_WHATSAPP_REQUEST_TIMEOUT_MS = 20_000;
export const DEFAULT_WHATSAPP_RESPONSE_MAX_BYTES = 64 * 1024;

const GRAPH_API_ORIGIN = "https://graph.facebook.com";
const GRAPH_API_VERSION_RE = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const WEBHOOK_SIGNATURE_RE = /^sha256=([0-9a-f]{64})$/i;
const WHATSAPP_ID_RE = /^\d{1,32}$/;
const WHATSAPP_MAX_TEXT_PARTS = 32;
const WHATSAPP_WEBHOOK_OBJECT = "whatsapp_business_account";

export function verifyWhatsAppSubscription(query, expectedVerifyToken) {
  const mode = queryValue(query, "hub.mode");
  const verifyToken = queryValue(query, "hub.verify_token");
  const challenge = queryValue(query, "hub.challenge");

  if (mode !== "subscribe" || challenge == null) return null;
  if (!nonEmptyString(expectedVerifyToken) || typeof verifyToken !== "string") {
    return null;
  }
  return secureStringEqual(verifyToken, expectedVerifyToken)
    ? String(challenge)
    : null;
}

export function verifyWhatsAppWebhookSignature(
  rawBody,
  signatureHeader,
  appSecret,
) {
  const body = rawBodyBuffer(rawBody);
  const secret = secretBuffer(appSecret);
  if (!body || !secret || typeof signatureHeader !== "string") return false;

  const match = WEBHOOK_SIGNATURE_RE.exec(signatureHeader.trim());
  if (!match) return false;

  const received = Buffer.from(match[1], "hex");
  const expected = createHmac("sha256", secret).update(body).digest();
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function parseWhatsAppWebhook(
  input,
  {
    allowedPhoneNumberIds = null,
    allowedSenderWaIds = null,
  } = {},
) {
  const payload = decodeWebhookPayload(input);
  if (
    !payload ||
    typeof payload !== "object" ||
    payload.object !== WHATSAPP_WEBHOOK_OBJECT
  ) {
    return [];
  }

  const allowedPhones = normalizeAllowlist(allowedPhoneNumberIds);
  const allowedSenders = normalizeAllowlist(allowedSenderWaIds);
  const incoming = [];
  const seen = new Set();

  for (const entry of arrayValue(payload.entry)) {
    for (const change of arrayValue(entry?.changes)) {
      if (change?.field !== "messages") continue;

      const value = change?.value;
      if (!value || value.messaging_product !== "whatsapp") continue;

      const phoneNumberId = whatsappId(value.metadata?.phone_number_id);
      if (!phoneNumberId) continue;
      if (
        allowedPhones.configured &&
        !allowedPhones.values.has(phoneNumberId)
      ) {
        continue;
      }

      for (const message of arrayValue(value.messages)) {
        if (message?.type !== "text") continue;

        const guid = cleanString(message.id);
        const senderWaId = whatsappId(message.from);
        const text = cleanString(message.text?.body);
        if (!guid || !senderWaId || !text) continue;
        if (
          allowedSenders.configured &&
          !allowedSenders.values.has(senderWaId)
        ) {
          continue;
        }

        const dedupeKey = `whatsapp:${phoneNumberId}:${guid}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const targetGuid = cleanString(message.context?.id);
        incoming.push({
          transport: "whatsapp",
          event: "new-message",
          guid,
          dedupeKey,
          text,
          attachments: [],
          senderId: senderWaId,
          conversationId: senderWaId,
          chatGuid: senderWaId,
          handle: senderWaId,
          isFromMe: false,
          partIndex: 0,
          timestamp: cleanString(message.timestamp),
          profileName: contactProfileName(value.contacts, senderWaId),
          route: {
            transport: "whatsapp",
            phoneNumberId,
            senderWaId,
            to: senderWaId,
            conversationId: senderWaId,
            replyMessageId: guid,
          },
          replyContext: {
            targetGuid,
            replyToGuid: targetGuid,
            threadOriginatorGuid: null,
            associatedMessageGuid: null,
            associatedMessageType: null,
            subjectGuid: null,
          },
        });
      }
    }
  }

  return incoming;
}

export function splitWhatsAppText(
  value,
  maxLength = WHATSAPP_MAX_TEXT_LENGTH,
) {
  if (typeof value !== "string") {
    throw new TypeError("WhatsApp text must be a string");
  }
  if (!Number.isSafeInteger(maxLength) || maxLength <= 0) {
    throw new TypeError("WhatsApp text limit must be a positive integer");
  }
  if (typeof value.isWellFormed === "function" && !value.isWellFormed()) {
    throw new TypeError("WhatsApp text must contain well-formed Unicode");
  }
  if (value.length === 0) return [];
  if (value.length <= maxLength) return [value];

  const boundaries = graphemeBoundaries(value);
  const parts = [];
  let boundaryIndex = 0;

  while (boundaryIndex < boundaries.length - 1) {
    const start = boundaries[boundaryIndex];
    const limit = start + maxLength;
    let maximumIndex = boundaryIndex;

    while (
      maximumIndex + 1 < boundaries.length &&
      boundaries[maximumIndex + 1] <= limit
    ) {
      maximumIndex += 1;
    }

    if (maximumIndex === boundaryIndex) {
      throw new Error(
        "WhatsApp text contains a grapheme cluster longer than the configured limit",
      );
    }

    if (maximumIndex === boundaries.length - 1) {
      parts.push(value.slice(start));
      break;
    }

    const preferredFloor = start + Math.floor(maxLength / 2);
    let newlineIndex = -1;
    let whitespaceIndex = -1;
    for (let index = boundaryIndex + 1; index <= maximumIndex; index += 1) {
      const end = boundaries[index];
      if (end < preferredFloor) continue;
      const grapheme = value.slice(boundaries[index - 1], end);
      if (/\r|\n/u.test(grapheme)) newlineIndex = index;
      else if (/\s/u.test(grapheme)) whitespaceIndex = index;
    }

    const splitIndex = newlineIndex >= 0
      ? newlineIndex
      : whitespaceIndex >= 0
        ? whitespaceIndex
        : maximumIndex;
    const end = boundaries[splitIndex];
    parts.push(value.slice(start, end));
    boundaryIndex = splitIndex;
  }

  return parts;
}

export class WhatsAppCloudApiClient {
  #accessToken;
  #allowedPhoneNumberIds;
  #allowedSenderWaIds;
  #fetchImpl;
  #maxTextLength;
  #requestTimeoutMs;
  #responseMaxBytes;

  constructor({
    accessToken,
    graphApiVersion = DEFAULT_WHATSAPP_GRAPH_API_VERSION,
    fetchImpl = globalThis.fetch,
    maxTextLength = WHATSAPP_MAX_TEXT_LENGTH,
    allowedPhoneNumberIds = null,
    allowedSenderWaIds = null,
    requestTimeoutMs = DEFAULT_WHATSAPP_REQUEST_TIMEOUT_MS,
    responseMaxBytes = DEFAULT_WHATSAPP_RESPONSE_MAX_BYTES,
  } = {}) {
    if (!nonEmptyString(accessToken)) {
      throw new Error("WhatsApp Cloud API access token is required");
    }
    if (!GRAPH_API_VERSION_RE.test(String(graphApiVersion || ""))) {
      throw new Error("WhatsApp Graph API version must use the vN.N format");
    }
    if (typeof fetchImpl !== "function") {
      throw new TypeError("WhatsApp Cloud API fetch implementation is required");
    }
    if (!Number.isSafeInteger(maxTextLength) || maxTextLength <= 0) {
      throw new TypeError("WhatsApp text limit must be a positive integer");
    }
    requireBoundedPositiveInteger(
      requestTimeoutMs,
      "WhatsApp request timeout",
      5 * 60 * 1000,
    );
    requireBoundedPositiveInteger(
      responseMaxBytes,
      "WhatsApp response byte limit",
      1024 * 1024,
    );

    this.#accessToken = accessToken;
    this.#allowedPhoneNumberIds = normalizeAllowlist(allowedPhoneNumberIds);
    this.#allowedSenderWaIds = normalizeAllowlist(allowedSenderWaIds);
    this.#fetchImpl = fetchImpl;
    this.#maxTextLength = maxTextLength;
    this.#requestTimeoutMs = requestTimeoutMs;
    this.#responseMaxBytes = responseMaxBytes;
    this.graphApiVersion = String(graphApiVersion);
  }

  async sendText({
    phoneNumberId,
    to,
    text,
    replyMessageId = null,
    previewUrl = false,
  } = {}) {
    const normalizedPhoneNumberId = whatsappId(phoneNumberId);
    const normalizedRecipient = whatsappId(to);
    const normalizedReplyMessageId = cleanString(replyMessageId);
    if (!normalizedPhoneNumberId) {
      throw new Error("WhatsApp send requires a valid phoneNumberId");
    }
    if (!normalizedRecipient) {
      throw new Error("WhatsApp send requires a valid recipient");
    }
    if (
      this.#allowedPhoneNumberIds.configured &&
      !this.#allowedPhoneNumberIds.values.has(normalizedPhoneNumberId)
    ) {
      throw safeSendError("WhatsApp send route is not allowlisted");
    }
    if (
      this.#allowedSenderWaIds.configured &&
      !this.#allowedSenderWaIds.values.has(normalizedRecipient)
    ) {
      throw safeSendError("WhatsApp send route is not allowlisted");
    }
    if (typeof text !== "string" || !text.trim()) {
      throw new Error("WhatsApp send requires non-empty text");
    }

    const parts = splitWhatsAppText(text, this.#maxTextLength);
    if (parts.length > WHATSAPP_MAX_TEXT_PARTS) {
      throw new Error("WhatsApp send exceeds the maximum text part count");
    }

    const results = [];
    for (const [index, part] of parts.entries()) {
      try {
        results.push(
          await this.#sendTextPart({
            phoneNumberId: normalizedPhoneNumberId,
            to: normalizedRecipient,
            text: part,
            replyMessageId: index === 0 ? normalizedReplyMessageId : null,
            previewUrl: Boolean(previewUrl),
            partNumber: index + 1,
            partCount: parts.length,
          }),
        );
      } catch (error) {
        if (error instanceof Error) {
          error.partNumber = index + 1;
          error.partCount = parts.length;
          error.sentParts = results;
        }
        throw error;
      }
    }
    return results;
  }

  async #sendTextPart({
    phoneNumberId,
    to,
    text,
    replyMessageId,
    previewUrl,
    partNumber,
    partCount,
  }) {
    const url = new URL(
      `/${this.graphApiVersion}/${encodeURIComponent(phoneNumberId)}/messages`,
      GRAPH_API_ORIGIN,
    );
    const body = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: {
        preview_url: previewUrl,
        body: text,
      },
      ...(replyMessageId
        ? { context: { message_id: replyMessageId } }
        : {}),
    };

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.#requestTimeoutMs);
    timer.unref?.();

    let response;
    let responseBody;
    try {
      response = await abortable(
        this.#fetchImpl(url.href, {
          method: "POST",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${this.#accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        }),
        controller.signal,
      );
      responseBody = await readResponseJson(response, {
        maxBytes: this.#responseMaxBytes,
        signal: controller.signal,
      });
    } catch {
      const error = safeSendError(
        timedOut
          ? "WhatsApp Cloud API request timed out"
          : "WhatsApp Cloud API request failed",
      );
      error.ambiguous = true;
      error.timedOut = timedOut;
      throw error;
    } finally {
      clearTimeout(timer);
    }

    if (!response?.ok) {
      const error = safeSendError(
        `WhatsApp Cloud API send failed (${safeStatus(response?.status)})`,
      );
      if (Number.isSafeInteger(responseBody.data?.error?.code)) {
        error.code = responseBody.data.error.code;
      }
      error.status = Number.isSafeInteger(response?.status)
        ? response.status
        : null;
      throw error;
    }

    if (responseBody.tooLarge) {
      const error = safeSendError(
        "WhatsApp Cloud API response exceeded the configured limit",
      );
      error.ambiguous = true;
      throw error;
    }

    const candidateMessageId = cleanString(responseBody.data?.messages?.[0]?.id);
    const messageId = containsSecret(candidateMessageId, this.#accessToken)
      ? null
      : candidateMessageId;
    if (!messageId) {
      const error = safeSendError("WhatsApp Cloud API returned no message ID");
      error.ambiguous = true;
      throw error;
    }

    return {
      status: Number.isSafeInteger(response?.status) ? response.status : null,
      messageId,
      partNumber,
      partCount,
    };
  }
}

function arrayValue(value) {
  return Array.isArray(value) ? value : [];
}

function cleanString(value) {
  return typeof value === "string" && value.trim()
    ? value.trim()
    : null;
}

function contactProfileName(contacts, senderWaId) {
  const contact = arrayValue(contacts).find(
    (candidate) => cleanString(candidate?.wa_id) === senderWaId,
  );
  return cleanString(contact?.profile?.name);
}

function decodeWebhookPayload(input) {
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    try {
      return JSON.parse(Buffer.from(input).toString("utf8"));
    } catch {
      return null;
    }
  }
  if (typeof input === "string") {
    try {
      return JSON.parse(input);
    } catch {
      return null;
    }
  }
  return input;
}

function graphemeBoundaries(value) {
  const boundaries = [0];
  if (typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    for (const item of segmenter.segment(value)) {
      boundaries.push(item.index + item.segment.length);
    }
    return boundaries;
  }

  let offset = 0;
  for (const codePoint of value) {
    offset += codePoint.length;
    boundaries.push(offset);
  }
  return boundaries;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function normalizeAllowlist(value) {
  if (value == null) return { configured: false, values: new Set() };
  let values;
  if (typeof value === "string") values = value.split(",");
  else if (typeof value?.[Symbol.iterator] === "function") values = [...value];
  else values = [value];

  const normalized = new Set();
  let configured = false;
  for (const item of values) {
    if (typeof item === "string" && item.trim()) configured = true;
    else if (item != null && typeof item !== "string") configured = true;
    const candidate = cleanString(item);
    if (candidate) normalized.add(candidate);
  }
  return { configured, values: normalized };
}

function queryValue(query, name) {
  if (query && typeof query.get === "function") {
    const value = query.get(name);
    return typeof value === "string" ? value : null;
  }
  if (!query || typeof query !== "object") return null;
  const value = query[name];
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : null;
}

async function readResponseJson(response, { maxBytes, signal }) {
  const contentLength = parseContentLength(
    response?.headers?.get?.("content-length"),
  );
  if (contentLength != null && contentLength > maxBytes) {
    await cancelResponseBody(response);
    return { data: null, tooLarge: true };
  }
  if (!response?.body || typeof response.body.getReader !== "function") {
    return { data: null, tooLarge: false };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        Promise.resolve(reader.cancel()).catch(() => {});
        return { data: null, tooLarge: true };
      }
      chunks.push(chunk);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
    }
  }

  if (totalBytes === 0) return { data: null, tooLarge: false };
  try {
    return {
      data: JSON.parse(Buffer.concat(chunks, totalBytes).toString("utf8")),
      tooLarge: false,
    };
  } catch {
    return { data: null, tooLarge: false };
  }
}

function abortable(value, signal) {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(value).then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function abortError() {
  const error = new Error("operation aborted");
  error.name = "AbortError";
  return error;
}

async function cancelResponseBody(response) {
  try {
    await response?.body?.cancel?.();
  } catch {
  }
}

function containsSecret(value, secret) {
  if (!value || !secret) return false;
  return secret.length >= 8 ? value.includes(secret) : value === secret;
}

function parseContentLength(value) {
  if (!value || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function rawBodyBuffer(value) {
  if (typeof value === "string") return Buffer.from(value, "utf8");
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  return null;
}

function requireBoundedPositiveInteger(value, label, maximum) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new TypeError(`${label} must be a positive integer no greater than ${maximum}`);
  }
}

function safeSendError(message) {
  const error = new Error(message);
  error.name = "WhatsAppCloudApiError";
  return error;
}

function safeStatus(status) {
  return Number.isSafeInteger(status) ? status : "unknown status";
}

function secretBuffer(value) {
  if (typeof value === "string" && value.length > 0) {
    return Buffer.from(value, "utf8");
  }
  if (Buffer.isBuffer(value) && value.length > 0) return value;
  if (value instanceof Uint8Array && value.byteLength > 0) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function secureStringEqual(left, right) {
  const leftDigest = createHash("sha256").update(left, "utf8").digest();
  const rightDigest = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

function whatsappId(value) {
  const candidate = cleanString(value);
  return candidate && WHATSAPP_ID_RE.test(candidate) ? candidate : null;
}
