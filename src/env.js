import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function loadDotEnv(filePath = path.resolve(process.cwd(), ".env")) {
  const target = path.resolve(filePath);
  const stat = lstatIfPresent(target);
  if (!stat) return;
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("dotenv_must_be_regular_file");
  if ((stat.mode & 0o077) !== 0) throw new Error("dotenv_permissions_must_be_0600");
  if (stat.size > 256 * 1024) throw new Error("dotenv_too_large");
  const text = fs.readFileSync(target, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key] !== undefined) continue;
    let value = rawValue.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

export function getConfig() {
  loadDotEnv();
  const dataDir =
    process.env.BRIDGE_DATA_DIR ||
    path.join(os.homedir(), ".codex-debug-bridge");
  const stateDir = process.env.BRIDGE_STATE_DIR || path.join(dataDir, "state");
  const logDir = process.env.BRIDGE_LOG_DIR || path.join(dataDir, "logs");
  const attachmentDir = process.env.ATTACHMENT_DIR || path.join(stateDir, "attachments");
  const codexRemoteDebugPort = Number(process.env.CODEX_REMOTE_DEBUG_PORT || 9229);
  return {
    dataDir,
    stateDir,
    logDir,
    attachmentDir,
    bridgeHost: process.env.BRIDGE_HOST || "127.0.0.1",
    bridgePort: Number(process.env.BRIDGE_PORT || 3099),
    trustProfile: process.env.BRIDGE_TRUST_PROFILE || "review",
    bridgeAuthTokenFile:
      process.env.BRIDGE_AUTH_TOKEN_FILE || path.join(dataDir, "auth", "token"),
    transportMaxBodyBytes: Number(
      process.env.TRANSPORT_MAX_BODY_BYTES || 2 * 1024 * 1024,
    ),
    blueBubblesEnabled: parseBool(process.env.BLUEBUBBLES_ENABLED, true),
    blueBubblesWebhookSecret:
      process.env.BLUEBUBBLES_WEBHOOK_SECRET || "",
    blueBubblesBaseUrl:
      process.env.BLUEBUBBLES_BASE_URL || "http://127.0.0.1:1234",
    blueBubblesPassword: process.env.BLUEBUBBLES_PASSWORD || "",
    blueBubblesSendTextPath:
      process.env.BLUEBUBBLES_SEND_TEXT_PATH || "/api/v1/message/text",
    blueBubblesThreadedReplies: parseBool(
      process.env.BLUEBUBBLES_THREADED_REPLIES,
      false,
    ),
    faceTimeAutoAnswer: parseBool(process.env.FACETIME_AUTO_ANSWER, false),
    faceTimeAutoAnswerAllowedCallers: parseList(
      process.env.FACETIME_AUTO_ANSWER_ALLOWED_CALLERS,
      normalizeFaceTimeCallerForConfig,
    ),
    faceTimeAutoAnswerTimeoutMs: Number(
      process.env.FACETIME_AUTO_ANSWER_TIMEOUT_MS || 60_000,
    ),
    faceTimeLinkAppEnabled: parseBool(
      process.env.FACETIME_LINK_APP_ENABLED,
      false,
    ),
    faceTimeLinkAppScript: process.env.FACETIME_LINK_APP_SCRIPT || "",
    faceTimeLinkAppPython:
      process.env.FACETIME_LINK_APP_PYTHON || "/usr/bin/python3",
    faceTimeLinkAppLogDir:
      process.env.FACETIME_LINK_APP_LOG_DIR ||
      path.join(logDir, "facetime-link-app"),
    faceTimeLinkAppDebugPort: Number(
      process.env.FACETIME_LINK_APP_DEBUG_PORT || 9333,
    ),
    faceTimeLinkAppJoinName:
      process.env.FACETIME_LINK_APP_JOIN_NAME || "Assistant",
    faceTimeLinkAdmitTimeoutMs: Number(
      process.env.FACETIME_LINK_ADMIT_TIMEOUT_MS || 30_000,
    ),
    faceTimeLinkJoinTimeoutMs: Number(
      process.env.FACETIME_LINK_JOIN_TIMEOUT_MS || 35_000,
    ),
    faceTimeAudioProbeEnabled: parseBool(
      process.env.FACETIME_AUDIO_PROBE_ENABLED,
      false,
    ),
    faceTimeAudioProbeFfmpeg:
      process.env.FACETIME_AUDIO_PROBE_FFMPEG || "ffmpeg",
    faceTimeAudioProbeInput:
      process.env.FACETIME_AUDIO_PROBE_INPUT || ":0",
    faceTimeAudioProbeDir:
      process.env.FACETIME_AUDIO_PROBE_DIR ||
      path.join(stateDir, "facetime-audio", "probes"),
    faceTimeAudioProbeDelayMs: Number(
      process.env.FACETIME_AUDIO_PROBE_DELAY_MS || 1500,
    ),
    faceTimeAudioProbeDurationSeconds: Number(
      process.env.FACETIME_AUDIO_PROBE_DURATION_SECONDS || 12,
    ),
    faceTimeAudioProbeTranscribe: parseBool(
      process.env.FACETIME_AUDIO_PROBE_TRANSCRIBE,
      false,
    ),
    codexRemoteDebugPort,
    codexRemoteDebugUrl:
      process.env.CODEX_REMOTE_DEBUG_URL || `http://127.0.0.1:${codexRemoteDebugPort}`,
    codexAppPath: process.env.CODEX_APP_PATH || "/Applications/Codex.app",
    codexWakeBeforePrompt: parseBool(process.env.CODEX_WAKE_BEFORE_PROMPT, true),
    codexWakeAllTargetsBeforePrompt: parseBool(
      process.env.CODEX_WAKE_ALL_TARGETS_BEFORE_PROMPT,
      false,
    ),
    codexWakeAppBeforePrompt: parseBool(
      process.env.CODEX_WAKE_APP_BEFORE_PROMPT,
      false,
    ),
    codexBringToFrontBeforePrompt: parseBool(
      process.env.CODEX_BRING_TO_FRONT_BEFORE_PROMPT,
      false,
    ),
    codexControlCommandsEnabled: parseBool(
      process.env.CODEX_CONTROL_COMMANDS_ENABLED,
      false,
    ),
    codexRendererKeepAliveMs: Number(
      process.env.CODEX_RENDERER_KEEPALIVE_MS || 0,
    ),
    codexPreferredThreadId: String(process.env.CODEX_PREFERRED_THREAD_ID || "").trim(),
    codexPreferredThreadTitle: String(process.env.CODEX_PREFERRED_THREAD_TITLE || "").trim(),
    codexPreferredThreadTimeoutMs: Number(
      process.env.CODEX_PREFERRED_THREAD_TIMEOUT_MS || 60_000,
    ),
    codexPostRestartThreadDelayMs: Number(
      process.env.CODEX_POST_RESTART_THREAD_DELAY_MS || 30_000,
    ),
    codexPostRestartReadyTimeoutMs: Number(
      process.env.CODEX_POST_RESTART_READY_TIMEOUT_MS ||
        process.env.CODEX_POST_RESTART_THREAD_DELAY_MS ||
        60_000,
    ),
    codexReadyModelTexts: parseList(process.env.CODEX_READY_MODEL_TEXT),
    codexReadyReasoningTexts: parseList(process.env.CODEX_READY_REASONING_TEXT),
    codexReadyStatePath:
      process.env.CODEX_READY_STATE_PATH ||
      path.join(stateDir, "codex-ui-ready-state.json"),
    codexDesiredStatePath:
      process.env.CODEX_DESIRED_STATE_PATH ||
      path.join(stateDir, "codex-ui-desired-state.json"),
    codexConfigPath:
      process.env.CODEX_CONFIG_PATH || path.join(os.homedir(), ".codex", "config.toml"),
    codexCdpRequestTimeoutMs: Number(
      process.env.CODEX_CDP_REQUEST_TIMEOUT_MS || 60_000,
    ),
    autoSend: parseBool(process.env.BRIDGE_AUTO_SEND, false),
    authorityDir: process.env.BRIDGE_AUTHORITY_DIR || "",
    contextHelpersEnabled: parseBool(
      process.env.CONTEXT_HELPERS_ENABLED,
      Boolean(process.env.CONTEXT_HELPERS_MANIFEST),
    ),
    contextHelpersManifest: process.env.CONTEXT_HELPERS_MANIFEST || "",
    contextHelpersTimeoutMs: Number(
      process.env.CONTEXT_HELPERS_TIMEOUT_MS || 2500,
    ),
    contextHelpersMaxBytes: Number(
      process.env.CONTEXT_HELPERS_MAX_BYTES || 64 * 1024,
    ),
    includeTransportIdentifiersInPrompt: parseBool(
      process.env.INCLUDE_TRANSPORT_IDENTIFIERS_IN_PROMPT,
      false,
    ),
    incomingAttachmentMaxBytes: Number(
      process.env.INCOMING_ATTACHMENT_MAX_BYTES || 25 * 1024 * 1024,
    ),
    incomingJobLogPath:
      process.env.INCOMING_JOB_LOG_PATH ||
      path.join(stateDir, "bluebubbles-incoming-jobs.jsonl"),
    incomingJobLogMaxBytes: Number(
      process.env.INCOMING_JOB_LOG_MAX_BYTES || 1024 * 1024,
    ),
    transportInboxPath:
      process.env.TRANSPORT_INBOX_PATH ||
      path.join(stateDir, "transport-inbox.jsonl"),
    transportInboxMaxBytes: Number(
      process.env.TRANSPORT_INBOX_MAX_BYTES || 4 * 1024 * 1024,
    ),
    transportInboxTtlMs: Number(
      process.env.TRANSPORT_INBOX_TTL_MS || 24 * 60 * 60 * 1000,
    ),
    pendingReplyPath:
      process.env.PENDING_REPLY_PATH ||
      path.join(stateDir, "pending-replies.json"),
    pendingReplyMaxBytes: Number(
      process.env.PENDING_REPLY_MAX_BYTES || 4 * 1024 * 1024,
    ),
    messageIndexPath:
      process.env.MESSAGE_INDEX_PATH ||
      path.join(stateDir, "bluebubbles-message-index.jsonl"),
    threadRelayStatePath:
      process.env.THREAD_RELAY_STATE_PATH ||
      path.join(stateDir, "codex-debug-bridge-thread-relay.json"),
    audioTranscriptCachePath:
      process.env.AUDIO_TRANSCRIPT_CACHE_PATH ||
      path.join(stateDir, "audio-transcripts.json"),
    richLinkAssetDir:
      process.env.RICH_LINK_ASSET_DIR ||
      path.join(stateDir, "rich-link-previews"),
    outgoingDedupeTtlMs: Number(process.env.OUTGOING_DEDUPE_TTL_MS || 60_000),
    typingIndicatorsEnabled: parseBool(
      process.env.TYPING_INDICATORS_ENABLED,
      false,
    ),
    responseTimeoutMs: Number(process.env.CODEX_RESPONSE_TIMEOUT_MS || 900000),
    allowedChatGuids: parseList(process.env.ALLOWED_CHAT_GUIDS),
    allowedHandles: parseList(process.env.ALLOWED_HANDLES),
    telegramEnabled: parseBool(process.env.TELEGRAM_ENABLED, false),
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || "",
    telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET || "",
    telegramAllowedChatIds: parseList(process.env.TELEGRAM_ALLOWED_CHAT_IDS),
    telegramAllowedUserIds: parseList(process.env.TELEGRAM_ALLOWED_USER_IDS),
    slackEnabled: parseBool(process.env.SLACK_ENABLED, false),
    slackBotToken: process.env.SLACK_BOT_TOKEN || "",
    slackSigningSecret: process.env.SLACK_SIGNING_SECRET || "",
    slackBotUserId: process.env.SLACK_BOT_USER_ID || "",
    slackAllowedTeamIds: parseList(process.env.SLACK_ALLOWED_TEAM_IDS),
    slackAllowedChannelIds: parseList(process.env.SLACK_ALLOWED_CHANNEL_IDS),
    slackAllowedUserIds: parseList(process.env.SLACK_ALLOWED_USER_IDS),
    whatsappEnabled: parseBool(process.env.WHATSAPP_ENABLED, false),
    whatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN || "",
    whatsappAppSecret: process.env.WHATSAPP_APP_SECRET || "",
    whatsappVerifyToken: process.env.WHATSAPP_VERIFY_TOKEN || "",
    whatsappGraphApiVersion: process.env.WHATSAPP_GRAPH_API_VERSION || "",
    whatsappAllowedPhoneNumberIds: parseList(
      process.env.WHATSAPP_ALLOWED_PHONE_NUMBER_IDS,
    ),
    whatsappAllowedSenderIds: parseList(process.env.WHATSAPP_ALLOWED_SENDER_IDS),
    teamsEnabled: parseBool(process.env.TEAMS_ENABLED, false),
    teamsAppId: process.env.TEAMS_APP_ID || "",
    teamsAppPassword: process.env.TEAMS_APP_PASSWORD || "",
    teamsServiceUrl: normalizeTeamsServiceUrlForConfig(
      process.env.TEAMS_SERVICE_URL,
    ),
    teamsAllowedServiceUrlOrigins: parseList(
      process.env.TEAMS_ALLOWED_SERVICE_URL_ORIGINS,
      normalizeUrlOriginForConfig,
    ),
    teamsAllowedTenantIds: parseList(process.env.TEAMS_ALLOWED_TENANT_IDS),
    teamsAllowedTeamIds: parseList(process.env.TEAMS_ALLOWED_TEAM_IDS),
    teamsAllowedConversationIds: parseList(
      process.env.TEAMS_ALLOWED_CONVERSATION_IDS,
    ),
    teamsAllowedUserIds: parseList(process.env.TEAMS_ALLOWED_USER_IDS),
    openaiApiKey: process.env.OPENAI_API_KEY || "",
    openaiBaseUrl: (process.env.OPENAI_BASE_URL || "https://api.openai.com").replace(
      /\/+$/,
      "",
    ),
    audioTranscriptionEnabled: parseBool(
      process.env.AUDIO_TRANSCRIPTION_ENABLED,
      false,
    ),
    audioTranscriptionModel:
      process.env.AUDIO_TRANSCRIPTION_MODEL || "gpt-4o-mini-transcribe",
    audioTranscriptionTimeoutMs: Number(
      process.env.AUDIO_TRANSCRIPTION_TIMEOUT_MS || 60_000,
    ),
    audioTranscriptionMaxBytes: Number(
      process.env.AUDIO_TRANSCRIPTION_MAX_BYTES || 25 * 1024 * 1024,
    ),
    audioTranscriptionMaxDurationSeconds: Number(
      process.env.AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS || 60,
    ),
    currentContextTimeZone:
      process.env.CURRENT_CONTEXT_TIME_ZONE || "",
  };
}

export function validateRuntimeConfig(config) {
  if (!isLoopbackHost(config.bridgeHost)) {
    throw new Error("BRIDGE_HOST must be a loopback address in the public bridge");
  }
  if (!Number.isInteger(config.bridgePort) || config.bridgePort < 1 || config.bridgePort > 65535) {
    throw new Error("BRIDGE_PORT must be a valid TCP port");
  }
  if (!["review", "full"].includes(config.trustProfile)) {
    throw new Error("BRIDGE_TRUST_PROFILE must be review or full");
  }
  const blueBubblesEnabled = config.blueBubblesEnabled !== false;
  const enabledTransports = [
    blueBubblesEnabled,
    config.telegramEnabled,
    config.slackEnabled,
    config.whatsappEnabled,
    config.teamsEnabled,
  ].filter(Boolean).length;
  if (enabledTransports === 0) {
    throw new Error("Enable at least one messaging transport before starting");
  }
  validateCodexTaskBinding(config);
  if (blueBubblesEnabled) validateBlueBubblesConfig(config);
  if (config.telegramEnabled) validateTelegramConfig(config);
  if (config.slackEnabled) validateSlackConfig(config);
  if (config.whatsappEnabled) validateWhatsAppConfig(config);
  if (config.teamsEnabled) validateTeamsConfig(config);
  if (!String(config.authorityDir || "").trim()) {
    throw new Error("BRIDGE_AUTHORITY_DIR is required");
  }
  if (config.autoSend && config.trustProfile !== "full") {
    throw new Error("BRIDGE_AUTO_SEND requires BRIDGE_TRUST_PROFILE=full");
  }
  if (config.contextHelpersEnabled && !config.contextHelpersManifest) {
    throw new Error("CONTEXT_HELPERS_MANIFEST is required when helpers are enabled");
  }
  if (config.contextHelpersEnabled) {
    requireBoundedPositiveInteger(
      config.contextHelpersTimeoutMs,
      "CONTEXT_HELPERS_TIMEOUT_MS",
      60_000,
    );
    requireBoundedPositiveInteger(
      config.contextHelpersMaxBytes,
      "CONTEXT_HELPERS_MAX_BYTES",
      1024 * 1024,
    );
  }
  requireBoundedPositiveInteger(
    config.incomingAttachmentMaxBytes,
    "INCOMING_ATTACHMENT_MAX_BYTES",
    1024 * 1024 * 1024,
  );
  requireBoundedPositiveInteger(
    config.incomingJobLogMaxBytes,
    "INCOMING_JOB_LOG_MAX_BYTES",
    64 * 1024 * 1024,
  );
  if (config.transportInboxMaxBytes != null) {
    requireBoundedPositiveInteger(
      config.transportInboxMaxBytes,
      "TRANSPORT_INBOX_MAX_BYTES",
      64 * 1024 * 1024,
    );
  }
  if (config.transportInboxTtlMs != null) {
    requireBoundedPositiveInteger(
      config.transportInboxTtlMs,
      "TRANSPORT_INBOX_TTL_MS",
      30 * 24 * 60 * 60 * 1000,
    );
  }
  if (config.pendingReplyMaxBytes != null) {
    requireBoundedPositiveInteger(
      config.pendingReplyMaxBytes,
      "PENDING_REPLY_MAX_BYTES",
      64 * 1024 * 1024,
    );
  }
  if (config.transportMaxBodyBytes != null) {
    requireBoundedPositiveInteger(
      config.transportMaxBodyBytes,
      "TRANSPORT_MAX_BODY_BYTES",
      16 * 1024 * 1024,
    );
  }
  if (config.codexRemoteDebugPort != null) {
    requireBoundedPositiveInteger(
      config.codexRemoteDebugPort,
      "CODEX_REMOTE_DEBUG_PORT",
      65_535,
    );
  }
  requireBoundedPositiveInteger(
    config.codexPreferredThreadTimeoutMs,
    "CODEX_PREFERRED_THREAD_TIMEOUT_MS",
    5 * 60_000,
  );
  return config;
}

function validateCodexTaskBinding(config) {
  const threadId = String(config.codexPreferredThreadId || "").trim();
  const threadTitle = String(config.codexPreferredThreadTitle || "").trim();
  if (Number(Boolean(threadId)) + Number(Boolean(threadTitle)) !== 1) {
    throw new Error(
      "Set exactly one of CODEX_PREFERRED_THREAD_ID or CODEX_PREFERRED_THREAD_TITLE",
    );
  }
  const value = threadId || threadTitle;
  if (value.length > 512 || /[\r\n\0]/.test(value)) {
    throw new Error("Codex task binding must be one bounded single-line value");
  }
}

function validateBlueBubblesConfig(config) {
  requireExactlyOne(
    config.allowedChatGuids,
    "ALLOWED_CHAT_GUIDS must contain exactly one conversation",
  );
  requireExactlyOne(
    config.allowedHandles,
    "ALLOWED_HANDLES must contain exactly one owner",
  );
  requireConfiguredSecret(
    config.blueBubblesWebhookSecret,
    "BLUEBUBBLES_WEBHOOK_SECRET",
  );
  requireConfiguredSecret(config.blueBubblesPassword, "BLUEBUBBLES_PASSWORD", 1);
}

function validateTelegramConfig(config) {
  requireConfiguredSecret(config.telegramBotToken, "TELEGRAM_BOT_TOKEN", 20);
  requireConfiguredSecret(
    config.telegramWebhookSecret,
    "TELEGRAM_WEBHOOK_SECRET",
  );
  requireExactlyOne(
    config.telegramAllowedChatIds,
    "TELEGRAM_ALLOWED_CHAT_IDS must contain exactly one conversation",
  );
  requireExactlyOne(
    config.telegramAllowedUserIds,
    "TELEGRAM_ALLOWED_USER_IDS must contain exactly one owner",
  );
}

function validateSlackConfig(config) {
  requireConfiguredSecret(config.slackBotToken, "SLACK_BOT_TOKEN", 20);
  requireConfiguredSecret(config.slackSigningSecret, "SLACK_SIGNING_SECRET");
  requireExactlyOne(
    config.slackAllowedTeamIds,
    "SLACK_ALLOWED_TEAM_IDS must contain exactly one workspace",
  );
  requireExactlyOne(
    config.slackAllowedChannelIds,
    "SLACK_ALLOWED_CHANNEL_IDS must contain exactly one conversation",
  );
  requireExactlyOne(
    config.slackAllowedUserIds,
    "SLACK_ALLOWED_USER_IDS must contain exactly one owner",
  );
}

function validateWhatsAppConfig(config) {
  requireConfiguredSecret(config.whatsappAccessToken, "WHATSAPP_ACCESS_TOKEN", 20);
  requireConfiguredSecret(config.whatsappAppSecret, "WHATSAPP_APP_SECRET");
  requireConfiguredSecret(config.whatsappVerifyToken, "WHATSAPP_VERIFY_TOKEN");
  if (!/^v\d+\.\d+$/.test(String(config.whatsappGraphApiVersion || ""))) {
    throw new Error("WHATSAPP_GRAPH_API_VERSION must look like v23.0");
  }
  requireExactlyOne(
    config.whatsappAllowedPhoneNumberIds,
    "WHATSAPP_ALLOWED_PHONE_NUMBER_IDS must contain exactly one business number",
  );
  requireExactlyOne(
    config.whatsappAllowedSenderIds,
    "WHATSAPP_ALLOWED_SENDER_IDS must contain exactly one owner",
  );
}

function validateTeamsConfig(config) {
  requireConfiguredSecret(config.teamsAppId, "TEAMS_APP_ID", 8);
  requireConfiguredSecret(config.teamsAppPassword, "TEAMS_APP_PASSWORD", 20);
  if (!config.teamsServiceUrl) {
    throw new Error("TEAMS_SERVICE_URL must be an exact HTTPS Bot Connector service URL");
  }
  requireExactlyOne(
    config.teamsAllowedServiceUrlOrigins,
    "TEAMS_ALLOWED_SERVICE_URL_ORIGINS must contain exactly one trusted origin",
  );
  const teamsServiceOrigin = new URL(config.teamsServiceUrl).origin.toLowerCase();
  if (!config.teamsAllowedServiceUrlOrigins.has(teamsServiceOrigin)) {
    throw new Error("TEAMS_SERVICE_URL origin must match TEAMS_ALLOWED_SERVICE_URL_ORIGINS");
  }
  requireExactlyOne(
    config.teamsAllowedTenantIds,
    "TEAMS_ALLOWED_TENANT_IDS must contain exactly one tenant",
  );
  requireAtMostOne(
    config.teamsAllowedTeamIds,
    "TEAMS_ALLOWED_TEAM_IDS supports at most one team per bridge instance",
  );
  requireExactlyOne(
    config.teamsAllowedConversationIds,
    "TEAMS_ALLOWED_CONVERSATION_IDS must contain exactly one conversation",
  );
  requireExactlyOne(
    config.teamsAllowedUserIds,
    "TEAMS_ALLOWED_USER_IDS must contain exactly one owner",
  );
}

function parseBool(value, fallback) {
  if (value == null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function parseList(value, normalize = (item) => item) {
  return new Set(
    (value || "")
      .split(",")
      .map((item) => item.trim())
      .map((item) => normalize(item))
      .filter(Boolean),
  );
}

function normalizeFaceTimeCallerForConfig(value) {
  const text = String(value || "").trim().toLowerCase();
  if (!text) return "";
  if (text.includes("@")) return text;
  return text.replace(/[\s().-]/g, "");
}

function normalizeUrlOriginForConfig(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" || url.username || url.password) return "";
    return url.origin.toLowerCase();
  } catch {
    return "";
  }
}

function normalizeTeamsServiceUrlForConfig(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  try {
    const url = new URL(text);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return "";
    }
    return url.href.replace(/\/$/, "");
  } catch {
    return "";
  }
}

function isLoopbackHost(value) {
  return ["127.0.0.1", "localhost", "::1"].includes(String(value || "").toLowerCase());
}

function requireBoundedPositiveInteger(value, name, maximum) {
  if (!Number.isInteger(value) || value <= 0 || value > maximum) {
    throw new Error(`${name} must be a positive integer no greater than ${maximum}`);
  }
}

function looksLikePlaceholderSecret(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (/^(?:replace|placeholder|example|sample|change-?me|your[-_ ])/.test(normalized)) return true;
  return new Set(normalized).size < 12;
}

function requireConfiguredSecret(value, name, minimumLength = 24) {
  const secret = String(value || "").trim();
  if (secret.length < minimumLength || looksLikePlaceholderSecret(secret)) {
    throw new Error(`${name} must contain at least ${minimumLength} non-placeholder characters`);
  }
}

function requireAnyAllowlist(sets, message) {
  if (!sets.some((value) => value instanceof Set && value.size > 0)) {
    throw new Error(message);
  }
}

function requireExactlyOne(value, message) {
  if (!(value instanceof Set) || value.size !== 1) throw new Error(message);
}

function requireAtMostOne(value, message) {
  if (value instanceof Set && value.size > 1) throw new Error(message);
}

function lstatIfPresent(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}
