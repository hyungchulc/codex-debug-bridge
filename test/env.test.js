import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getConfig, loadDotEnv, validateRuntimeConfig } from "../src/env.js";

test("runtime config requires one BlueBubbles owner and one conversation", () => {
  const base = {
    bridgeHost: "127.0.0.1",
    bridgePort: 3099,
    trustProfile: "review",
    codexPreferredThreadId: "fixture-thread",
    codexPreferredThreadTimeoutMs: 60_000,
    allowedChatGuids: new Set(),
    allowedHandles: new Set(),
    blueBubblesWebhookSecret: "",
    blueBubblesPassword: "fixture-password",
    authorityDir: "/fixture/authority",
    autoSend: false,
    contextHelpersEnabled: false,
    incomingAttachmentMaxBytes: 25 * 1024 * 1024,
    incomingJobLogMaxBytes: 1024 * 1024,
  };
  assert.throws(() => validateRuntimeConfig(base), /exactly one conversation/);
  assert.throws(
    () => validateRuntimeConfig({ ...base, allowedHandles: new Set(["fixture"]) }),
    /exactly one conversation/,
  );
  assert.throws(
    () => validateRuntimeConfig({ ...base, allowedChatGuids: new Set(["fixture-chat"]) }),
    /exactly one owner/,
  );
  assert.throws(
    () => validateRuntimeConfig({
      ...base,
      allowedChatGuids: new Set(["fixture-chat"]),
      allowedHandles: new Set(["fixture"]),
      blueBubblesWebhookSecret: "replace-with-a-long-random-value",
    }),
    /WEBHOOK_SECRET/,
  );
  assert.throws(
    () => validateRuntimeConfig({
      ...base,
      allowedChatGuids: new Set(["fixture-chat"]),
      allowedHandles: new Set(["fixture"]),
      blueBubblesWebhookSecret: "a".repeat(32),
    }),
    /WEBHOOK_SECRET/,
  );
});

test("auto-send is available only in explicit full trust mode", () => {
  const base = {
    bridgeHost: "127.0.0.1",
    bridgePort: 3099,
    trustProfile: "review",
    codexPreferredThreadId: "fixture-thread",
    codexPreferredThreadTimeoutMs: 60_000,
    allowedChatGuids: new Set(["fixture-chat"]),
    allowedHandles: new Set(["fixture"]),
    blueBubblesWebhookSecret: "fixture-webhook-secret-00000000",
    blueBubblesPassword: "fixture-password",
    authorityDir: "/fixture/authority",
    autoSend: true,
    contextHelpersEnabled: false,
    incomingAttachmentMaxBytes: 25 * 1024 * 1024,
    incomingJobLogMaxBytes: 1024 * 1024,
  };
  assert.throws(() => validateRuntimeConfig(base), /requires BRIDGE_TRUST_PROFILE=full/);
  assert.equal(validateRuntimeConfig({ ...base, trustProfile: "full" }).autoSend, true);
});

test("audio transcription is opt-in even when an API key exists", (t) => {
  const previousEnabled = process.env.AUDIO_TRANSCRIPTION_ENABLED;
  const previousKey = process.env.OPENAI_API_KEY;
  t.after(() => {
    if (previousEnabled == null) delete process.env.AUDIO_TRANSCRIPTION_ENABLED;
    else process.env.AUDIO_TRANSCRIPTION_ENABLED = previousEnabled;
    if (previousKey == null) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  });
  delete process.env.AUDIO_TRANSCRIPTION_ENABLED;
  process.env.OPENAI_API_KEY = "fixture-key";
  assert.equal(getConfig().audioTranscriptionEnabled, false);
  process.env.AUDIO_TRANSCRIPTION_ENABLED = "true";
  assert.equal(getConfig().audioTranscriptionEnabled, true);
});

test("custom data directories also own the default rich-link asset root", (t) => {
  const keys = ["BRIDGE_DATA_DIR", "BRIDGE_STATE_DIR", "RICH_LINK_ASSET_DIR"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  process.env.BRIDGE_DATA_DIR = "/private/fixture/codex-debug-bridge";
  delete process.env.BRIDGE_STATE_DIR;
  delete process.env.RICH_LINK_ASSET_DIR;
  const config = getConfig();
  assert.equal(
    config.richLinkAssetDir,
    "/private/fixture/codex-debug-bridge/state/rich-link-previews",
  );
});

test("inbound Codex configuration commands are opt-in", (t) => {
  const previous = process.env.CODEX_CONTROL_COMMANDS_ENABLED;
  t.after(() => {
    if (previous == null) delete process.env.CODEX_CONTROL_COMMANDS_ENABLED;
    else process.env.CODEX_CONTROL_COMMANDS_ENABLED = previous;
  });
  delete process.env.CODEX_CONTROL_COMMANDS_ENABLED;
  assert.equal(getConfig().codexControlCommandsEnabled, false);
  process.env.CODEX_CONTROL_COMMANDS_ENABLED = "true";
  assert.equal(getConfig().codexControlCommandsEnabled, true);
});

test("enabled context helpers require finite positive bounded caps", () => {
  const base = {
    bridgeHost: "127.0.0.1",
    bridgePort: 3099,
    trustProfile: "review",
    codexPreferredThreadId: "fixture-thread",
    codexPreferredThreadTimeoutMs: 60_000,
    allowedChatGuids: new Set(["fixture-chat"]),
    allowedHandles: new Set(["fixture"]),
    blueBubblesWebhookSecret: "fixture-webhook-secret-00000000",
    blueBubblesPassword: "fixture-password",
    authorityDir: "/fixture/authority",
    autoSend: false,
    contextHelpersEnabled: true,
    contextHelpersManifest: "/fixture/helpers.json",
    contextHelpersTimeoutMs: 2500,
    contextHelpersMaxBytes: 65536,
    incomingAttachmentMaxBytes: 25 * 1024 * 1024,
    incomingJobLogMaxBytes: 1024 * 1024,
  };
  assert.equal(validateRuntimeConfig(base), base);
  for (const value of [0, Number.NaN, Number.POSITIVE_INFINITY, 60_001]) {
    assert.throws(
      () => validateRuntimeConfig({ ...base, contextHelpersTimeoutMs: value }),
      /CONTEXT_HELPERS_TIMEOUT_MS/,
    );
  }
  for (const value of [0, Number.NaN, Number.POSITIVE_INFINITY, 1024 * 1024 + 1]) {
    assert.throws(
      () => validateRuntimeConfig({ ...base, contextHelpersMaxBytes: value }),
      /CONTEXT_HELPERS_MAX_BYTES/,
    );
  }
});

test("incoming attachment downloads require a finite positive bounded cap", () => {
  const base = {
    bridgeHost: "127.0.0.1",
    bridgePort: 3099,
    trustProfile: "review",
    codexPreferredThreadId: "fixture-thread",
    codexPreferredThreadTimeoutMs: 60_000,
    allowedChatGuids: new Set(["fixture-chat"]),
    allowedHandles: new Set(["fixture"]),
    blueBubblesWebhookSecret: "fixture-webhook-secret-00000000",
    blueBubblesPassword: "fixture-password",
    authorityDir: "/fixture/authority",
    autoSend: false,
    contextHelpersEnabled: false,
    incomingAttachmentMaxBytes: 25 * 1024 * 1024,
    incomingJobLogMaxBytes: 1024 * 1024,
  };
  assert.equal(validateRuntimeConfig(base), base);
  for (const value of [0, Number.NaN, Number.POSITIVE_INFINITY, 1024 * 1024 * 1024 + 1]) {
    assert.throws(
      () => validateRuntimeConfig({ ...base, incomingAttachmentMaxBytes: value }),
      /INCOMING_ATTACHMENT_MAX_BYTES/,
    );
  }
});

test("a non-BlueBubbles transport can run alone only with one bound principal", () => {
  const base = {
    bridgeHost: "127.0.0.1",
    bridgePort: 3099,
    trustProfile: "review",
    codexPreferredThreadId: "fixture-thread",
    codexPreferredThreadTimeoutMs: 60_000,
    blueBubblesEnabled: false,
    telegramEnabled: true,
    telegramBotToken: "123456789:fixture_bot_token_1234567890",
    telegramWebhookSecret: "fixture-telegram-webhook-secret-0000",
    telegramAllowedChatIds: new Set(["1001"]),
    telegramAllowedUserIds: new Set(["2001"]),
    slackEnabled: false,
    whatsappEnabled: false,
    teamsEnabled: false,
    authorityDir: "/fixture/authority",
    autoSend: false,
    contextHelpersEnabled: false,
    incomingAttachmentMaxBytes: 25 * 1024 * 1024,
    incomingJobLogMaxBytes: 1024 * 1024,
  };
  assert.equal(validateRuntimeConfig(base), base);
  assert.throws(
    () =>
      validateRuntimeConfig({
        ...base,
        telegramAllowedUserIds: new Set(["2001", "2002"]),
      }),
    /exactly one owner/,
  );
  assert.throws(
    () => validateRuntimeConfig({ ...base, telegramAllowedChatIds: new Set() }),
    /exactly one conversation/,
  );
  assert.throws(
    () => validateRuntimeConfig({ ...base, codexPreferredThreadId: "" }),
    /exactly one of CODEX_PREFERRED_THREAD_ID or CODEX_PREFERRED_THREAD_TITLE/,
  );
  assert.throws(
    () => validateRuntimeConfig({
      ...base,
      codexPreferredThreadTitle: "Codex Debug Bridge",
    }),
    /exactly one of CODEX_PREFERRED_THREAD_ID or CODEX_PREFERRED_THREAD_TITLE/,
  );
  assert.equal(
    validateRuntimeConfig({
      ...base,
      codexPreferredThreadId: "",
      codexPreferredThreadTitle: "Codex Debug Bridge",
    }).codexPreferredThreadTitle,
    "Codex Debug Bridge",
  );
  assert.throws(
    () => validateRuntimeConfig({ ...base, codexPreferredThreadTimeoutMs: 0 }),
    /CODEX_PREFERRED_THREAD_TIMEOUT_MS/,
  );
});

test("requires at least one enabled transport", () => {
  assert.throws(
    () =>
      validateRuntimeConfig({
        bridgeHost: "127.0.0.1",
        bridgePort: 3099,
        trustProfile: "review",
        codexPreferredThreadId: "fixture-thread",
        codexPreferredThreadTimeoutMs: 60_000,
        blueBubblesEnabled: false,
        telegramEnabled: false,
        slackEnabled: false,
        whatsappEnabled: false,
        teamsEnabled: false,
      }),
    /Enable at least one messaging transport/,
  );
});

test("Teams requires one personal route and an exact matching service URL", () => {
  const base = {
    bridgeHost: "127.0.0.1",
    bridgePort: 3099,
    trustProfile: "review",
    codexPreferredThreadId: "fixture-thread",
    codexPreferredThreadTimeoutMs: 60_000,
    blueBubblesEnabled: false,
    telegramEnabled: false,
    slackEnabled: false,
    whatsappEnabled: false,
    teamsEnabled: true,
    teamsAppId: "123e4567-e89b-42d3-a456-426614174000",
    teamsAppPassword: "fixture-app-password-00000000",
    teamsServiceUrl: "https://smba.trafficmanager.net/emea",
    teamsAllowedServiceUrlOrigins: new Set(["https://smba.trafficmanager.net"]),
    teamsAllowedTenantIds: new Set(["tenant-1"]),
    teamsAllowedTeamIds: new Set(),
    teamsAllowedConversationIds: new Set(["conversation-1"]),
    teamsAllowedUserIds: new Set(["user-1"]),
    authorityDir: "/fixture/authority",
    autoSend: false,
    contextHelpersEnabled: false,
    incomingAttachmentMaxBytes: 25 * 1024 * 1024,
    incomingJobLogMaxBytes: 1024 * 1024,
  };
  assert.equal(validateRuntimeConfig(base), base);
  assert.throws(
    () => validateRuntimeConfig({ ...base, teamsServiceUrl: "" }),
    /TEAMS_SERVICE_URL/,
  );
  assert.throws(
    () => validateRuntimeConfig({
      ...base,
      teamsAllowedServiceUrlOrigins: new Set(["https://other.example"]),
    }),
    /origin must match/,
  );
  assert.throws(
    () => validateRuntimeConfig({
      ...base,
      teamsAllowedUserIds: new Set(["user-1", "user-2"]),
    }),
    /exactly one owner/,
  );
});

test("durable inbox and pending state caps are finite and bounded", () => {
  const base = {
    bridgeHost: "127.0.0.1",
    bridgePort: 3099,
    trustProfile: "review",
    codexPreferredThreadId: "fixture-thread",
    codexPreferredThreadTimeoutMs: 60_000,
    blueBubblesEnabled: false,
    telegramEnabled: true,
    telegramBotToken: "123456789:fixture_bot_token_1234567890",
    telegramWebhookSecret: "fixture-telegram-webhook-secret-0000",
    telegramAllowedChatIds: new Set(["1001"]),
    telegramAllowedUserIds: new Set(["2001"]),
    authorityDir: "/fixture/authority",
    autoSend: false,
    contextHelpersEnabled: false,
    incomingAttachmentMaxBytes: 25 * 1024 * 1024,
    incomingJobLogMaxBytes: 1024 * 1024,
    transportInboxMaxBytes: 4 * 1024 * 1024,
    transportInboxTtlMs: 24 * 60 * 60 * 1000,
    pendingReplyMaxBytes: 4 * 1024 * 1024,
  };
  assert.equal(validateRuntimeConfig(base), base);
  for (const key of ["transportInboxMaxBytes", "transportInboxTtlMs", "pendingReplyMaxBytes"]) {
    assert.throws(
      () => validateRuntimeConfig({ ...base, [key]: Number.POSITIVE_INFINITY }),
      /TRANSPORT_INBOX|PENDING_REPLY_MAX_BYTES/,
    );
  }
});

test("dotenv loading rejects symlinks and non-private permissions", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-dotenv-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, ".env");
  const key = "BRIDGE_TEST_PRIVATE_DOTENV";
  const previous = process.env[key];
  t.after(() => {
    if (previous == null) delete process.env[key];
    else process.env[key] = previous;
  });
  fs.writeFileSync(target, `${key}=loaded\n`, { mode: 0o644 });
  fs.chmodSync(target, 0o644);
  assert.throws(() => loadDotEnv(target), /dotenv_permissions_must_be_0600/);

  fs.chmodSync(target, 0o600);
  const link = path.join(root, ".env-link");
  fs.symlinkSync(target, link);
  assert.throws(() => loadDotEnv(link), /dotenv_must_be_regular_file/);

  loadDotEnv(target);
  assert.equal(process.env[key], "loaded");
});
