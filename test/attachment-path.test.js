import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildIncomingAttachmentPath,
  resolveExistingAttachmentPath,
  resolveExistingAttachmentPathFromRoots,
  sanitizeAttachmentPathSegment,
} from "../src/attachment-path.js";

test("sanitizes remotely derived attachment path segments", () => {
  assert.equal(sanitizeAttachmentPathSegment("../guid", "fallback"), ".._guid");
  assert.equal(sanitizeAttachmentPathSegment("a/b\\c", "fallback"), "a_b_c");
  assert.equal(sanitizeAttachmentPathSegment("a\u0000b\u001fc", "fallback"), "a_b_c");
  assert.equal(sanitizeAttachmentPathSegment(".", "fallback"), "fallback");
  assert.equal(sanitizeAttachmentPathSegment("..", "fallback"), "fallback");
});

test("keeps the incoming attachment output inside its exact root", () => {
  const root = "/private/fixture/attachments";
  const result = buildIncomingAttachmentPath({
    root,
    guid: "../../outside",
    transferName: "../message.m4a",
  });
  assert.equal(result.outputPath, path.join(root, ".._.._outside", ".._message.m4a"));
  const relative = path.relative(root, result.outputPath);
  assert.notEqual(relative, "..");
  assert.equal(relative.startsWith(`..${path.sep}`), false);
  assert.equal(path.isAbsolute(relative), false);
});

test("accepts only bounded regular files inside the private attachment root", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-attachment-path-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "attachments");
  fs.mkdirSync(root, { mode: 0o700 });
  const filePath = path.join(root, "voice.m4a");
  fs.writeFileSync(filePath, "fixture", { mode: 0o600 });

  assert.equal(
    resolveExistingAttachmentPath({ root, filePath, maxBytes: 1024 }),
    fs.realpathSync(filePath),
  );
  assert.throws(
    () => resolveExistingAttachmentPath({ root, filePath, maxBytes: 1 }),
    /attachment_path_exceeds_limit/,
  );
});

test("rejects paths outside the attachment root, symlinks, and directories", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-attachment-boundary-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "attachments");
  fs.mkdirSync(root, { mode: 0o700 });
  const outside = path.join(parent, "outside.txt");
  fs.writeFileSync(outside, "private", { mode: 0o600 });
  const link = path.join(root, "outside-link");
  fs.symlinkSync(outside, link);

  assert.throws(
    () => resolveExistingAttachmentPath({ root, filePath: outside, maxBytes: 1024 }),
    /attachment_path_outside_private_root/,
  );
  assert.throws(
    () => resolveExistingAttachmentPath({ root, filePath: link, maxBytes: 1024 }),
    /attachment_path_must_be_regular_file/,
  );
  assert.throws(
    () => resolveExistingAttachmentPath({ root, filePath: root, maxBytes: 1024 }),
    /attachment_path_outside_private_root|attachment_path_must_be_regular_file/,
  );
});

test("accepts generated files only from an explicit allowed root", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-generated-roots-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const privateRoot = path.join(parent, "private");
  const generatedRoot = path.join(parent, "generated");
  fs.mkdirSync(privateRoot, { mode: 0o700 });
  fs.mkdirSync(generatedRoot, { mode: 0o700 });
  const generated = path.join(generatedRoot, "image.png");
  fs.writeFileSync(generated, "png", { mode: 0o600 });

  assert.equal(
    resolveExistingAttachmentPathFromRoots({
      roots: [privateRoot, generatedRoot],
      filePath: generated,
      maxBytes: 1024,
    }),
    fs.realpathSync(generated),
  );
  assert.throws(
    () => resolveExistingAttachmentPathFromRoots({
      roots: [privateRoot],
      filePath: generated,
      maxBytes: 1024,
    }),
    /attachment_path_outside_allowed_roots/,
  );
});
