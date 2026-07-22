import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { appendPrivateFile, writePrivateFileAtomic } from "./private-files.js";

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

export class TransportInboxStore {
  constructor({
    logPath,
    maxBytes = 4 * 1024 * 1024,
    ttlMs = DEFAULT_TTL_MS,
    now = () => Date.now(),
  } = {}) {
    if (!logPath) throw new Error("transport_inbox_path_required");
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new Error("transport_inbox_max_bytes_invalid");
    }
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
      throw new Error("transport_inbox_ttl_ms_invalid");
    }
    this.logPath = path.resolve(logPath);
    this.maxBytes = maxBytes;
    this.ttlMs = ttlMs;
    this.now = now;
    this.entries = this.load();
    if (lstatIfPresent(this.logPath)) this.compact();
  }

  admit({ transport, eventId, incoming }) {
    const key = eventKey(transport, eventId);
    if (!key) throw new Error("transport_inbox_identity_required");
    this.pruneCompleted();
    if (this.entries.has(key)) return false;
    const admittedAt = this.now();
    const storedIncoming = cloneIncoming(incoming);
    const entry = {
      key,
      status: "admitted",
      admittedAt,
      claimedAt: null,
      completedAt: null,
      incoming: storedIncoming,
    };
    const line = admittedLine(entry);
    const requiredBytes = entryBytes(entry);
    if (requiredBytes > this.maxBytes) {
      throw new Error("transport_inbox_event_too_large");
    }
    const openBytes = [...this.entries.values()]
      .filter((item) => item.status !== "completed")
      .reduce((total, item) => total + entryBytes(item), 0);
    if (openBytes + requiredBytes > this.maxBytes) {
      throw new Error("transport_inbox_capacity_exceeded");
    }
    appendPrivateFile(this.logPath, line);
    this.entries.set(key, entry);
    this.compactIfNeeded();
    return true;
  }

  claim({ transport, eventId }) {
    return this.claimKey(eventKey(transport, eventId));
  }

  claimKey(key) {
    const entry = this.entries.get(String(key || ""));
    if (!entry || entry.status !== "admitted") return false;
    const claimedAt = this.now();
    appendPrivateFile(
      this.logPath,
      `${JSON.stringify({ type: "claimed", key: entry.key, claimedAt })}\n`,
    );
    this.entries.set(entry.key, {
      ...entry,
      status: "claimed",
      claimedAt,
    });
    this.compactIfNeeded();
    return true;
  }

  complete({ transport, eventId, status = "processed" }) {
    const key = eventKey(transport, eventId);
    return this.completeKey(key, status);
  }

  completeKey(key, status = "processed") {
    const entry = this.entries.get(String(key || ""));
    if (!entry || entry.status === "completed") return false;
    const completedAt = this.now();
    const safeStatus = /^[a-z0-9_-]{1,64}$/i.test(String(status))
      ? String(status)
      : "processed";
    const completed = {
      ...entry,
      status: "completed",
      completedAt,
      outcome: safeStatus,
      incoming: null,
    };
    const nextEntries = new Map(this.entries);
    nextEntries.set(entry.key, completed);
    const snapshot = buildCompactedSnapshot(nextEntries, {
      maxBytes: this.maxBytes,
      cutoff: this.now() - this.ttlMs,
    });
    writePrivateFileAtomic(this.logPath, snapshot.content);
    this.entries = snapshot.entries;
    return true;
  }

  retryKey(key) {
    const entry = this.entries.get(String(key || ""));
    if (!entry || entry.status !== "claimed" || !entry.incoming) return null;
    const retriedAt = this.now();
    appendPrivateFile(
      this.logPath,
      `${JSON.stringify({ type: "retry", key: entry.key, retriedAt })}\n`,
    );
    const retried = {
      ...entry,
      status: "admitted",
      claimedAt: null,
    };
    this.entries.set(entry.key, retried);
    this.compactIfNeeded();
    return { key: retried.key, incoming: retried.incoming };
  }

  listOpen() {
    return [...this.entries.values()]
      .filter((entry) => entry.status !== "completed" && entry.incoming)
      .sort((left, right) => left.admittedAt - right.admittedAt)
      .map((entry) => ({
        key: entry.key,
        status: entry.status,
        admittedAt: entry.admittedAt,
        claimedAt: entry.claimedAt,
        incoming: entry.incoming,
      }));
  }

  listReplayable() {
    return this.listOpen().filter((entry) => entry.status === "admitted");
  }

  listAttention() {
    return this.listOpen()
      .filter((entry) => entry.status === "claimed")
      .map((entry) => ({
        key: entry.key,
        admittedAt: entry.admittedAt,
        claimedAt: entry.claimedAt,
        transport: String(entry.incoming?.transport || "unknown"),
      }));
  }

  has({ transport, eventId }) {
    this.pruneCompleted();
    return this.entries.has(eventKey(transport, eventId));
  }

  pruneCompleted() {
    const cutoff = this.now() - this.ttlMs;
    for (const [key, entry] of this.entries) {
      if (
        entry.status === "completed" &&
        Number.isFinite(entry.completedAt) &&
        entry.completedAt < cutoff
      ) {
        this.entries.delete(key);
      }
    }
  }

  compactIfNeeded() {
    if ((lstatIfPresent(this.logPath)?.size || 0) <= this.maxBytes) return;
    this.compact();
  }

  compact() {
    const snapshot = buildCompactedSnapshot(this.entries, {
      maxBytes: this.maxBytes,
      cutoff: this.now() - this.ttlMs,
    });
    writePrivateFileAtomic(this.logPath, snapshot.content);
    this.entries = snapshot.entries;
  }

  load() {
    const entries = new Map();
    const stat = lstatIfPresent(this.logPath);
    if (!stat) return entries;
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error("transport_inbox_must_be_regular_file");
    }
    if (stat.size > this.maxBytes * 2) {
      throw new Error("transport_inbox_file_too_large");
    }
    const text = fs.readFileSync(this.logPath, "utf8");
    for (const line of text.split(/\r?\n/).filter(Boolean)) {
      try {
        const item = JSON.parse(line);
        if (!/^[0-9a-f]{64}$/.test(String(item?.key || ""))) continue;
        if (item.type === "admitted" && isRecord(item.incoming)) {
          const admittedAt = safeTimestamp(item.admittedAt);
          if (admittedAt == null) continue;
          entries.set(item.key, {
            key: item.key,
            status: "admitted",
            admittedAt,
            claimedAt: null,
            completedAt: null,
            incoming: item.incoming,
          });
        } else if (item.type === "claimed") {
          const entry = entries.get(item.key);
          const claimedAt = safeTimestamp(item.claimedAt);
          if (entry && entry.status !== "completed" && claimedAt != null) {
            entries.set(item.key, {
              ...entry,
              status: "claimed",
              claimedAt,
            });
          }
        } else if (item.type === "retry") {
          const entry = entries.get(item.key);
          const retriedAt = safeTimestamp(item.retriedAt);
          if (entry && entry.status === "claimed" && retriedAt != null) {
            entries.set(item.key, {
              ...entry,
              status: "admitted",
              claimedAt: null,
            });
          }
        } else if (item.type === "completed") {
          const admittedAt = safeTimestamp(item.admittedAt);
          const completedAt = safeTimestamp(item.completedAt);
          if (admittedAt == null || completedAt == null) continue;
          entries.set(item.key, {
            key: item.key,
            status: "completed",
            admittedAt,
            claimedAt: null,
            completedAt,
            outcome: safeOutcome(item.status),
            incoming: null,
          });
        }
      } catch {}
    }
    const openBytes = [...entries.values()]
      .filter((entry) => entry.status !== "completed")
      .reduce((total, entry) => total + entryBytes(entry), 0);
    if (openBytes > this.maxBytes) {
      throw new Error("transport_inbox_capacity_exceeded");
    }
    return entries;
  }
}

function entryBytes(entry) {
  return Buffer.byteLength(admittedLine(entry)) + Buffer.byteLength(
    claimedLine({ ...entry, claimedAt: Number.MAX_SAFE_INTEGER }),
  );
}

function buildCompactedSnapshot(sourceEntries, { maxBytes, cutoff }) {
  const open = [...sourceEntries.values()]
    .filter((entry) => entry.status !== "completed")
    .sort((left, right) => left.admittedAt - right.admittedAt);
  const completed = [...sourceEntries.values()]
    .filter((entry) => entry.status === "completed" && entry.completedAt >= cutoff)
    .sort((left, right) => right.completedAt - left.completedAt);
  const lines = [];
  const retained = new Map();
  let bytes = 0;
  let reservedBytes = 0;
  for (const entry of open) {
    reservedBytes += entryBytes(entry);
    if (reservedBytes > maxBytes) {
      throw new Error("transport_inbox_capacity_exceeded");
    }
    const admission = admittedLine(entry);
    lines.push(admission);
    bytes += Buffer.byteLength(admission);
    if (entry.status === "claimed") {
      const claim = claimedLine(entry);
      lines.push(claim);
      bytes += Buffer.byteLength(claim);
    }
    retained.set(entry.key, entry);
  }
  for (const entry of completed) {
    const line = completedLine(entry);
    const size = Buffer.byteLength(line);
    if (bytes + size > maxBytes) continue;
    lines.push(line);
    bytes += size;
    retained.set(entry.key, entry);
  }
  return { content: lines.join(""), entries: retained };
}

function claimedLine(entry) {
  return `${JSON.stringify({
    type: "claimed",
    key: entry.key,
    claimedAt: entry.claimedAt,
  })}\n`;
}

function admittedLine(entry) {
  return `${JSON.stringify({
    type: "admitted",
    key: entry.key,
    admittedAt: entry.admittedAt,
    incoming: entry.incoming,
  })}\n`;
}

function completedLine(entry) {
  return `${JSON.stringify({
    type: "completed",
    key: entry.key,
    admittedAt: entry.admittedAt,
    completedAt: entry.completedAt,
    status: safeOutcome(entry.outcome),
  })}\n`;
}

function safeOutcome(value) {
  return /^[a-z0-9_-]{1,64}$/i.test(String(value || ""))
    ? String(value)
    : "processed";
}

function safeTimestamp(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function cloneIncoming(incoming) {
  if (!isRecord(incoming)) throw new Error("transport_inbox_incoming_required");
  let serialized;
  try {
    serialized = JSON.stringify(incoming);
  } catch {
    throw new Error("transport_inbox_incoming_not_serializable");
  }
  const parsed = JSON.parse(serialized);
  if (!isRecord(parsed)) throw new Error("transport_inbox_incoming_required");
  return parsed;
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

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
