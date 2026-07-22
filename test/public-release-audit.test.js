import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const auditScript = path.resolve("scripts/audit-public-release.js");

test("public audit rejects oversized runtime files and tracked symlinks", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-public-audit-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, ".env"), "x".repeat(2 * 1024 * 1024 + 1));
  fs.writeFileSync(path.join(root, "target.txt"), "fixture\n");
  fs.symlinkSync("target.txt", path.join(root, "tracked-link"));
  runGit(root, ["init"]);
  runGit(root, ["add", ".env", "target.txt", "tracked-link"]);

  const result = spawnSync(process.execPath, [auditScript], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, BRIDGE_PUBLIC_AUDIT_SKIP_PACK: "1" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /working-tree:[.]env:private runtime file type/);
  assert.match(result.stderr, /working-tree:tracked-link:symbolic link/);
});

function runGit(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}
