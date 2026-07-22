import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  appendPrivateFile,
  ensurePrivateDirectory,
  ensurePrivateFileIfPresent,
  writePrivateFileAtomic,
} from "../src/private-files.js";

test("repairs existing private directory and file modes", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "private-files-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, "state");
  const file = path.join(directory, "state.json");
  fs.mkdirSync(directory, { mode: 0o755 });
  fs.writeFileSync(file, "{}", { mode: 0o644 });

  ensurePrivateDirectory(directory);
  ensurePrivateFileIfPresent(file);

  assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("private append and atomic replace keep mode 0600", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "private-files-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "nested", "state.jsonl");

  appendPrivateFile(file, "one\n");
  appendPrivateFile(file, "two\n");
  assert.equal(fs.readFileSync(file, "utf8"), "one\ntwo\n");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  fs.chmodSync(file, 0o644);
  writePrivateFileAtomic(file, "replacement\n");
  assert.equal(fs.readFileSync(file, "utf8"), "replacement\n");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("rejects symlink state targets", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "private-files-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, "target");
  const link = path.join(root, "link");
  fs.writeFileSync(target, "original");
  fs.symlinkSync(target, link);

  assert.throws(() => ensurePrivateFileIfPresent(link), /private_file_must_be_real/);
  assert.throws(() => appendPrivateFile(link, "secret"), /private_file_must_be_real/);
  assert.equal(fs.readFileSync(target, "utf8"), "original");
});
