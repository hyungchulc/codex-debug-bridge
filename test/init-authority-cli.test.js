import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cliPath = path.join(projectRoot, "scripts", "init-authority.js");
const examplePath = path.join(projectRoot, "examples", "authority", "answers.example.json");

test("authority CLI accepts only a private regular answers file", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "authority-cli-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const answers = path.join(root, "answers.json");
  fs.copyFileSync(examplePath, answers);
  fs.chmodSync(answers, 0o644);

  const permissive = runCli(root, answers, path.join(root, "permissive"));
  assert.notEqual(permissive.status, 0);
  assert.match(permissive.stderr, /answers_file_permissions_must_be_0600/);

  fs.chmodSync(answers, 0o600);
  const link = path.join(root, "answers-link.json");
  fs.symlinkSync(answers, link);
  const symlinked = runCli(root, link, path.join(root, "symlinked"));
  assert.notEqual(symlinked.status, 0);
  assert.match(symlinked.stderr, /answers_file_must_be_regular/);

  const valid = runCli(root, answers, path.join(root, "valid"));
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /Created and validated 7 authority files/);
});

function runCli(cwd, answers, output) {
  return spawnSync(
    process.execPath,
    [cliPath, "--output", output, "--answers", answers],
    { cwd, encoding: "utf8" },
  );
}
