import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

const DEFAULT_LOG_PATH =
  process.env.INCOMING_JOB_LOG_PATH ||
  path.join(
    process.env.BRIDGE_STATE_DIR || path.join(os.homedir(), ".codex-debug-bridge", "state"),
    "bluebubbles-incoming-jobs.jsonl",
  );
const DEFAULT_OPEN_JOB_MAX_AGE_MS = Number(
  process.env.INCOMING_JOB_OPEN_MAX_AGE_MS || 30 * 60 * 1000,
);
const DEFAULT_LOG_MAX_BYTES = Number(
  process.env.INCOMING_JOB_LOG_MAX_BYTES || 1024 * 1024,
);

export class IncomingJobStore {
  constructor({
    logPath = DEFAULT_LOG_PATH,
    maxLogBytes = DEFAULT_LOG_MAX_BYTES,
    now = () => new Date(),
  } = {}) {
    requirePositiveInteger(maxLogBytes, "maxLogBytes");
    this.logPath = logPath;
    this.maxLogBytes = maxLogBytes;
    this.now = now;
  }

  start({ incoming, prompt }) {
    const id = `job-${randomUUID()}`;
    this.append({
      type: "started",
      id,
      ts: this.now().toISOString(),
      incoming: summarizeIncoming(incoming),
      prompt: summarizePrompt(prompt),
    });
    return id;
  }

  mark(id, type, extra = {}) {
    this.append({
      type,
      id,
      ts: this.now().toISOString(),
      outcome: summarizeOutcome(extra),
    });
  }

  listOpen({ maxAgeMs = DEFAULT_OPEN_JOB_MAX_AGE_MS } = {}) {
    const open = new Map();
    const minStartedAtMs = this.now().getTime() - maxAgeMs;
    for (const event of this.readEvents()) {
      if (!event?.id || !event?.type) continue;
      if (event.type === "started") {
        const startedAtMs = Date.parse(event.ts || "");
        if (Number.isFinite(startedAtMs) && startedAtMs < minStartedAtMs) {
          open.delete(event.id);
          continue;
        }
        open.set(event.id, { ...event, status: "started" });
        continue;
      }
      const job = open.get(event.id);
      if (!job) continue;
      job.status = event.type;
      job.lastEvent = event;
      if (["sent", "queued", "ignored", "failed"].includes(event.type)) {
        open.delete(event.id);
      }
    }
    return Array.from(open.values());
  }

  append(event) {
    const line = `${JSON.stringify(event)}\n`;
    fs.mkdirSync(path.dirname(this.logPath), { recursive: true, mode: 0o700 });
    this.assertSafeLogTarget();
    const currentSize = lstatIfPresent(this.logPath)?.size || 0;
    if (currentSize + Buffer.byteLength(line) > this.maxLogBytes) {
      this.compactOpenEvents();
    }
    const descriptor = fs.openSync(
      this.logPath,
      fs.constants.O_WRONLY |
        fs.constants.O_APPEND |
        fs.constants.O_CREAT |
        fs.constants.O_NOFOLLOW,
      0o600,
    );
    try {
      fs.writeFileSync(descriptor, line);
    } finally {
      fs.closeSync(descriptor);
    }
    if ((lstatIfPresent(this.logPath)?.size || 0) > this.maxLogBytes) {
      this.compactOpenEvents();
    }
  }

  readEvents() {
    try {
      const stat = lstatIfPresent(this.logPath);
      if (!stat) return [];
      if (!stat.isFile() || stat.isSymbolicLink()) return [];
      const start =
        stat.size > this.maxLogBytes * 2
          ? Math.max(0, stat.size - this.maxLogBytes)
          : 0;
      const length = stat.size - start;
      const descriptor = fs.openSync(
        this.logPath,
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
      );
      const buffer = Buffer.alloc(length);
      try {
        fs.readSync(descriptor, buffer, 0, length, start);
      } finally {
        fs.closeSync(descriptor);
      }
      let text = buffer.toString("utf8");
      if (start > 0) text = text.slice(Math.max(0, text.indexOf("\n") + 1));
      return text
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  compactOpenEvents() {
    const retained = this.listOpen().map(({ status, lastEvent, ...event }) => event);
    const temporaryPath = `${this.logPath}.${process.pid}.${randomUUID()}.tmp`;
    const descriptor = fs.openSync(
      temporaryPath,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        fs.constants.O_NOFOLLOW,
      0o600,
    );
    try {
      for (const event of retained) fs.writeFileSync(descriptor, `${JSON.stringify(event)}\n`);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.renameSync(temporaryPath, this.logPath);
  }

  assertSafeLogTarget() {
    const stat = lstatIfPresent(this.logPath);
    if (stat && (!stat.isFile() || stat.isSymbolicLink())) {
      throw new Error("incoming_job_log_must_be_regular_file");
    }
  }
}

function summarizeIncoming(incoming) {
  const text = String(incoming?.text || "");
  return {
    hasMessageGuid: Boolean(incoming?.guid),
    hasRoute: Boolean(incoming?.chatGuid || incoming?.handle),
    textBytes: Buffer.byteLength(text),
    attachmentCount: Array.isArray(incoming?.attachments) ? incoming.attachments.length : 0,
  };
}

function summarizePrompt(prompt) {
  const text = String(prompt || "");
  return {
    bytes: Buffer.byteLength(text),
    sha256: createHash("sha256").update(text).digest("hex"),
  };
}

function summarizeOutcome(extra) {
  const status = String(extra?.status || "");
  return {
    status: /^[a-z0-9_-]{1,64}$/i.test(status) ? status : null,
    hasError: Boolean(extra?.error),
  };
}

function lstatIfPresent(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

function requirePositiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
}
