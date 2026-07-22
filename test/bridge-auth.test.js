import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  authorizeBridgeRequest,
  ensureBridgeAuthToken,
  reviewModeBlocksRequest,
  requestRequiresJson,
} from "../src/bridge-auth.js";

const baseOptions = {
  bridgeHost: "127.0.0.1",
  bridgePort: 3099,
  bearerToken: "operator-token-that-is-long-enough",
  webhookSecret: "webhook-token-that-is-long-enough",
};

test("creates a private operator token once", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-auth-token-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tokenFile = path.join(root, "auth", "token");
  const first = ensureBridgeAuthToken(tokenFile);
  const second = ensureBridgeAuthToken(tokenFile);
  assert.equal(first, second);
  assert.ok(first.length >= 32);
  assert.equal(fs.statSync(path.dirname(tokenFile)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
});

test("keeps only minimal health routes public", () => {
  assert.deepEqual(
    authorizeBridgeRequest(request("GET", "/health"), new URL("http://127.0.0.1:3099/health"), baseOptions),
    { ok: true, scope: "public-health" },
  );
  assert.equal(
    authorizeBridgeRequest(request("GET", "/pending"), new URL("http://127.0.0.1:3099/pending"), baseOptions).error,
    "operator_auth_required",
  );
});

test("requires separate webhook and operator credentials", () => {
  const webhookUrl = new URL("http://127.0.0.1:3099/webhook/bluebubbles?token=webhook-token-that-is-long-enough");
  assert.equal(authorizeBridgeRequest(request("POST", webhookUrl.pathname), webhookUrl, baseOptions).scope, "webhook");

  const operatorRequest = request("POST", "/ask", {
    authorization: "Bearer operator-token-that-is-long-enough",
    "content-type": "application/json",
  });
  const result = authorizeBridgeRequest(operatorRequest, new URL("http://127.0.0.1:3099/ask"), baseOptions);
  assert.equal(result.scope, "operator");
  assert.equal(requestRequiresJson(operatorRequest, result.scope), false);
});

test("rejects non-loopback, invalid Host, browser Origin, and non-JSON POST", () => {
  assert.equal(authorizeBridgeRequest(request("GET", "/health", {}, "192.0.2.10"), new URL("http://127.0.0.1:3099/health"), baseOptions).error, "loopback_peer_required");
  assert.equal(authorizeBridgeRequest(request("GET", "/health", { host: "example.test" }), new URL("http://127.0.0.1:3099/health"), baseOptions).error, "invalid_host");
  assert.equal(authorizeBridgeRequest(request("GET", "/health", { origin: "https://example.test" }), new URL("http://127.0.0.1:3099/health"), baseOptions).error, "browser_cross_site_request_rejected");
  assert.equal(requestRequiresJson(request("POST", "/ask"), "operator"), true);
});

test("leaves transport authentication to enabled adapters after loopback perimeter checks", () => {
  for (const pathname of [
    "/webhook/telegram",
    "/webhook/slack",
    "/webhook/whatsapp",
    "/webhook/teams",
  ]) {
    const url = new URL(`http://127.0.0.1:3099${pathname}`);
    assert.deepEqual(
      authorizeBridgeRequest(request("POST", pathname), url, baseOptions),
      { ok: true, scope: "transport-webhook" },
    );
  }
  const challengeUrl = new URL("http://127.0.0.1:3099/webhook/whatsapp");
  assert.deepEqual(
    authorizeBridgeRequest(request("GET", challengeUrl.pathname), challengeUrl, baseOptions),
    { ok: true, scope: "transport-webhook" },
  );
  assert.equal(
    authorizeBridgeRequest(
      request("POST", "/webhook/unknown"),
      new URL("http://127.0.0.1:3099/webhook/unknown"),
      baseOptions,
    ).error,
    "operator_auth_required",
  );
});

test("review mode blocks direct mutation endpoints but not confirmed pending sends", () => {
  const direct = request("POST", "/bluebubbles/text/send");
  assert.equal(
    reviewModeBlocksRequest(
      direct,
      new URL("http://127.0.0.1:3099/bluebubbles/text/send"),
      { scope: "operator", trustProfile: "review" },
    ),
    true,
  );
  assert.equal(
    reviewModeBlocksRequest(
      request("POST", "/pending/latest/send"),
      new URL("http://127.0.0.1:3099/pending/latest/send"),
      { scope: "operator", trustProfile: "review" },
    ),
    false,
  );
  assert.equal(
    reviewModeBlocksRequest(
      direct,
      new URL("http://127.0.0.1:3099/bluebubbles/text/send"),
      { scope: "operator", trustProfile: "full" },
    ),
    false,
  );
});

function request(method, pathname, headers = {}, remoteAddress = "127.0.0.1") {
  return {
    method,
    url: pathname,
    headers: { host: "127.0.0.1:3099", ...headers },
    socket: { remoteAddress },
  };
}
