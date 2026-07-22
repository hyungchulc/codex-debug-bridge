import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const skillRoot = path.join(projectRoot, "skills", "memory-forest-starter");
const initScript = path.join(skillRoot, "scripts", "init_memory_forest.mjs");
const routeScript = path.join(skillRoot, "scripts", "memory_route_helper.mjs");

test("Memory Forest starter initializes privately and returns route metadata without raw body", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "memory-forest-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const forest = path.join(root, "forest");

  const initialized = spawnSync(process.execPath, [initScript, "--output", forest], { encoding: "utf8" });
  assert.equal(initialized.status, 0, initialized.stderr);
  assert.equal(fs.statSync(forest).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(forest, "INDEX.md")).mode & 0o777, 0o600);

  const memoryFile = path.join(forest, "04 stm", "deployment-notes.md");
  fs.writeFileSync(memoryFile, [
    "# Deployment notes",
    "",
    "PRIVATE_BODY_SENTENCE_MUST_NOT_BE_RETURNED contains the current deployment target.",
    "",
  ].join("\n"), { mode: 0o600 });
  const request = JSON.stringify({
    schema: "codex-debug-bridge-helper-request-v1",
    requestedAt: "2026-07-21T20:00:00.000Z",
    query: "deployment target",
  });
  const routed = spawnSync(process.execPath, [routeScript, "--root", forest], {
    encoding: "utf8",
    input: request,
  });
  assert.equal(routed.status, 0, routed.stderr);
  const result = JSON.parse(routed.stdout);
  assert.equal(result.schema, "codex-debug-bridge-helper-result-v1");
  assert.equal(result.section.id, "memory");
  assert.match(result.section.text, /04 stm\/deployment-notes\.md/);
  assert.match(result.section.text, /Treat these paths as route candidates, not source truth/);
  assert.doesNotMatch(result.section.text, /PRIVATE_BODY_SENTENCE_MUST_NOT_BE_RETURNED/);

  const rerun = spawnSync(process.execPath, [initScript, "--output", forest], { encoding: "utf8" });
  assert.equal(rerun.status, 1);
  assert.match(rerun.stderr, /^memory_forest_output_not_empty\s*$/);
  assert.doesNotMatch(rerun.stderr, /at file:/);
});

test("Memory Forest initializer rejects a missing output value without creating a default", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "memory-forest-args-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [initScript, "--output"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^--output_value_required\s*$/);
  assert.doesNotMatch(result.stderr, /at file:/);
  assert.equal(fs.existsSync(path.join(root, ".memory-forest")), false);
});

test("Memory Forest initializer rejects a symlink output without writing through it", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "memory-forest-symlink-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outside = path.join(root, "outside");
  const output = path.join(root, "forest");
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.symlinkSync(outside, output);
  const result = spawnSync(process.execPath, [initScript, "--output", output], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^memory_forest_output_must_be_real_directory\s*$/);
  assert.deepEqual(fs.readdirSync(outside), []);
});
