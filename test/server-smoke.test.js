import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { initializeAuthorityDirectory } from "../src/authority-init.js";

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("server starts with a private authority set and enforces route authentication", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-server-smoke-"));
  const authorityDir = path.join(root, "authority");
  const dataDir = path.join(root, "data");
  initializeAuthorityDirectory({
    outputDirectory: authorityDir,
    templateDirectory: path.join(projectRoot, "templates", "authority"),
  });
  const port = await freePort();
  const webhookSecret = "fixture-webhook-secret-000000000000";
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: projectRoot,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      BRIDGE_HOST: "127.0.0.1",
      BRIDGE_PORT: String(port),
      BRIDGE_DATA_DIR: dataDir,
      BRIDGE_STATE_DIR: path.join(dataDir, "state"),
      ATTACHMENT_DIR: path.join(dataDir, "attachments"),
      MESSAGE_INDEX_PATH: path.join(dataDir, "state", "messages.jsonl"),
      INCOMING_JOB_LOG_PATH: path.join(dataDir, "state", "jobs.jsonl"),
      BRIDGE_AUTHORITY_DIR: authorityDir,
      BRIDGE_TRUST_PROFILE: "review",
      BRIDGE_AUTO_SEND: "false",
      CODEX_PREFERRED_THREAD_ID: "fixture-thread",
      BLUEBUBBLES_BASE_URL: "http://127.0.0.1:1",
      BLUEBUBBLES_PASSWORD: "fixture-password",
      BLUEBUBBLES_WEBHOOK_SECRET: webhookSecret,
      ALLOWED_HANDLES: "fixture-handle",
      ALLOWED_CHAT_GUIDS: "fixture-chat",
      CONTEXT_HELPERS_ENABLED: "false",
      FACETIME_AUTO_ANSWER: "false",
    },
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode == null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  await waitForOutput(child, "listening on", stderr);

  const base = `http://127.0.0.1:${port}`;
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, ready: false });

  const unauthorized = await fetch(`${base}/pending`);
  assert.equal(unauthorized.status, 401);
  assert.deepEqual(await unauthorized.json(), { error: "operator_auth_required" });

  const token = fs.readFileSync(path.join(dataDir, "auth", "token"), "utf8").trim();
  const pending = await fetch(`${base}/pending`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(pending.status, 200);
  assert.deepEqual(await pending.json(), { data: [] });

  const blockedMutation = await fetch(`${base}/bluebubbles/text/send`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ chatGuid: "fixture-chat", text: "must not send" }),
  });
  assert.equal(blockedMutation.status, 409);
  assert.deepEqual(await blockedMutation.json(), {
    error: "direct_mutation_requires_full_trust",
  });

  const wrongWebhook = await fetch(`${base}/webhook/bluebubbles?token=wrong`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(wrongWebhook.status, 401);
  const acceptedWebhook = await fetch(`${base}/webhook/bluebubbles?token=${webhookSecret}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(acceptedWebhook.status, 202);
  assert.deepEqual(await acceptedWebhook.json(), { status: "ignored", reason: "empty_message" });
});

test("server loads private paths from dotenv before runtime imports and disables review relay", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-dotenv-smoke-"));
  const authorityDir = path.join(root, "authority");
  const dataDir = path.join(root, "private-data");
  const stateDir = path.join(dataDir, "state");
  const sessionFile = path.join(root, "fixture-session.jsonl");
  const relayStatePath = path.join(stateDir, "relay.json");
  initializeAuthorityDirectory({
    outputDirectory: authorityDir,
    templateDirectory: path.join(projectRoot, "templates", "authority"),
  });
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o755 });
  fs.chmodSync(stateDir, 0o755);
  fs.writeFileSync(sessionFile, "", { mode: 0o600 });
  fs.writeFileSync(
    relayStatePath,
    `${JSON.stringify({
      enabled: true,
      route: { handle: "fixture-handle", partIndex: 0 },
      sessionFile,
      offset: 0,
      updatedAt: "2026-01-01T00:00:00.000Z",
    })}\n`,
    { mode: 0o644 },
  );
  fs.chmodSync(relayStatePath, 0o644);
  const port = await freePort();
  const dotenvPath = path.join(root, ".env");
  fs.writeFileSync(
    dotenvPath,
    [
      "BRIDGE_HOST=127.0.0.1",
      `BRIDGE_PORT=${port}`,
      "BRIDGE_TRUST_PROFILE=review",
      "BRIDGE_AUTO_SEND=false",
      "CODEX_PREFERRED_THREAD_ID=fixture-thread",
      `BRIDGE_DATA_DIR=${dataDir}`,
      `BRIDGE_STATE_DIR=${stateDir}`,
      `BRIDGE_AUTH_TOKEN_FILE=${path.join(dataDir, "auth", "token")}`,
      `ATTACHMENT_DIR=${path.join(stateDir, "attachments")}`,
      `MESSAGE_INDEX_PATH=${path.join(stateDir, "messages.jsonl")}`,
      `INCOMING_JOB_LOG_PATH=${path.join(stateDir, "jobs.jsonl")}`,
      `AUDIO_TRANSCRIPT_CACHE_PATH=${path.join(stateDir, "audio.json")}`,
      `THREAD_RELAY_STATE_PATH=${relayStatePath}`,
      `BRIDGE_AUTHORITY_DIR=${authorityDir}`,
      "BLUEBUBBLES_BASE_URL=http://127.0.0.1:1",
      "BLUEBUBBLES_PASSWORD=fixture-password",
      "BLUEBUBBLES_WEBHOOK_SECRET=fixture-webhook-secret-000000000000",
      "ALLOWED_HANDLES=fixture-handle",
      "ALLOWED_CHAT_GUIDS=fixture-chat",
      "CONTEXT_HELPERS_ENABLED=false",
      "FACETIME_AUTO_ANSWER=false",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  fs.chmodSync(dotenvPath, 0o600);
  const env = { ...process.env };
  for (const key of fs.readFileSync(dotenvPath, "utf8").matchAll(/^([A-Z][A-Z0-9_]*)=/gm)) {
    delete env[key[1]];
  }
  const child = spawn(process.execPath, [path.join(projectRoot, "src", "server.js")], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env,
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode == null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  await waitForOutput(child, "listening on", stderr);

  const tokenPath = path.join(dataDir, "auth", "token");
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  const relayResponse = await fetch(`http://127.0.0.1:${port}/codex/thread-relay`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const relay = await relayResponse.json();
  assert.equal(relay.enabled, false);
  assert.equal(relay.reason, "disabled-by-trust-profile");

  fs.appendFileSync(sessionFile, '{"type":"assistant","text":"must not send"}\n');
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(child.exitCode, null);
  assert.equal(JSON.parse(fs.readFileSync(relayStatePath, "utf8")).enabled, false);
  assert.equal(fs.statSync(dataDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(stateDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(relayStatePath).mode & 0o777, 0o600);
  assert.equal(fs.statSync(tokenPath).mode & 0o777, 0o600);
});

test("full-mode BlueBubbles operator routes stay inside one chat and private file roots", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-bluebubbles-boundary-"));
  const authorityDir = path.join(root, "authority");
  const dataDir = path.join(root, "data");
  const stateDir = path.join(dataDir, "state");
  const attachmentDir = path.join(stateDir, "attachments");
  const messageIndexPath = path.join(stateDir, "messages.jsonl");
  const sessionFile = path.join(root, "session.jsonl");
  initializeAuthorityDirectory({
    outputDirectory: authorityDir,
    templateDirectory: path.join(projectRoot, "templates", "authority"),
  });
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(sessionFile, "", { mode: 0o600 });
  fs.writeFileSync(
    messageIndexPath,
    `${JSON.stringify({
      guid: "message-1",
      transport: "bluebubbles",
      chatGuid: "fixture-chat",
      handle: "fixture-owner",
      attachments: [{ guid: "attachment-1" }],
    })}\n`,
    { mode: 0o600 },
  );
  const port = await freePort();
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: projectRoot,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      BRIDGE_HOST: "127.0.0.1",
      BRIDGE_PORT: String(port),
      BRIDGE_DATA_DIR: dataDir,
      BRIDGE_STATE_DIR: stateDir,
      ATTACHMENT_DIR: attachmentDir,
      MESSAGE_INDEX_PATH: messageIndexPath,
      BRIDGE_AUTHORITY_DIR: authorityDir,
      BRIDGE_TRUST_PROFILE: "full",
      BRIDGE_AUTO_SEND: "true",
      CODEX_PREFERRED_THREAD_ID: "fixture-thread",
      BLUEBUBBLES_ENABLED: "true",
      BLUEBUBBLES_BASE_URL: "http://127.0.0.1:1",
      BLUEBUBBLES_PASSWORD: "fixture-password",
      BLUEBUBBLES_WEBHOOK_SECRET: "fixture-webhook-secret-000000000000",
      ALLOWED_HANDLES: "fixture-owner",
      ALLOWED_CHAT_GUIDS: "fixture-chat",
      CONTEXT_HELPERS_ENABLED: "false",
      FACETIME_AUTO_ANSWER: "false",
    },
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode == null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  await waitForOutput(child, "listening on", stderr);
  const base = `http://127.0.0.1:${port}`;
  const token = fs.readFileSync(path.join(dataDir, "auth", "token"), "utf8").trim();
  const post = (route, body) => fetch(`${base}${route}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const wrongChat = await post("/bluebubbles/text/send", {
    chatGuid: "other-chat",
    text: "must not send",
  });
  assert.equal(wrongChat.status, 403);
  assert.deepEqual(await wrongChat.json(), { error: "bluebubbles_route_not_allowed" });

  const outsidePath = path.join(root, "outside.txt");
  fs.writeFileSync(outsidePath, "private", { mode: 0o600 });
  const outsideAttachment = await post("/bluebubbles/attachment/send", {
    chatGuid: "fixture-chat",
    filePath: outsidePath,
  });
  assert.equal(outsideAttachment.status, 403);
  assert.deepEqual(await outsideAttachment.json(), {
    error: "attachment_path_outside_private_root",
  });

  const managedDownload = await post("/bluebubbles/attachment/download", {
    chatGuid: "fixture-chat",
    address: "fixture-owner",
    guid: "attachment-1",
    outputPath: outsidePath,
  });
  assert.equal(managedDownload.status, 400);
  assert.deepEqual(await managedDownload.json(), {
    error: "attachment_output_path_is_managed",
  });

  const wrongRelay = await post("/codex/thread-relay/arm", {
    sessionFile,
    chatGuid: "other-chat",
    handle: "fixture-owner",
  });
  assert.equal(wrongRelay.status, 403);
  assert.deepEqual(await wrongRelay.json(), { error: "bluebubbles_route_not_allowed" });

  const faceTime = await post("/bluebubbles/facetime/session", {});
  assert.equal(faceTime.status, 404);
  assert.deepEqual(await faceTime.json(), {
    error: "facetime_operator_routes_disabled_in_personal_release",
  });
});

test("Telegram webhook writes a replayable private inbox before ACK", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-telegram-smoke-"));
  const authorityDir = path.join(root, "authority");
  const dataDir = path.join(root, "data");
  const stateDir = path.join(dataDir, "state");
  const transportInboxPath = path.join(stateDir, "transport-inbox.jsonl");
  initializeAuthorityDirectory({
    outputDirectory: authorityDir,
    templateDirectory: path.join(projectRoot, "templates", "authority"),
  });
  const port = await freePort();
  const webhookSecret = "telegram-owner-webhook-secret-7f4a2c";
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: projectRoot,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      BRIDGE_HOST: "127.0.0.1",
      BRIDGE_PORT: String(port),
      BRIDGE_DATA_DIR: dataDir,
      BRIDGE_STATE_DIR: stateDir,
      BRIDGE_AUTHORITY_DIR: authorityDir,
      BRIDGE_TRUST_PROFILE: "review",
      BRIDGE_AUTO_SEND: "false",
      CODEX_PREFERRED_THREAD_ID: "fixture-thread",
      BLUEBUBBLES_ENABLED: "false",
      TELEGRAM_ENABLED: "true",
      TELEGRAM_BOT_TOKEN: "123456789:AAFixtureTelegramBotToken7f4a2c",
      TELEGRAM_WEBHOOK_SECRET: webhookSecret,
      TELEGRAM_ALLOWED_CHAT_IDS: "-1001",
      TELEGRAM_ALLOWED_USER_IDS: "42",
      TRANSPORT_INBOX_PATH: transportInboxPath,
      CONTEXT_HELPERS_ENABLED: "false",
      FACETIME_AUTO_ANSWER: "false",
    },
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode == null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  await waitForOutput(child, "listening on", stderr);

  const endpoint = `http://127.0.0.1:${port}/webhook/telegram`;
  const payload = {
    update_id: 7001,
    message: {
      message_id: 11,
      chat: { id: -1001 },
      from: { id: 42, is_bot: false },
      text: "fixture personal request",
    },
  };
  const rejected = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": "wrong-secret",
    },
    body: JSON.stringify(payload),
  });
  assert.equal(rejected.status, 401);
  assert.deepEqual(await rejected.json(), { error: "invalid_webhook_secret" });

  const accepted = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": webhookSecret,
    },
    body: JSON.stringify(payload),
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), {
    status: "accepted",
    transport: "telegram",
  });
  assert.equal(fs.statSync(transportInboxPath).mode & 0o777, 0o600);
  const durableAdmission = fs.readFileSync(transportInboxPath, "utf8");
  const admitted = JSON.parse(durableAdmission.trim().split("\n")[0]);
  assert.equal(admitted.type, "admitted");
  assert.match(admitted.key, /^[0-9a-f]{64}$/);
  assert.equal(admitted.incoming.transport, "telegram");
  assert.equal(admitted.incoming.text, "fixture personal request");

  const duplicate = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": webhookSecret,
    },
    body: JSON.stringify(payload),
  });
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), {
    status: "duplicate",
    transport: "telegram",
  });
  assert.equal(
    fs.readFileSync(transportInboxPath, "utf8").trim().split("\n")[0],
    durableAdmission.trim().split("\n")[0],
  );
});

test("Slack server wiring verifies raw signatures and durably admits one owner", async (t) => {
  const signingSecret = "slack-signing-secret-7f4a2c-000000";
  const bridge = await startCloudBridge(t, "bridge-slack-smoke-", {
    SLACK_ENABLED: "true",
    SLACK_BOT_TOKEN: "slack-fixture-bot-token-7f4a2c",
    SLACK_SIGNING_SECRET: signingSecret,
    SLACK_BOT_USER_ID: "B1",
    SLACK_ALLOWED_TEAM_IDS: "T1",
    SLACK_ALLOWED_CHANNEL_IDS: "C1",
    SLACK_ALLOWED_USER_IDS: "U1",
  });
  const endpoint = `${bridge.base}/webhook/slack`;
  const timestamp = Math.floor(Date.now() / 1000);
  const rawBody = Buffer.from(JSON.stringify({
    type: "event_callback",
    team_id: "T1",
    event_id: "Ev-server-1",
    event_time: timestamp,
    event: {
      type: "message",
      channel: "C1",
      user: "U1",
      text: "fixture Slack request",
      ts: "1784678400.000001",
    },
  }));
  const signature = `v0=${createHmac("sha256", signingSecret)
    .update(Buffer.from(`v0:${timestamp}:`))
    .update(rawBody)
    .digest("hex")}`;

  const rejected = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-slack-request-timestamp": String(timestamp),
      "x-slack-signature": "v0=invalid",
    },
    body: rawBody,
  });
  assert.equal(rejected.status, 401);

  const accepted = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-slack-request-timestamp": String(timestamp),
      "x-slack-signature": signature,
    },
    body: rawBody,
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { status: "accepted", transport: "slack" });
  const admitted = JSON.parse(
    fs.readFileSync(bridge.inboxPath, "utf8").trim().split("\n")[0],
  );
  assert.equal(admitted.type, "admitted");
  assert.equal(admitted.incoming.transport, "slack");
  assert.equal(admitted.incoming.text, "fixture Slack request");
});

test("WhatsApp server wiring verifies challenge and raw-body HMAC", async (t) => {
  const appSecret = "meta-app-secret-7f4a2c-0000000000";
  const verifyToken = "meta-verify-token-7f4a2c-00000000";
  const bridge = await startCloudBridge(t, "bridge-whatsapp-smoke-", {
    WHATSAPP_ENABLED: "true",
    WHATSAPP_ACCESS_TOKEN: "meta-access-token-7f4a2c-0000000000",
    WHATSAPP_APP_SECRET: appSecret,
    WHATSAPP_VERIFY_TOKEN: verifyToken,
    WHATSAPP_GRAPH_API_VERSION: "v25.0",
    WHATSAPP_ALLOWED_PHONE_NUMBER_IDS: "1001",
    WHATSAPP_ALLOWED_SENDER_IDS: "2001",
  });
  const challenge = await fetch(
    `${bridge.base}/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=challenge-1`,
  );
  assert.equal(challenge.status, 200);
  assert.equal(await challenge.text(), "challenge-1");

  const rawBody = Buffer.from(JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      id: "business-1",
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { phone_number_id: "1001" },
          messages: [{
            from: "2001",
            id: "wamid.server-1",
            timestamp: "1784678400",
            text: { body: "fixture WhatsApp request" },
            type: "text",
          }],
        },
      }],
    }],
  }));
  const signature = `sha256=${createHmac("sha256", appSecret)
    .update(rawBody)
    .digest("hex")}`;

  const rejected = await fetch(`${bridge.base}/webhook/whatsapp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": "sha256=invalid",
    },
    body: rawBody,
  });
  assert.equal(rejected.status, 401);

  const accepted = await fetch(`${bridge.base}/webhook/whatsapp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": signature,
    },
    body: rawBody,
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), {
    status: "processed",
    accepted: 1,
    duplicate: 0,
  });
  const admitted = JSON.parse(
    fs.readFileSync(bridge.inboxPath, "utf8").trim().split("\n")[0],
  );
  assert.equal(admitted.type, "admitted");
  assert.equal(admitted.incoming.transport, "whatsapp");
  assert.equal(admitted.incoming.text, "fixture WhatsApp request");
});

test("Teams server wiring delegates bearer authentication to the pinned SDK", async (t) => {
  const bridge = await startCloudBridge(t, "bridge-teams-smoke-", {
    TEAMS_ENABLED: "true",
    TEAMS_APP_ID: "123e4567-e89b-42d3-a456-426614174000",
    TEAMS_APP_PASSWORD: "teams-app-password-7f4a2c-00000000",
    TEAMS_SERVICE_URL: "https://smba.trafficmanager.net/emea",
    TEAMS_ALLOWED_SERVICE_URL_ORIGINS: "https://smba.trafficmanager.net",
    TEAMS_ALLOWED_TENANT_IDS: "tenant-1",
    TEAMS_ALLOWED_TEAM_IDS: "",
    TEAMS_ALLOWED_CONVERSATION_IDS: "conversation-1",
    TEAMS_ALLOWED_USER_IDS: "user-1",
  });
  const response = await fetch(`${bridge.base}/webhook/teams`, {
    method: "POST",
    headers: {
      authorization: "Bearer malformed",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      type: "message",
      channelId: "msteams",
      id: "activity-1",
      serviceUrl: "https://smba.trafficmanager.net/emea/",
      text: "must authenticate first",
      from: { id: "29:user-1", aadObjectId: "user-1", role: "user" },
      recipient: { id: "28:bot-1", role: "bot" },
      conversation: { id: "conversation-1", tenantId: "tenant-1" },
      channelData: { tenant: { id: "tenant-1" } },
    }),
  });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "teams_sdk_authentication_failed" });
  assert.equal(fs.existsSync(bridge.inboxPath), false);
});

async function startCloudBridge(t, prefix, transportEnv) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const authorityDir = path.join(root, "authority");
  const dataDir = path.join(root, "data");
  const stateDir = path.join(dataDir, "state");
  const inboxPath = path.join(stateDir, "transport-inbox.jsonl");
  initializeAuthorityDirectory({
    outputDirectory: authorityDir,
    templateDirectory: path.join(projectRoot, "templates", "authority"),
  });
  const port = await freePort();
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: projectRoot,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      BRIDGE_HOST: "127.0.0.1",
      BRIDGE_PORT: String(port),
      BRIDGE_DATA_DIR: dataDir,
      BRIDGE_STATE_DIR: stateDir,
      BRIDGE_AUTHORITY_DIR: authorityDir,
      BRIDGE_TRUST_PROFILE: "review",
      BRIDGE_AUTO_SEND: "false",
      CODEX_PREFERRED_THREAD_ID: "fixture-thread",
      BLUEBUBBLES_ENABLED: "false",
      TELEGRAM_ENABLED: "false",
      SLACK_ENABLED: "false",
      WHATSAPP_ENABLED: "false",
      TEAMS_ENABLED: "false",
      TRANSPORT_INBOX_PATH: inboxPath,
      CONTEXT_HELPERS_ENABLED: "false",
      FACETIME_AUTO_ANSWER: "false",
      ...transportEnv,
    },
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode == null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  await waitForOutput(child, "listening on", stderr);
  return { base: `http://127.0.0.1:${port}`, inboxPath };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function waitForOutput(child, needle, initialStderr) {
  return new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error(`server_start_timeout:${output}:${initialStderr}`));
    }, 5000);
    const onData = (chunk) => {
      output += chunk;
      if (output.includes(needle)) {
        clearTimeout(timer);
        child.stdout.off("data", onData);
        resolve();
      }
    };
    child.stdout.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server_exited:${code}:${output}:${initialStderr}`));
    });
  });
}
