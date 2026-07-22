import assert from "node:assert/strict";
import test from "node:test";
import { sendTransportReply } from "../src/transport-replies.js";

test("routes text replies through every originating cloud transport", async () => {
  for (const transportName of ["telegram", "slack", "teams"]) {
    const calls = [];
    const route = { transport: transportName, conversationId: "conversation-1" };
    const result = await sendTransportReply({
      transportName,
      adapters: {
        [transportName]: {
          async sendText(input) {
            calls.push(input);
            return { ok: true, transport: transportName };
          },
        },
      },
      reply: {
        incoming: { route },
        messages: [{ text: "first" }, { text: "second" }],
      },
    });
    assert.deepEqual(calls, [
      { route, text: "first" },
      { route, text: "second" },
    ]);
    assert.deepEqual(result, [
      { ok: true, transport: transportName },
      { ok: true, transport: transportName },
    ]);
  }
});

test("maps WhatsApp reply fields and flattens multipart receipts", async () => {
  const calls = [];
  const result = await sendTransportReply({
    transportName: "whatsapp",
    adapters: {
      whatsapp: {
        async sendText(input) {
          calls.push(input);
          return [{ id: "part-1" }, { id: "part-2" }];
        },
      },
    },
    reply: {
      incoming: {
        route: {
          transport: "whatsapp",
          phoneNumberId: "1001",
          to: "2001",
          replyMessageId: "message-1",
        },
      },
      text: "reply",
    },
  });
  assert.deepEqual(calls, [{
    phoneNumberId: "1001",
    to: "2001",
    text: "reply",
    replyMessageId: "message-1",
  }]);
  assert.deepEqual(result, [{ id: "part-1" }, { id: "part-2" }]);
});

test("rejects unsupported attachments and invalid routes before any send", async () => {
  let calls = 0;
  const adapter = {
    async sendText() {
      calls += 1;
      return { ok: true };
    },
  };
  await assert.rejects(
    () => sendTransportReply({
      transportName: "telegram",
      adapters: { telegram: adapter },
      reply: {
        incoming: { route: { transport: "telegram", chatId: "1001" } },
        messages: [
          { text: "must not partially send" },
          { text: "attachment", attachments: [{ filePath: "/fixture" }] },
        ],
      },
    }),
    /transport_attachments_not_supported/,
  );
  assert.equal(calls, 0);

  await assert.rejects(
    () => sendTransportReply({
      transportName: "slack",
      adapters: { slack: adapter },
      reply: { incoming: { route: { transport: "telegram" } }, text: "blocked" },
    }),
    /transport_reply_route_missing/,
  );
  await assert.rejects(
    () => sendTransportReply({
      transportName: "teams",
      adapters: {},
      reply: { incoming: { route: { transport: "teams" } }, text: "blocked" },
    }),
    /transport_disabled/,
  );
  assert.equal(calls, 0);
});
