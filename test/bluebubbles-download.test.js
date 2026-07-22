import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BlueBubblesClient } from "../src/bluebubbles.js";

function createClient(downloadMaxBytes = 5) {
  return new BlueBubblesClient({
    baseUrl: "http://127.0.0.1:1234",
    password: "fixture-password",
    sendTextPath: "/api/v1/message/text",
    downloadMaxBytes,
  });
}

test("rejects an attachment whose declared length exceeds the configured cap", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("123456", {
    status: 200,
    headers: { "content-length": "6" },
  }));
  await assert.rejects(
    createClient().downloadAttachment({ guid: "attachment-1" }),
    /exceeds configured limit of 5 bytes/,
  );
});

test("stops an undeclared oversized stream and removes the partial file", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-download-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outputPath = path.join(root, "attachment.bin");
  t.mock.method(globalThis, "fetch", async () => new Response("123456", { status: 200 }));

  await assert.rejects(
    createClient().downloadAttachment({ guid: "attachment-2", outputPath }),
    /exceeds configured limit of 5 bytes/,
  );
  assert.equal(fs.existsSync(outputPath), false);
  assert.deepEqual(fs.readdirSync(root), []);
});

test("streams a bounded attachment into a private final file", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-download-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outputPath = path.join(root, "nested", "attachment.bin");
  t.mock.method(globalThis, "fetch", async () => new Response("12345", { status: 200 }));

  const result = await createClient().downloadAttachment({
    guid: "attachment-3",
    outputPath,
  });
  assert.equal(result.bytes, 5);
  assert.equal(fs.readFileSync(outputPath, "utf8"), "12345");
  assert.equal(fs.statSync(outputPath).mode & 0o777, 0o600);
});
