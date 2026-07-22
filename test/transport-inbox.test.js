import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { TransportInboxStore } from "../src/transport-inbox.js";

test("persists replayable inbound payloads until processing completes", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "transport-inbox-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logPath = path.join(root, "state", "inbox.jsonl");
  let now = 1000;
  const incoming = {
    transport: "telegram",
    guid: "telegram:update:7",
    text: "replay me",
    attachments: [],
    route: { transport: "telegram", chatId: "1", userId: "2" },
  };
  const store = new TransportInboxStore({ logPath, now: () => now });
  assert.equal(store.admit({ transport: "telegram", eventId: "7", incoming }), true);
  assert.equal(store.admit({ transport: "telegram", eventId: "7", incoming }), false);
  assert.equal(fs.statSync(path.dirname(logPath)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(logPath).mode & 0o777, 0o600);

  const restarted = new TransportInboxStore({ logPath, now: () => now });
  assert.deepEqual(restarted.listReplayable().map((item) => item.incoming), [incoming]);
  assert.equal(restarted.claim({ transport: "telegram", eventId: "7" }), true);
  assert.equal(restarted.listReplayable().length, 0);
  assert.equal(restarted.listAttention().length, 1);
  assert.equal(restarted.complete({ transport: "telegram", eventId: "7" }), true);
  assert.deepEqual(restarted.listOpen(), []);
  const scrubbed = fs.readFileSync(logPath, "utf8");
  assert.equal(scrubbed.includes("replay me"), false);
  assert.deepEqual(
    scrubbed.trim().split("\n").map((line) => JSON.parse(line).type),
    ["completed"],
  );

  now += 1;
  const completedRestart = new TransportInboxStore({ logPath, now: () => now });
  assert.equal(completedRestart.has({ transport: "telegram", eventId: "7" }), true);
  assert.deepEqual(completedRestart.listOpen(), []);
});

test("claimed work needs explicit retry after restart", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "transport-inbox-claimed-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logPath = path.join(root, "inbox.jsonl");
  const incoming = {
    transport: "teams",
    guid: "activity-1",
    text: "do not blind replay",
    attachments: [],
    route: { transport: "teams", conversationId: "conversation-1" },
  };
  const store = new TransportInboxStore({ logPath });
  assert.equal(store.admit({ transport: "teams", eventId: "activity-1", incoming }), true);
  assert.equal(store.claim({ transport: "teams", eventId: "activity-1" }), true);

  const restarted = new TransportInboxStore({ logPath });
  assert.equal(restarted.listReplayable().length, 0);
  const [attention] = restarted.listAttention();
  assert.match(attention.key, /^[0-9a-f]{64}$/);
  const retried = restarted.retryKey(attention.key);
  assert.equal(retried.incoming.text, "do not blind replay");
  assert.equal(restarted.listReplayable().length, 1);
});

test("never expires open work and fails closed when replay capacity is exhausted", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "transport-inbox-capacity-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logPath = path.join(root, "inbox.jsonl");
  let now = 1000;
  const store = new TransportInboxStore({
    logPath,
    ttlMs: 10,
    maxBytes: 700,
    now: () => now,
  });
  const incoming = {
    transport: "slack",
    guid: "slack:1",
    text: "x".repeat(100),
    attachments: [],
    route: { transport: "slack", teamId: "T1", channelId: "C1", userId: "U1" },
  };
  assert.equal(store.admit({ transport: "slack", eventId: "1", incoming }), true);
  now = 10_000;
  assert.equal(store.has({ transport: "slack", eventId: "1" }), true);
  assert.throws(
    () => store.admit({
      transport: "slack",
      eventId: "2",
      incoming: { ...incoming, guid: "slack:2", text: "y".repeat(300) },
    }),
    /transport_inbox_(?:capacity_exceeded|event_too_large)/,
  );
  const restarted = new TransportInboxStore({
    logPath,
    ttlMs: 10,
    maxBytes: 700,
    now: () => now,
  });
  assert.equal(restarted.listOpen().length, 1);
});

test("reserves enough capacity for the future claim record", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "transport-inbox-reserve-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const incoming = {
    transport: "telegram",
    guid: "telegram:update:9",
    text: "reserve claim space",
    attachments: [],
    route: { transport: "telegram", chatId: "1001", userId: "2001" },
  };
  const probePath = path.join(root, "probe.jsonl");
  const probe = new TransportInboxStore({ logPath: probePath, maxBytes: 4096 });
  probe.admit({ transport: "telegram", eventId: "9", incoming });
  probe.claim({ transport: "telegram", eventId: "9" });
  const claimedBytes = fs.statSync(probePath).size;

  const constrained = new TransportInboxStore({
    logPath: path.join(root, "constrained.jsonl"),
    maxBytes: claimedBytes - 1,
  });
  assert.throws(
    () => constrained.admit({ transport: "telegram", eventId: "9", incoming }),
    /transport_inbox_event_too_large/,
  );
  assert.deepEqual(constrained.listOpen(), []);
});

test("does not advance in-memory state when claim, completion, or retry persistence fails", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "transport-inbox-write-failure-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const incoming = {
    transport: "slack",
    guid: "slack:write-failure",
    text: "keep the prior state",
    attachments: [],
    route: { transport: "slack", teamId: "T1", channelId: "C1", userId: "U1" },
  };

  const admitPath = path.join(root, "admit.jsonl");
  const admitTarget = path.join(root, "admit-target.jsonl");
  const admitStore = new TransportInboxStore({ logPath: admitPath });
  fs.writeFileSync(admitTarget, "", { mode: 0o600 });
  fs.symlinkSync(admitTarget, admitPath);
  assert.throws(
    () => admitStore.admit({ transport: "slack", eventId: "admit", incoming }),
    /private_file_must_be_real/,
  );
  assert.deepEqual(admitStore.listOpen(), []);

  const claimPath = path.join(root, "claim.jsonl");
  const claimStore = new TransportInboxStore({ logPath: claimPath });
  claimStore.admit({ transport: "slack", eventId: "claim", incoming });
  fs.renameSync(claimPath, `${claimPath}.saved`);
  fs.mkdirSync(claimPath);
  assert.throws(
    () => claimStore.claim({ transport: "slack", eventId: "claim" }),
    /private_file_must_be_real/,
  );
  assert.equal(claimStore.listReplayable().length, 1);

  const completePath = path.join(root, "complete.jsonl");
  const completeStore = new TransportInboxStore({ logPath: completePath });
  completeStore.admit({ transport: "slack", eventId: "complete", incoming });
  completeStore.claim({ transport: "slack", eventId: "complete" });
  fs.renameSync(completePath, `${completePath}.saved`);
  fs.mkdirSync(completePath);
  assert.throws(
    () => completeStore.complete({ transport: "slack", eventId: "complete" }),
    /private_file_must_be_real/,
  );
  assert.equal(completeStore.listAttention().length, 1);

  const retryPath = path.join(root, "retry.jsonl");
  const retryStore = new TransportInboxStore({ logPath: retryPath });
  retryStore.admit({ transport: "slack", eventId: "retry", incoming });
  retryStore.claim({ transport: "slack", eventId: "retry" });
  fs.renameSync(retryPath, `${retryPath}.saved`);
  fs.mkdirSync(retryPath);
  const [attention] = retryStore.listAttention();
  assert.throws(
    () => retryStore.retryKey(attention.key),
    /private_file_must_be_real/,
  );
  assert.equal(retryStore.listAttention().length, 1);
});

test("rejects an oversized inbox before reading it into memory", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "transport-inbox-oversized-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logPath = path.join(root, "inbox.jsonl");
  fs.writeFileSync(logPath, "x".repeat(513), { mode: 0o600 });
  assert.throws(
    () => new TransportInboxStore({ logPath, maxBytes: 256 }),
    /transport_inbox_file_too_large/,
  );
});
