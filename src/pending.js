import fs from "node:fs";
import path from "node:path";
import { writePrivateFileAtomic } from "./private-files.js";

const SCHEMA = "codex-debug-bridge-pending-v1";
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const MAX_REPLIES = 1000;

export class PendingReplyStore {
  constructor({ filePath, maxBytes = DEFAULT_MAX_BYTES } = {}) {
    if (!filePath) throw new Error("pending_reply_path_required");
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new Error("pending_reply_max_bytes_invalid");
    }
    this.filePath = path.resolve(filePath);
    this.maxBytes = maxBytes;
    this.replies = this.load();
  }

  add(reply) {
    const stored = cloneReply(reply);
    const next = new Map(this.replies);
    next.set(stored.id, stored);
    this.persist(next);
    this.replies = next;
    return stored;
  }

  list() {
    return [...this.replies.values()];
  }

  get(id) {
    return this.replies.get(String(id || "")) || null;
  }

  latest() {
    return this.list().at(-1) || null;
  }

  remove(id) {
    const key = String(id || "");
    if (!this.replies.has(key)) return false;
    const next = new Map(this.replies);
    next.delete(key);
    this.persist(next);
    this.replies = next;
    return true;
  }

  persist(replies) {
    if (replies.size > MAX_REPLIES) {
      throw new Error("pending_reply_capacity_exceeded");
    }
    const content = `${JSON.stringify({
      schema: SCHEMA,
      replies: [...replies.values()],
    })}\n`;
    if (Buffer.byteLength(content) > this.maxBytes) {
      throw new Error("pending_reply_capacity_exceeded");
    }
    writePrivateFileAtomic(this.filePath, content);
  }

  load() {
    let stat;
    try {
      stat = fs.lstatSync(this.filePath);
    } catch (error) {
      if (error?.code === "ENOENT") return new Map();
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error("pending_reply_must_be_regular_file");
    }
    if (stat.size > this.maxBytes) {
      throw new Error("pending_reply_file_too_large");
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    } catch {
      throw new Error("pending_reply_file_invalid");
    }
    if (parsed?.schema !== SCHEMA || !Array.isArray(parsed.replies)) {
      throw new Error("pending_reply_file_invalid");
    }
    if (parsed.replies.length > MAX_REPLIES) {
      throw new Error("pending_reply_capacity_exceeded");
    }
    const replies = new Map();
    for (const reply of parsed.replies) {
      const stored = cloneReply(reply);
      if (replies.has(stored.id)) throw new Error("pending_reply_file_invalid");
      replies.set(stored.id, stored);
    }
    return replies;
  }
}

function cloneReply(reply) {
  if (!reply || typeof reply !== "object" || Array.isArray(reply)) {
    throw new Error("pending_reply_required");
  }
  const id = String(reply.id || "").trim();
  if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id)) {
    throw new Error("pending_reply_id_invalid");
  }
  let serialized;
  try {
    serialized = JSON.stringify({ ...reply, id });
  } catch {
    throw new Error("pending_reply_not_serializable");
  }
  const parsed = JSON.parse(serialized);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("pending_reply_required");
  }
  return parsed;
}
