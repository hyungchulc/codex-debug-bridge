import assert from "node:assert/strict";
import test from "node:test";

import {
  createTeamsAppAdapter,
  createTeamsSdkTransport,
  createTeamsTransport,
  splitTeamsText,
} from "../src/transports/teams.js";

const SERVICE_URL = "https://smba.trafficmanager.net/emea/";
const SDK_SERVICE_URL = "https://smba.trafficmanager.net/emea";
const SERVICE_ORIGIN = "https://smba.trafficmanager.net";

test("requires an authenticated SDK App and forbids skipAuth", () => {
  assert.throws(
    () => createTeamsTransport({ allowedServiceUrlOrigins: [SERVICE_ORIGIN] }),
    /teams_sdk_app_required/,
  );
  assert.throws(
    () => createTeamsAppAdapter(createFakeSdkApp({ skipAuth: true })),
    /teams_sdk_skip_auth_forbidden/,
  );
  assert.throws(
    () => createTeamsTransport({
      sdkApp: createFakeSdkApp(),
      allowedServiceUrlOrigins: [],
    }),
    /teams_service_url_origins_required/,
  );
});

test("constructs the official SDK App path without exposing app credentials", async () => {
  let receivedOptions;
  const sdkApp = createFakeSdkApp();
  const sdkModule = {
    App: class {
      constructor(options) {
        receivedOptions = options;
        return sdkApp;
      }
    },
  };
  const transport = await createTeamsSdkTransport({
    appId: "fixture-app-id",
    appPassword: "fixture-app-password",
    serviceUrl: SDK_SERVICE_URL,
    expectedServiceUrl: SDK_SERVICE_URL,
    sdkModule,
    allowedServiceUrlOrigins: [SERVICE_ORIGIN],
    allowedTenantIds: ["tenant-1"],
    allowedTeamIds: ["team-1"],
    allowedConversationIds: ["conversation-1"],
    allowedUserIds: ["aad-user-1"],
  });
  assert.equal(receivedOptions.clientId, "fixture-app-id");
  assert.equal(receivedOptions.clientSecret, "fixture-app-password");
  assert.equal(receivedOptions.skipAuth, false);
  assert.equal(receivedOptions.messagingEndpoint, "/webhook/teams");
  assert.equal(receivedOptions.serviceUrl, SDK_SERVICE_URL);
  assert.equal(typeof receivedOptions.httpServerAdapter.registerRoute, "function");

  const result = await transport.verifyIncoming({
    authorization: "Bearer sdk-validated-token",
    activity: messageActivity(),
  });
  assert.equal(result.status, "accepted");
  assert.equal(JSON.stringify(result).includes("fixture-app-password"), false);
});

test("the pinned official SDK rejects a malformed bearer token", async () => {
  const logger = silentLogger();
  const transport = await createTeamsSdkTransport({
    appId: "00000000-0000-4000-8000-000000000001",
    appPassword: "fixture-app-password-with-enough-length",
    serviceUrl: SDK_SERVICE_URL,
    expectedServiceUrl: SDK_SERVICE_URL,
    logger,
    allowedServiceUrlOrigins: [SERVICE_ORIGIN],
    allowedTenantIds: ["tenant-1"],
    allowedTeamIds: ["team-1"],
    allowedConversationIds: ["conversation-1"],
    allowedUserIds: ["aad-user-1"],
  });
  await assert.rejects(
    () => transport.verifyIncoming({
      authorization: "Bearer malformed",
      activity: messageActivity(),
    }),
    /teams_sdk_authentication_failed/,
  );
});

test("normalizes only an SDK-authenticated Teams message and retains no token", async () => {
  const sdkApp = createFakeSdkApp();
  const transport = configuredTransport(sdkApp);
  const result = await transport.verifyIncoming({
    authorization: "Bearer sdk-validated-token",
    activity: messageActivity(),
  });

  assert.equal(sdkApp.initializeCalls, 1);
  assert.equal(sdkApp.authCalls, 1);
  assert.equal(result.status, "accepted");
  assert.equal(result.text, "hello Teams");
  assert.equal(result.incoming.transport, "teams");
  assert.equal(result.incoming.guid, "activity-1");
  assert.equal(result.incoming.chatGuid, "conversation-1");
  assert.equal(result.incoming.handle, "29:user-1");
  assert.deepEqual(result.incoming.attachments, []);
  assert.equal(result.route.serviceUrl, SDK_SERVICE_URL);
  assert.equal(result.route.signedServiceUrl, SDK_SERVICE_URL);
  assert.equal(result.route.serviceOrigin, SERVICE_ORIGIN);
  assert.equal(result.route.tenantId, "tenant-1");
  assert.equal(result.route.teamId, "team-1");
  assert.deepEqual(result.route.sender, {
    id: "29:user-1",
    name: "User",
    aadObjectId: "aad-user-1",
    role: "user",
  });
  assert.deepEqual(result.route.recipient, { id: "28:bot-1", role: "bot" });
  assert.ok(result.route.replyHandle);
  assert.equal(JSON.stringify(result).includes("sdk-validated-token"), false);
});

test("does not accept shared secrets, raw tokens, or SDK auth failures", async () => {
  const sdkApp = createFakeSdkApp();
  const transport = configuredTransport(sdkApp);
  for (const authorization of [undefined, "shared-secret", "Bearer ", "Basic value"]) {
    await assert.rejects(
      () => transport.verifyIncoming({ authorization, activity: messageActivity() }),
      /teams_bearer_authorization_required/,
    );
  }
  assert.equal(sdkApp.authCalls, 0);

  await assert.rejects(
    () => transport.verifyIncoming({
      authorization: "Bearer invalid-token",
      activity: messageActivity(),
    }),
    /teams_sdk_authentication_failed/,
  );
  assert.equal(sdkApp.authCalls, 1);
});

test("applies every configured allowlist only after SDK authentication", async () => {
  const cases = [
    ["allowedTenantIds", ["different"], "teams_tenant_not_allowed"],
    ["allowedTeamIds", ["different"], "teams_team_not_allowed"],
    ["allowedConversationIds", ["different"], "teams_conversation_not_allowed"],
    ["allowedUserIds", ["different"], "teams_user_not_allowed"],
  ];
  for (const [key, value, code] of cases) {
    const sdkApp = createFakeSdkApp();
    const transport = configuredTransport(sdkApp, { [key]: value });
    await assert.rejects(
      () => transport.verifyIncoming({
        authorization: "Bearer sdk-validated-token",
        activity: messageActivity(),
      }),
      new RegExp(code),
    );
    assert.equal(sdkApp.authCalls, 1, key);
  }
});

test("ignores unsupported, bot/self, and empty events after SDK auth", async () => {
  const sdkApp = createFakeSdkApp();
  const transport = configuredTransport(sdkApp);
  const cases = [
    [{ channelId: "webchat" }, "unsupported_channel"],
    [{ type: "conversationUpdate" }, "unsupported_activity_type"],
    [{ from: { id: "28:another-bot", role: "bot" } }, "bot_or_self_message"],
    [{ from: { id: "28:bot-1", role: "user" } }, "bot_or_self_message"],
    [{ text: "  " }, "empty_message"],
  ];
  for (const [override, reason] of cases) {
    const result = await transport.verifyIncoming({
      authorization: "Bearer sdk-validated-token",
      activity: messageActivity(override),
    });
    assert.deepEqual(result, { status: "ignored", reason });
  }
  assert.equal(sdkApp.authCalls, cases.length);
});

test("requires an exact post-auth HTTPS service origin and SDK reference", async () => {
  const sdkApp = createFakeSdkApp();
  const transport = configuredTransport(sdkApp);
  for (const serviceUrl of [
    "http://smba.trafficmanager.net/emea/",
    "https://evil.example/teams/",
    "https://smba.trafficmanager.net.evil.example/teams/",
  ]) {
    await assert.rejects(
      () => transport.verifyIncoming({
        authorization: "Bearer sdk-validated-token",
        activity: messageActivity({ serviceUrl }),
      }),
      /teams_service_url_not_allowed/,
    );
  }

  sdkApp.refServiceUrl = "https://smba.trafficmanager.net/other/";
  await assert.rejects(
    () => transport.verifyIncoming({
      authorization: "Bearer sdk-validated-token",
      activity: messageActivity(),
    }),
    /teams_sdk_service_url_reference_mismatch/,
  );
});

test("uses the SDK reply context, splits Unicode safely, and returns no auth material", async () => {
  const sdkApp = createFakeSdkApp();
  const transport = configuredTransport(sdkApp, { maxTextBytes: 8 });
  const accepted = await transport.verifyIncoming({
    authorization: "Bearer sdk-validated-token",
    activity: messageActivity(),
  });
  const clonedRoute = structuredClone(accepted.route);
  const result = await transport.sendText({ route: clonedRoute, text: "🙂🙂 hello world" });

  assert.equal(result.ok, true);
  assert.equal(result.sent, sdkApp.replies.length);
  assert.ok(result.sent > 1);
  assert.equal(sdkApp.replies.map((activity) => activity.text).join(""), "🙂🙂 hello world");
  assert.ok(sdkApp.replies.every((activity) => activity.type === "message"));
  assert.ok(sdkApp.replies.every((activity) => activity.textFormat === "plain"));
  assert.ok(sdkApp.replies.every((activity) => Buffer.byteLength(activity.text) <= 8));
  assert.deepEqual(result.activityIds, sdkApp.replies.map((_item, index) => `reply-${index + 1}`));
  assert.equal(JSON.stringify(result).includes("sdk-validated-token"), false);
});

test("rejects forged, tampered, and expired reply routes without invoking SDK send", async () => {
  let now = 1000;
  const sdkApp = createFakeSdkApp();
  const transport = configuredTransport(sdkApp, {
    clock: () => now,
    replyContextTtlMs: 10,
  });
  const accepted = await transport.verifyIncoming({
    authorization: "Bearer sdk-validated-token",
    activity: messageActivity(),
  });

  await assert.rejects(
    () => transport.sendText({
      route: { ...accepted.route, signedServiceUrl: "https://evil.example/" },
      text: "blocked",
    }),
    /teams_signed_service_url_mismatch/,
  );
  await assert.rejects(
    () => transport.sendText({
      route: { ...accepted.route, conversationId: "conversation-2" },
      text: "blocked",
    }),
    /teams_conversation_not_allowed/,
  );
  await assert.rejects(
    () => transport.sendText({
      route: {
        ...accepted.route,
        sender: { ...accepted.route.sender, name: "Tampered", aadObjectId: "aad-user-2" },
      },
      text: "blocked",
    }),
    /teams_user_not_allowed/,
  );
  now = 1010;
  const proactive = await transport.sendText({ route: accepted.route, text: "after ttl" });
  assert.equal(proactive.sent, 1);
  assert.equal(sdkApp.proactiveCalls, 1);
  assert.equal(sdkApp.replies.length, 1);
});

test("uses the official SDK proactive path after a process restart", async () => {
  const firstApp = createFakeSdkApp();
  const first = configuredTransport(firstApp);
  const accepted = await first.verifyIncoming({
    authorization: "Bearer sdk-validated-token",
    activity: messageActivity(),
  });

  const restartedApp = createFakeSdkApp();
  const restarted = configuredTransport(restartedApp);
  const result = await restarted.sendText({
    route: accepted.route,
    text: "restart-safe reply",
  });
  assert.equal(result.sent, 1);
  assert.equal(restartedApp.proactiveCalls, 1);
  assert.equal(restartedApp.replies[0].text, "restart-safe reply");
});

test("bounds SDK authentication and reply calls", async () => {
  const authApp = createFakeSdkApp({ authNeverSettles: true });
  const authTransport = configuredTransport(authApp, { authTimeoutMs: 5 });
  await assert.rejects(
    () => authTransport.verifyIncoming({
      authorization: "Bearer sdk-validated-token",
      activity: messageActivity(),
    }),
    /teams_sdk_auth_timeout/,
  );

  const replyApp = createFakeSdkApp({ replyNeverSettles: true });
  const replyTransport = configuredTransport(replyApp, { replyTimeoutMs: 5 });
  const accepted = await replyTransport.verifyIncoming({
    authorization: "Bearer sdk-validated-token",
    activity: messageActivity(),
  });
  await assert.rejects(
    () => replyTransport.sendText({ route: accepted.route, text: "bounded" }),
    /teams_sdk_reply_timeout/,
  );
});

test("bounds the number of outbound Teams chunks before invoking the SDK reply", async () => {
  const sdkApp = createFakeSdkApp();
  const transport = configuredTransport(sdkApp, {
    maxTextBytes: 4,
    maxOutboundChunks: 1,
  });
  const accepted = await transport.verifyIncoming({
    authorization: "Bearer sdk-validated-token",
    activity: messageActivity(),
  });
  await assert.rejects(
    () => transport.sendText({ route: accepted.route, text: "abcdefgh" }),
    /teams_too_many_chunks/,
  );
  assert.equal(sdkApp.replies.length, 0);
});

test("splitTeamsText preserves content and never splits a Unicode code point", () => {
  const input = "alpha beta\n🙂🙂🙂omega";
  const chunks = splitTeamsText(input, 9);
  assert.equal(chunks.join(""), input);
  assert.ok(chunks.every((chunk) => Buffer.byteLength(chunk) <= 9));
  assert.ok(chunks.every((chunk) => !chunk.includes("\uFFFD")));
  assert.deepEqual(splitTeamsText("   ", 9), []);
  const joined = "👩‍💻".repeat(3);
  const joinedChunks = splitTeamsText(joined, 11);
  assert.deepEqual(joinedChunks, ["👩‍💻", "👩‍💻", "👩‍💻"]);
});

function configuredTransport(sdkApp, overrides = {}) {
  return createTeamsTransport({
    sdkApp,
    allowedServiceUrlOrigins: [SERVICE_ORIGIN],
    allowedTenantIds: ["tenant-1"],
    allowedTeamIds: ["team-1"],
    allowedConversationIds: ["conversation-1"],
    allowedUserIds: ["aad-user-1"],
    ...overrides,
  });
}

function messageActivity(overrides = {}) {
  return {
    type: "message",
    channelId: "msteams",
    id: "activity-1",
    serviceUrl: SERVICE_URL,
    text: " hello Teams ",
    locale: "en-US",
    from: {
      id: "29:user-1",
      name: "User",
      aadObjectId: "aad-user-1",
      role: "user",
    },
    recipient: { id: "28:bot-1", role: "bot" },
    conversation: { id: "conversation-1", tenantId: "tenant-1" },
    channelData: {
      tenant: { id: "tenant-1" },
      team: { id: "team-1" },
    },
    ...overrides,
  };
}

function createFakeSdkApp({
  skipAuth = false,
  authNeverSettles = false,
  replyNeverSettles = false,
} = {}) {
  let middleware;
  const app = {
    options: { skipAuth },
    initializeCalls: 0,
    authCalls: 0,
    proactiveCalls: 0,
    replies: [],
    nextReplyNumber: 0,
    refServiceUrl: null,
    use(handler) {
      middleware = handler;
      return this;
    },
    async initialize() {
      this.initializeCalls += 1;
    },
    server: {
      async handleRequest({ headers, body }) {
        app.authCalls += 1;
        if (headers.authorization !== "Bearer sdk-validated-token") {
          return { status: 401, body: { error: "not exposed by wrapper" } };
        }
        if (authNeverSettles) return new Promise(() => {});
        if (!middleware) return { status: 500 };
        return middleware({
          activity: body,
          ref: {
            serviceUrl: app.refServiceUrl || body.serviceUrl.replace(/\/$/, ""),
          },
          next: async () => ({ status: 200 }),
          async reply(activity) {
            if (replyNeverSettles) return new Promise(() => {});
            app.replies.push(activity);
            app.nextReplyNumber += 1;
            return { id: `reply-${app.nextReplyNumber}` };
          },
        });
      },
    },
    async reply(_conversationId, _activityId, activity) {
      if (replyNeverSettles) return new Promise(() => {});
      app.proactiveCalls += 1;
      app.replies.push(activity);
      app.nextReplyNumber += 1;
      return { id: `reply-${app.nextReplyNumber}` };
    },
  };
  return app;
}

function silentLogger() {
  const logger = {};
  for (const method of ["debug", "info", "warn", "error", "trace", "log"]) {
    logger[method] = () => {};
  }
  logger.child = () => logger;
  return logger;
}
