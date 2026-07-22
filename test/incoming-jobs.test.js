import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { IncomingJobStore } from "../src/incoming-jobs.js";

test("lists open jobs without persisting prompt or message bodies", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-jobs-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logPath = path.join(dir, "jobs.jsonl");
  const store = new IncomingJobStore({ logPath });

  const id = store.start({
    incoming: {
      guid: "private-message-guid",
      chatGuid: "private-chat-guid",
      handle: "private-address",
      text: "private message body",
      attachments: [{ guid: "private-attachment-guid", transferName: "private-file.txt" }],
    },
    prompt: "private authority and prompt body",
  });

  assert.match(id, /^job-[0-9a-f-]+$/);
  const [job] = store.listOpen();
  assert.equal(job.status, "started");
  assert.deepEqual(job.incoming, {
    hasMessageGuid: true,
    hasRoute: true,
    textBytes: 20,
    attachmentCount: 1,
  });
  assert.equal(job.prompt.bytes, 33);
  assert.match(job.prompt.sha256, /^[a-f0-9]{64}$/);
  const persisted = fs.readFileSync(logPath, "utf8");
  for (const privateValue of [
    "private-message-guid",
    "private-chat-guid",
    "private-address",
    "private message body",
    "private-attachment-guid",
    "private-file.txt",
    "private authority and prompt body",
  ]) {
    assert.equal(persisted.includes(privateValue), false);
  }
  assert.equal(fs.statSync(logPath).mode & 0o777, 0o600);
});

test("completed jobs are not listed as open", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-jobs-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new IncomingJobStore({ logPath: path.join(dir, "jobs.jsonl") });

  const id = store.start({
    incoming: { guid: "message-2", chatGuid: "chat-1", attachments: [] },
    prompt: "prompt text",
  });
  store.mark(id, "sent", { requestId: "request-1", status: "delivered" });

  assert.deepEqual(store.listOpen(), []);
});

test("stale started jobs are not listed as open", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-jobs-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = new Date("2026-01-01T00:00:00.000Z");
  const current = new Date("2026-01-01T05:00:00.000Z");
  const store = new IncomingJobStore({
    logPath: path.join(dir, "jobs.jsonl"),
    now: () => old,
  });

  store.start({
    incoming: { guid: "message-old", chatGuid: "chat-1", attachments: [] },
    prompt: "prompt text",
  });
  store.now = () => current;

  assert.deepEqual(store.listOpen(), []);
  assert.equal(store.listOpen({ maxAgeMs: 6 * 60 * 60 * 1000 }).length, 1);
});

test("compacts the bounded ledger while preserving open jobs", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-jobs-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logPath = path.join(dir, "jobs.jsonl");
  const store = new IncomingJobStore({ logPath, maxLogBytes: 700 });

  for (let index = 0; index < 12; index += 1) {
    const id = store.start({ incoming: { guid: `closed-${index}` }, prompt: `prompt-${index}` });
    store.mark(id, "sent", { status: "delivered" });
  }
  const openId = store.start({ incoming: { guid: "open" }, prompt: "open prompt" });
  for (let index = 0; index < 6; index += 1) {
    const id = store.start({ incoming: { guid: `later-${index}` }, prompt: `later-${index}` });
    store.mark(id, "sent", { status: "delivered" });
  }

  assert.deepEqual(store.listOpen().map((job) => job.id), [openId]);
  assert.ok(fs.statSync(logPath).size <= 1000);
});

test("rejects a symlink ledger target", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-jobs-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, "target.jsonl");
  fs.writeFileSync(target, "");
  const logPath = path.join(dir, "jobs.jsonl");
  fs.symlinkSync(target, logPath);
  const store = new IncomingJobStore({ logPath });
  assert.throws(
    () => store.start({ incoming: {}, prompt: "prompt" }),
    /incoming_job_log_must_be_regular_file/,
  );
});
