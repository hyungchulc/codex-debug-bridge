import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PendingReplyStore } from "../src/pending.js";

test("persists private review replies across process restarts", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pending-replies-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, "state", "pending.json");
  const reply = {
    id: "request-1",
    createdAt: "2026-07-22T00:00:00.000Z",
    incoming: {
      transport: "telegram",
      text: "private request",
      route: { transport: "telegram", chatId: "1001", userId: "2001" },
    },
    messages: [{ phase: "final_answer", text: "private reply" }],
    text: "private reply",
  };

  const store = new PendingReplyStore({ filePath });
  assert.deepEqual(store.add(reply), reply);
  assert.equal(fs.statSync(path.dirname(filePath)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);

  const restarted = new PendingReplyStore({ filePath });
  assert.deepEqual(restarted.get("request-1"), reply);
  assert.deepEqual(restarted.latest(), reply);
  assert.equal(restarted.remove("request-1"), true);

  const afterRemoval = new PendingReplyStore({ filePath });
  assert.deepEqual(afterRemoval.list(), []);
});

test("fails closed before changing memory when a pending write fails", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pending-write-failure-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, "pending.json");
  const target = path.join(root, "target.json");
  const store = new PendingReplyStore({ filePath });
  fs.writeFileSync(target, "{}", { mode: 0o600 });
  fs.symlinkSync(target, filePath);

  assert.throws(
    () => store.add({ id: "request-1", incoming: {}, messages: [], text: "reply" }),
    /private_file_must_be_real/,
  );
  assert.deepEqual(store.list(), []);
});

test("rejects oversized or malformed pending state", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pending-invalid-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, "pending.json");
  const store = new PendingReplyStore({ filePath, maxBytes: 256 });
  assert.throws(
    () => store.add({ id: "request-1", incoming: {}, text: "x".repeat(300) }),
    /pending_reply_capacity_exceeded/,
  );
  assert.deepEqual(store.list(), []);

  fs.writeFileSync(filePath, "not-json", { mode: 0o600 });
  assert.throws(
    () => new PendingReplyStore({ filePath, maxBytes: 256 }),
    /pending_reply_file_invalid/,
  );
});
