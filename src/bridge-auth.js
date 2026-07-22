import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const TOKEN_BYTES = 32;
const TRANSPORT_WEBHOOK_PATHS = new Set([
  "/webhook/telegram",
  "/webhook/slack",
  "/webhook/whatsapp",
  "/webhook/teams",
]);

export function ensureBridgeAuthToken(tokenFile) {
  const target = path.resolve(requiredText(tokenFile, "bridge_auth_token_file_required"));
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  fs.chmodSync(parent, 0o700);

  if (fs.existsSync(target)) {
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error("bridge_auth_token_must_be_regular_file");
    }
    if ((stat.mode & 0o077) !== 0) {
      throw new Error("bridge_auth_token_permissions_must_be_0600");
    }
    const value = fs.readFileSync(target, "utf8").trim();
    if (value.length < 32) throw new Error("bridge_auth_token_too_short");
    return value;
  }

  const value = crypto.randomBytes(TOKEN_BYTES).toString("base64url");
  fs.writeFileSync(target, `${value}\n`, { mode: 0o600, flag: "wx" });
  fs.chmodSync(target, 0o600);
  return value;
}

export function authorizeBridgeRequest(request, url, {
  bridgeHost,
  bridgePort,
  bearerToken,
  webhookSecret,
} = {}) {
  if (!isLoopbackAddress(request.socket?.remoteAddress)) {
    return denied(403, "loopback_peer_required");
  }
  if (!isExpectedHost(request.headers?.host, bridgeHost, bridgePort)) {
    return denied(400, "invalid_host");
  }
  if (isBrowserCrossSiteRequest(request.headers || {})) {
    return denied(403, "browser_cross_site_request_rejected");
  }

  const pathname = url.pathname;
  if (request.method === "GET" && (pathname === "/health" || pathname === "/ready")) {
    return { ok: true, scope: "public-health" };
  }

  if (request.method === "POST" && pathname === "/webhook/bluebubbles") {
    if (!webhookSecret) return denied(503, "webhook_secret_unconfigured");
    const supplied = String(
      request.headers?.["x-bridge-webhook-token"] || url.searchParams.get("token") || "",
    );
    return safeEqual(supplied, webhookSecret)
      ? { ok: true, scope: "webhook" }
      : denied(401, "invalid_webhook_token");
  }

  if (
    TRANSPORT_WEBHOOK_PATHS.has(pathname) &&
    (request.method === "POST" ||
      (request.method === "GET" && pathname === "/webhook/whatsapp"))
  ) {
    return { ok: true, scope: "transport-webhook" };
  }

  const authorization = String(request.headers?.authorization || "");
  const supplied = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : "";
  return safeEqual(supplied, bearerToken)
    ? { ok: true, scope: "operator" }
    : denied(401, "operator_auth_required");
}

export function requestRequiresJson(request, scope) {
  if (request.method !== "POST") return false;
  if (scope !== "operator" && scope !== "webhook") return false;
  const contentType = String(request.headers?.["content-type"] || "").toLowerCase();
  return !contentType.startsWith("application/json");
}

export function reviewModeBlocksRequest(request, url, {
  scope,
  trustProfile,
} = {}) {
  if (trustProfile !== "review" || scope !== "operator") return false;
  if (request.method !== "POST") return false;
  return (
    url.pathname.startsWith("/bluebubbles/") ||
    url.pathname === "/audio/transcribe"
  );
}

export function publicHealth({ ready = false } = {}) {
  return { ok: true, ready: Boolean(ready) };
}

function isExpectedHost(value, host = "127.0.0.1", port) {
  const actual = String(value || "").toLowerCase();
  const expectedHost = String(host || "127.0.0.1").toLowerCase();
  const allowed = new Set([
    `${expectedHost}:${port}`,
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
  ]);
  return allowed.has(actual);
}

function isLoopbackAddress(value) {
  const address = String(value || "").toLowerCase();
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function isBrowserCrossSiteRequest(headers) {
  const origin = String(headers.origin || "").trim();
  const fetchSite = String(headers["sec-fetch-site"] || "").toLowerCase();
  return Boolean(origin) || (fetchSite && !["same-origin", "none"].includes(fetchSite));
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function denied(status, error) {
  return { ok: false, status, error };
}

function requiredText(value, code) {
  const text = String(value || "").trim();
  if (!text) throw new Error(code);
  return text;
}
