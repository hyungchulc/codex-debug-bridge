import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { appendPrivateFile, writePrivateFileAtomic } from "./private-files.js";

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

export class TransportEventStore {
  constructor({
    logPath,
    maxBytes = 1024 * 1024,
    ttlMs = DEFAULT_TTL_MS,
    now = () => Date.now(),
  } = {}) {
    if (!logPath) throw new Error("transport_event_log_path_required");
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new Error("transport_event_log_max_bytes_invalid");
    }
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
      throw new Error("transport_event_ttl_ms_invalid");
    }
    this.logPath = path.resolve(logPath);
    this.maxBytes = maxBytes;
    this.ttlMs = ttlMs;
    this.now = now;
    this.events = this.load();
  }

  admit({ transport, eventId }) {
    const key = eventKey(transport, eventId);
    if (!key) throw new Error("transport_event_identity_required");
    this.prune();
    if (this.events.has(key)) return false;
    const admittedAt = this.now();
    this.events.set(key, admittedAt);
    appendPrivateFile(
      this.logPath,
      `${JSON.stringify({ key, admittedAt })}\n`,
    );
    if ((lstatIfPresent(this.logPath)?.size || 0) > this.maxBytes) this.compact();
    return true;
  }

  has({ transport, eventId }) {
    this.prune();
    return this.events.has(eventKey(transport, eventId));
  }

  prune() {
    const cutoff = this.now() - this.ttlMs;
    for (const [key, admittedAt] of this.events) {
      if (admittedAt < cutoff) this.events.delete(key);
    }
  }

  compact() {
    this.prune();
    const retained = new Map();
    const lines = [];
    let bytes = 0;
    const newestFirst = [...this.events.entries()].sort((left, right) => right[1] - left[1]);
    for (const [key, admittedAt] of newestFirst) {
      const line = `${JSON.stringify({ key, admittedAt })}\n`;
      const lineBytes = Buffer.byteLength(line);
      if (lineBytes > this.maxBytes || bytes + lineBytes > this.maxBytes) continue;
      lines.unshift(line);
      retained.set(key, admittedAt);
      bytes += lineBytes;
    }
    this.events = retained;
    writePrivateFileAtomic(this.logPath, lines.join(""));
  }

  load() {
    const events = new Map();
    const stat = lstatIfPresent(this.logPath);
    if (!stat) return events;
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error("transport_event_log_must_be_regular_file");
    }
    const text = readBoundedTail(this.logPath, stat, this.maxBytes);
    for (const line of text.split(/\r?\n/).filter(Boolean)) {
      try {
        const item = JSON.parse(line);
        if (typeof item?.key === "string" && Number.isFinite(item?.admittedAt)) {
          events.set(item.key, Number(item.admittedAt));
        }
      } catch {}
    }
    return events;
  }
}

function readBoundedTail(target, stat, maxBytes) {
  const start = Math.max(0, stat.size - maxBytes);
  const length = stat.size - start;
  const descriptor = fs.openSync(
    target,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
  );
  const buffer = Buffer.alloc(length);
  try {
    fs.readSync(descriptor, buffer, 0, length, start);
  } finally {
    fs.closeSync(descriptor);
  }
  const text = buffer.toString("utf8");
  return start > 0 ? text.slice(Math.max(0, text.indexOf("\n") + 1)) : text;
}

function eventKey(transport, eventId) {
  const source = `${String(transport || "").trim()}:${String(eventId || "").trim()}`;
  if (source === ":") return "";
  return createHash("sha256").update(source).digest("hex");
}

function lstatIfPresent(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}
