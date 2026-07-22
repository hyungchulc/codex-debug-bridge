import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { TransportEventStore } from "../src/transport-events.js";

test("durably admits transport events without persisting provider identifiers", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "transport-events-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logPath = path.join(root, "state", "events.jsonl");
  const store = new TransportEventStore({ logPath, now: () => 1000 });

  assert.equal(store.admit({ transport: "slack", eventId: "private-event-id" }), true);
  assert.equal(store.admit({ transport: "slack", eventId: "private-event-id" }), false);
  assert.equal(fs.statSync(path.dirname(logPath)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(logPath).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(logPath, "utf8"), /slack|private-event-id/);

  const restarted = new TransportEventStore({ logPath, now: () => 1001 });
  assert.equal(restarted.has({ transport: "slack", eventId: "private-event-id" }), true);
});

test("expires old event hashes and compacts a bounded private log", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "transport-events-expiry-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logPath = path.join(root, "events.jsonl");
  let now = 1000;
  const store = new TransportEventStore({
    logPath,
    ttlMs: 10,
    maxBytes: 160,
    now: () => now,
  });
  assert.equal(store.admit({ transport: "telegram", eventId: "1" }), true);
  now = 2000;
  assert.equal(store.has({ transport: "telegram", eventId: "1" }), false);
  for (let index = 0; index < 8; index += 1) {
    store.admit({ transport: "telegram", eventId: String(index + 2) });
  }
  assert.ok(fs.statSync(logPath).size <= 160);
  assert.equal(fs.statSync(logPath).mode & 0o777, 0o600);
  const restarted = new TransportEventStore({
    logPath,
    ttlMs: 10,
    maxBytes: 160,
    now: () => now,
  });
  assert.ok(restarted.events.size <= 1);
});
