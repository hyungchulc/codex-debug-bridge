import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFile } from "node:child_process";
import { spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("stop script refuses to kill an unrelated process from a stale pid file", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-stop-guard-"));
  const logDir = path.join(root, "logs");
  fs.mkdirSync(logDir, { mode: 0o700 });
  const unrelated = spawn("sleep", ["60"], { stdio: "ignore" });
  t.after(() => {
    if (unrelated.exitCode == null) unrelated.kill("SIGTERM");
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(logDir, "bridge.pid"), `${unrelated.pid}\n`, {
    mode: 0o600,
  });

  const { stderr } = await execFileAsync("/bin/bash", ["scripts/stop-bridge.sh"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      BRIDGE_LOG_DIR: logDir,
      BRIDGE_PORT: "65534",
      BRIDGE_LAUNCH_LABEL: `local.codex-debug-bridge.test.${process.pid}`,
    },
  });

  assert.match(stderr, /Refusing to kill stale pid/);
  assert.equal(unrelated.exitCode, null);
  assert.equal(fs.existsSync(path.join(logDir, "bridge.pid")), false);
});
