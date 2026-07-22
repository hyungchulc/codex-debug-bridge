import { getConfig } from "../src/env.js";
import { CodexDesktopCdp } from "../src/codex-cdp.js";

const config = getConfig();
const codex = new CodexDesktopCdp({
  remoteDebugUrl: config.codexRemoteDebugUrl,
  responseTimeoutMs: config.responseTimeoutMs,
  cdpRequestTimeoutMs: config.codexCdpRequestTimeoutMs,
  appPath: config.codexAppPath,
  wakeBeforePrompt: config.codexWakeBeforePrompt,
  wakeAllTargetsBeforePrompt: config.codexWakeAllTargetsBeforePrompt,
  wakeAppBeforePrompt: config.codexWakeAppBeforePrompt,
  bringToFrontBeforePrompt: config.codexBringToFrontBeforePrompt,
  preferredThreadId: config.codexPreferredThreadId,
  preferredThreadTitle: config.codexPreferredThreadTitle,
  preferredThreadTimeoutMs: config.codexPreferredThreadTimeoutMs,
});

const health = await codex.health();
if (!health.ok) {
  console.log(JSON.stringify(health, null, 2));
  process.exitCode = 1;
} else {
  const task = await codex.withPage((page) => codex.ensurePreferredThread(page));
  console.log(JSON.stringify({ ...health, task: { ok: true, ...task } }, null, 2));
}
