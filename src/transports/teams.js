import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

const SDK_ADAPTER = Symbol("teams-sdk-adapter");
const DEFAULT_MAX_TEXT_BYTES = 64 * 1024;
const DEFAULT_REPLY_CONTEXT_TTL_MS = 60 * 60 * 1000;
const DEFAULT_SDK_AUTH_TIMEOUT_MS = 15 * 1000;
const DEFAULT_SDK_REPLY_TIMEOUT_MS = 30 * 1000;
const DEFAULT_MAX_OUTBOUND_CHUNKS = 32;
const MAX_REPLY_CONTEXTS = 1000;
const MAX_SDK_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_OUTBOUND_CHUNKS = 128;

export async function createTeamsSdkTransport(options = {}) {
  const appId = requiredConfigurationText(
    options.appId ?? process.env.TEAMS_APP_ID,
    "teams_app_id_required",
  );
  const appPassword = requiredConfigurationText(
    options.appPassword ?? process.env.TEAMS_APP_PASSWORD,
    "teams_app_password_required",
  );
  const sdkModule = options.sdkModule || await loadTeamsSdkModule();
  if (typeof sdkModule?.App !== "function") {
    throw new TeamsTransportError("teams_sdk_module_invalid", 500);
  }
  const messagingEndpoint = options.messagingEndpoint || "/webhook/teams";
  if (!/^\/[A-Za-z0-9/_-]+$/.test(messagingEndpoint)) {
    throw new TeamsTransportError("teams_messaging_endpoint_invalid", 500);
  }

  const appOptions = {
    clientId: appId,
    clientSecret: appPassword,
    skipAuth: false,
    messagingEndpoint,
    httpServerAdapter: options.httpServerAdapter || createDirectSdkHttpAdapter(),
  };
  const tenantId = optionalText(options.tenantId ?? process.env.TEAMS_TENANT_ID);
  if (tenantId) appOptions.tenantId = tenantId;
  const serviceUrl = optionalText(options.serviceUrl ?? process.env.TEAMS_SERVICE_URL);
  if (serviceUrl) appOptions.serviceUrl = serviceUrl;
  if (options.logger) appOptions.logger = options.logger;
  if (options.cloud) appOptions.cloud = options.cloud;

  let app;
  try {
    app = new sdkModule.App(appOptions);
  } catch {
    throw new TeamsTransportError("teams_sdk_app_initialization_failed", 500);
  }
  return createTeamsTransport({
    ...options,
    sdkAdapter: undefined,
    sdkApp: app,
  });
}

export function createTeamsTransport(options = {}) {
  const sdk = options.sdkAdapter || createTeamsAppAdapter(options.sdkApp);
  if (sdk?.[SDK_ADAPTER] !== true) {
    throw new TeamsTransportError("teams_sdk_adapter_required", 500);
  }

  const allowedServiceUrlOrigins = normalizeAllowedOrigins(
    options.allowedServiceUrlOrigins,
  );
  if (allowedServiceUrlOrigins.size === 0) {
    throw new TeamsTransportError("teams_service_url_origins_required", 500);
  }

  const allowlists = {
    tenant: normalizeAllowlist(options.allowedTenantIds, "teams_tenant_allowlist_invalid"),
    team: normalizeAllowlist(options.allowedTeamIds, "teams_team_allowlist_invalid"),
    conversation: normalizeAllowlist(
      options.allowedConversationIds,
      "teams_conversation_allowlist_invalid",
    ),
    user: normalizeAllowlist(options.allowedUserIds, "teams_user_allowlist_invalid"),
  };
  const expectedServiceUrl = normalizeExpectedServiceUrl(options.expectedServiceUrl);
  const maxTextBytes = positiveInteger(
    options.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES,
    "teams_max_text_bytes_invalid",
  );
  const replyContextTtlMs = positiveInteger(
    options.replyContextTtlMs ?? DEFAULT_REPLY_CONTEXT_TTL_MS,
    "teams_reply_context_ttl_invalid",
  );
  const authTimeoutMs = boundedPositiveInteger(
    options.authTimeoutMs ?? DEFAULT_SDK_AUTH_TIMEOUT_MS,
    MAX_SDK_TIMEOUT_MS,
    "teams_sdk_auth_timeout_invalid",
  );
  const replyTimeoutMs = boundedPositiveInteger(
    options.replyTimeoutMs ?? DEFAULT_SDK_REPLY_TIMEOUT_MS,
    MAX_SDK_TIMEOUT_MS,
    "teams_sdk_reply_timeout_invalid",
  );
  const maxOutboundChunks = boundedPositiveInteger(
    options.maxOutboundChunks ?? DEFAULT_MAX_OUTBOUND_CHUNKS,
    MAX_OUTBOUND_CHUNKS,
    "teams_max_outbound_chunks_invalid",
  );
  const clock = normalizeClock(options.clock);
  const replyContexts = new Map();

  return Object.freeze({
    async verifyIncoming({ authorization, activity } = {}) {
      requireBearerAuthorization(authorization);
      const authenticated = await withTimeout(
        Promise.resolve().then(() => sdk.authenticate({ authorization, activity })),
        authTimeoutMs,
        "teams_sdk_auth_timeout",
      );
      const normalized = normalizeAuthenticatedActivity(authenticated, {
        allowedServiceUrlOrigins,
        allowlists,
        expectedServiceUrl,
      });
      if (normalized.status !== "accepted") return normalized;

      pruneReplyContexts(replyContexts, clock(), replyContextTtlMs);
      const replyHandle = randomUUID();
      const route = Object.freeze({ ...normalized.route, replyHandle });
      replyContexts.set(replyHandle, {
        createdAt: clock(),
        reply: authenticated.reply,
        route,
      });
      trimReplyContexts(replyContexts);

      const incoming = Object.freeze({
        ...normalized.incoming,
        route,
      });
      return Object.freeze({
        status: "accepted",
        text: normalized.text,
        route,
        incoming,
      });
    },

    async sendText({ route, text } = {}) {
      const checkedRoute = validateOutboundRoute(
        route,
        allowedServiceUrlOrigins,
        allowlists,
        expectedServiceUrl,
      );
      const chunks = splitTeamsText(text, { maxBytes: maxTextBytes });
      if (chunks.length === 0) {
        throw new TeamsTransportError("teams_outbound_text_required", 400);
      }
      if (chunks.length > maxOutboundChunks) {
        throw new TeamsTransportError("teams_too_many_chunks", 400);
      }

      const now = clock();
      pruneReplyContexts(replyContexts, now, replyContextTtlMs);
      const context = replyContexts.get(checkedRoute.replyHandle);
      if (context && !sameReplyRoute(context.route, checkedRoute)) {
        throw new TeamsTransportError("teams_reply_route_mismatch", 403);
      }

      const activityIds = [];
      for (const chunk of chunks) {
        let sent;
        try {
          const activity = {
            type: "message",
            text: chunk,
            textFormat: "plain",
          };
          sent = await withTimeout(
            Promise.resolve().then(() => context
              ? context.reply(activity)
              : sdk.sendProactive({ route: checkedRoute, activity })),
            replyTimeoutMs,
            "teams_sdk_reply_timeout",
          );
        } catch (error) {
          if (error instanceof TeamsTransportError) throw error;
          throw new TeamsTransportError("teams_sdk_reply_failed", 502);
        }
        const id = safeIdentifier(sent?.id);
        activityIds.push(id || null);
      }
      return Object.freeze({ ok: true, sent: chunks.length, activityIds });
    },
  });
}

export function createTeamsAppAdapter(app) {
  if (!app) throw new TeamsTransportError("teams_sdk_app_required", 500);
  if (app.options?.skipAuth === true) {
    throw new TeamsTransportError("teams_sdk_skip_auth_forbidden", 500);
  }
  if (
    typeof app.use !== "function" ||
    typeof app.initialize !== "function" ||
    typeof app.server?.handleRequest !== "function" ||
    typeof app.reply !== "function"
  ) {
    throw new TeamsTransportError("teams_sdk_app_contract_invalid", 500);
  }

  const activeRequest = new AsyncLocalStorage();
  let initializePromise;
  const ensureInitialized = async () => {
    initializePromise ||= Promise.resolve().then(() => app.initialize());
    try {
      await initializePromise;
    } catch {
      throw new TeamsTransportError("teams_sdk_initialization_failed", 500);
    }
  };
  app.use(async (context) => {
    const transaction = activeRequest.getStore();
    if (!transaction) {
      return typeof context?.next === "function" ? context.next() : undefined;
    }
    transaction.context = context;
    return { status: 200 };
  });

  const adapter = {
    [SDK_ADAPTER]: true,
    async authenticate({ authorization, activity }) {
      requireBearerAuthorization(authorization);
      if (!isRecord(activity)) {
        throw new TeamsTransportError("teams_activity_invalid", 400);
      }
      await ensureInitialized();

      const transaction = { context: null };
      let response;
      try {
        response = await activeRequest.run(transaction, () =>
          app.server.handleRequest({
            headers: { authorization },
            body: activity,
          }),
        );
      } catch {
        throw new TeamsTransportError("teams_sdk_request_failed", 500);
      }

      const status = Number(response?.status || 0);
      if (status === 401 || status === 403) {
        throw new TeamsTransportError("teams_sdk_authentication_failed", status);
      }
      if (status < 200 || status >= 300) {
        throw new TeamsTransportError("teams_sdk_request_rejected", 502);
      }
      const context = transaction.context;
      if (!context || !isRecord(context.activity) || typeof context.reply !== "function") {
        throw new TeamsTransportError("teams_sdk_authenticated_context_missing", 500);
      }

      return Object.freeze({
        activity: context.activity,
        ref: isRecord(context.ref) ? context.ref : null,
        reply: context.reply.bind(context),
      });
    },
    async sendProactive({ route, activity }) {
      await ensureInitialized();
      try {
        return await app.reply(route.conversationId, route.activityId, activity);
      } catch {
        throw new TeamsTransportError("teams_sdk_proactive_send_failed", 502);
      }
    },
  };
  return Object.freeze(adapter);
}

export function splitTeamsText(value, options = {}) {
  const maxBytes = positiveInteger(
    typeof options === "number" ? options : options.maxBytes ?? DEFAULT_MAX_TEXT_BYTES,
    "teams_max_text_bytes_invalid",
  );
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  if (!text.trim()) return [];
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return [text];

  const graphemes = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
    (part) => part.segment,
  );
  const chunks = [];
  let offset = 0;
  while (offset < graphemes.length) {
    let low = offset + 1;
    let high = graphemes.length;
    let end = offset;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const candidate = graphemes.slice(offset, middle).join("");
      if (Buffer.byteLength(candidate, "utf8") <= maxBytes) {
        end = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (end === offset) {
      throw new TeamsTransportError("teams_max_text_bytes_too_small", 500);
    }

    if (end < graphemes.length) {
      const preferred = preferredBoundary(graphemes, offset, end);
      if (preferred > offset) end = preferred;
    }
    chunks.push(graphemes.slice(offset, end).join(""));
    offset = end;
  }
  return chunks;
}

export class TeamsTransportError extends Error {
  constructor(code, status) {
    super(code);
    this.name = "TeamsTransportError";
    this.code = code;
    this.status = status;
  }
}

function normalizeAuthenticatedActivity(authenticated, {
  allowedServiceUrlOrigins,
  allowlists,
  expectedServiceUrl,
}) {
  if (!isRecord(authenticated) || !isRecord(authenticated.activity)) {
    throw new TeamsTransportError("teams_sdk_authenticated_activity_missing", 500);
  }
  const activity = authenticated.activity;
  if (activity.channelId !== "msteams") {
    return Object.freeze({ status: "ignored", reason: "unsupported_channel" });
  }
  if (activity.type !== "message") {
    return Object.freeze({ status: "ignored", reason: "unsupported_activity_type" });
  }

  const sender = normalizeAccount(activity.from, "teams_sender_required");
  const recipient = normalizeAccount(activity.recipient, "teams_recipient_required");
  if (isBotOrSelf(sender, recipient)) {
    return Object.freeze({ status: "ignored", reason: "bot_or_self_message" });
  }

  const text = typeof activity.text === "string" ? activity.text.trim() : "";
  if (!text) return Object.freeze({ status: "ignored", reason: "empty_message" });

  const activityServiceUrl = requiredText(
    activity.serviceUrl,
    "teams_service_url_required",
  );
  const refServiceUrl = requiredText(
    authenticated.ref?.serviceUrl,
    "teams_sdk_service_url_reference_missing",
  );
  if (removeTrailingSlash(activityServiceUrl) !== refServiceUrl) {
    throw new TeamsTransportError("teams_sdk_service_url_reference_mismatch", 403);
  }
  const serviceUrl = refServiceUrl;
  if (expectedServiceUrl && serviceUrl !== expectedServiceUrl) {
    throw new TeamsTransportError("teams_service_url_mismatch", 403);
  }
  const serviceOrigin = requireAllowedServiceUrl(serviceUrl, allowedServiceUrlOrigins);
  const conversationId = requiredText(
    activity.conversation?.id,
    "teams_conversation_id_required",
  );
  const activityId = requiredText(activity.id, "teams_activity_id_required");
  const tenantId = optionalText(
    activity.channelData?.tenant?.id || activity.conversation?.tenantId,
  );
  const teamId = optionalText(
    activity.channelData?.team?.id || activity.channelData?.teamId,
  );

  requireAllowed(tenantId, allowlists.tenant, "teams_tenant_not_allowed");
  requireAllowed(teamId, allowlists.team, "teams_team_not_allowed");
  requireAllowed(
    conversationId,
    allowlists.conversation,
    "teams_conversation_not_allowed",
  );
  if (
    allowlists.user.size > 0 &&
    ![sender.id, sender.aadObjectId].some((value) => value && allowlists.user.has(value))
  ) {
    throw new TeamsTransportError("teams_user_not_allowed", 403);
  }

  const route = Object.freeze({
    transport: "teams",
    serviceUrl,
    signedServiceUrl: serviceUrl,
    serviceOrigin,
    conversationId,
    activityId,
    tenantId,
    teamId,
    sender,
    recipient,
    locale: optionalText(activity.locale),
  });
  const incoming = Object.freeze({
    transport: "teams",
    event: "message",
    guid: activityId,
    text,
    attachments: [],
    chatGuid: conversationId,
    handle: sender.id,
    isFromMe: false,
    partIndex: 0,
    replyContext: Object.freeze({ targetGuid: null }),
    route,
  });
  return Object.freeze({ status: "accepted", text, route, incoming });
}

function validateOutboundRoute(route, allowedOrigins, allowlists, expectedServiceUrl) {
  if (!isRecord(route) || route.transport !== "teams") {
    throw new TeamsTransportError("teams_route_invalid", 400);
  }
  const serviceUrl = requiredText(route.serviceUrl, "teams_service_url_required");
  if (route.signedServiceUrl !== serviceUrl) {
    throw new TeamsTransportError("teams_signed_service_url_mismatch", 403);
  }
  if (expectedServiceUrl && serviceUrl !== expectedServiceUrl) {
    throw new TeamsTransportError("teams_service_url_mismatch", 403);
  }
  requireAllowedServiceUrl(serviceUrl, allowedOrigins);
  const conversationId = requiredText(
    route.conversationId,
    "teams_conversation_id_required",
  );
  requiredText(route.activityId, "teams_activity_id_required");
  requiredText(route.replyHandle, "teams_reply_handle_required");
  const sender = normalizeAccount(route.sender, "teams_sender_required");
  requireAllowed(route.tenantId, allowlists.tenant, "teams_tenant_not_allowed");
  requireAllowed(route.teamId, allowlists.team, "teams_team_not_allowed");
  requireAllowed(
    conversationId,
    allowlists.conversation,
    "teams_conversation_not_allowed",
  );
  if (
    allowlists.user.size > 0 &&
    ![sender.id, sender.aadObjectId].some((value) => value && allowlists.user.has(value))
  ) {
    throw new TeamsTransportError("teams_user_not_allowed", 403);
  }
  return route;
}

function normalizeExpectedServiceUrl(value) {
  const text = optionalText(value);
  if (!text) return "";
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new TeamsTransportError("teams_service_url_invalid", 500);
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new TeamsTransportError("teams_service_url_invalid", 500);
  }
  return removeTrailingSlash(url.href);
}

function sameReplyRoute(expected, actual) {
  if (!isRecord(expected) || !isRecord(actual)) return false;
  for (const key of [
    "transport",
    "serviceUrl",
    "signedServiceUrl",
    "serviceOrigin",
    "conversationId",
    "activityId",
    "tenantId",
    "teamId",
    "replyHandle",
  ]) {
    if (optionalText(expected[key]) !== optionalText(actual[key])) return false;
  }
  for (const account of ["sender", "recipient"]) {
    for (const key of ["id", "aadObjectId"]) {
      if (optionalText(expected[account]?.[key]) !== optionalText(actual[account]?.[key])) {
        return false;
      }
    }
  }
  return true;
}

function requireBearerAuthorization(value) {
  const authorization = String(value || "");
  if (!/^Bearer [A-Za-z0-9_~+./=-]+$/i.test(authorization)) {
    throw new TeamsTransportError("teams_bearer_authorization_required", 401);
  }
}

function normalizeAllowedOrigins(values) {
  const origins = normalizeAllowlist(values, "teams_service_url_origins_invalid");
  const normalized = new Set();
  for (const value of origins) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new TeamsTransportError("teams_service_url_origin_invalid", 500);
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.pathname !== "/" && url.pathname !== "") ||
      (value !== url.origin && value !== `${url.origin}/`)
    ) {
      throw new TeamsTransportError("teams_service_url_origin_invalid", 500);
    }
    normalized.add(url.origin);
  }
  return normalized;
}

function requireAllowedServiceUrl(value, allowedOrigins) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TeamsTransportError("teams_service_url_invalid", 403);
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !allowedOrigins.has(url.origin)
  ) {
    throw new TeamsTransportError("teams_service_url_not_allowed", 403);
  }
  return url.origin;
}

function normalizeAllowlist(value, code) {
  if (value == null || value === "") return new Set();
  let entries;
  if (typeof value === "string") entries = value.split(",");
  else if (Array.isArray(value) || value instanceof Set) entries = [...value];
  else throw new TeamsTransportError(code, 500);
  const result = new Set();
  for (const entry of entries) {
    const normalized = String(entry ?? "").trim();
    if (normalized) result.add(normalized);
  }
  return result;
}

function requireAllowed(value, allowed, code) {
  if (allowed.size > 0 && (!value || !allowed.has(value))) {
    throw new TeamsTransportError(code, 403);
  }
}

function normalizeAccount(value, code) {
  if (!isRecord(value)) throw new TeamsTransportError(code, 400);
  const account = { id: requiredText(value.id, code) };
  for (const key of ["name", "aadObjectId", "role"]) {
    const text = optionalText(value[key]);
    if (text) account[key] = text;
  }
  return Object.freeze(account);
}

function isBotOrSelf(sender, recipient) {
  return (
    sender.role?.toLowerCase() === "bot" ||
    sender.id === recipient.id ||
    sender.id.startsWith("28:")
  );
}

function pruneReplyContexts(contexts, now, ttlMs) {
  for (const [key, value] of contexts) {
    if (!Number.isFinite(value?.createdAt) || value.createdAt + ttlMs <= now) {
      contexts.delete(key);
    }
  }
}

function trimReplyContexts(contexts) {
  while (contexts.size > MAX_REPLY_CONTEXTS) {
    const oldest = contexts.keys().next().value;
    if (!oldest) return;
    contexts.delete(oldest);
  }
}

function preferredBoundary(codePoints, start, end) {
  const minimum = start + Math.floor((end - start) / 2);
  for (let index = end - 1; index >= minimum; index -= 1) {
    if (codePoints[index] === "\n") return index + 1;
  }
  for (let index = end - 1; index >= minimum; index -= 1) {
    if (/\s/u.test(codePoints[index])) return index + 1;
  }
  return end;
}

function normalizeClock(value) {
  if (value == null) return Date.now;
  const clock = typeof value === "function" ? value : value.now?.bind(value);
  if (typeof clock !== "function") {
    throw new TeamsTransportError("teams_clock_invalid", 500);
  }
  return () => {
    const now = Number(clock());
    if (!Number.isFinite(now)) throw new TeamsTransportError("teams_clock_invalid", 500);
    return now;
  };
}

async function loadTeamsSdkModule() {
  try {
    return await import("@microsoft/teams.apps");
  } catch {
    throw new TeamsTransportError("teams_sdk_dependency_missing", 500);
  }
}

function createDirectSdkHttpAdapter() {
  return Object.freeze({
    registerRoute() {},
    serveStatic() {},
  });
}

async function withTimeout(promise, timeoutMs, code) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new TeamsTransportError(code, 504)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function boundedPositiveInteger(value, maximum, code) {
  const number = positiveInteger(value, code);
  if (number > maximum) throw new TeamsTransportError(code, 500);
  return number;
}

function positiveInteger(value, code) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new TeamsTransportError(code, 500);
  }
  return number;
}

function requiredText(value, code) {
  const text = optionalText(value);
  if (!text) throw new TeamsTransportError(code, 400);
  return text;
}

function requiredConfigurationText(value, code) {
  const text = optionalText(value);
  if (!text) throw new TeamsTransportError(code, 500);
  return text;
}

function optionalText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function safeIdentifier(value) {
  const text = optionalText(value);
  return text && text.length <= 1024 ? text : "";
}

function removeTrailingSlash(value) {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
