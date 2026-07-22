import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const AUTHORITY_FILE_NAMES = Object.freeze([
  "AGENTS.md",
  "SOUL.md",
  "USER.md",
  "SOURCE_RULES.md",
  "TOOLS.md",
  "IDENTITY.md",
  "WORKFLOW_AUTO.md",
]);

const DEFAULT_FILE_MAX_BYTES = 96 * 1024;
const DEFAULT_TOTAL_MAX_BYTES = 512 * 1024;

export function authorityFilesFromDirectory(directory, {
  fileMaxBytes = DEFAULT_FILE_MAX_BYTES,
  totalMaxBytes = DEFAULT_TOTAL_MAX_BYTES,
  requirePrivatePermissions = true,
} = {}) {
  const root = path.resolve(String(directory || ""));
  if (!directory) throw new Error("authority_directory_required");
  const rootStat = safeLstat(root, "authority_directory_unavailable");
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("authority_directory_must_be_real_directory");
  }
  if (requirePrivatePermissions && hasGroupOrOtherPermissions(rootStat.mode)) {
    throw new Error("authority_directory_permissions_must_be_0700");
  }
  const unexpectedEntries = fs.readdirSync(root).filter((name) => !AUTHORITY_FILE_NAMES.includes(name));
  if (unexpectedEntries.length) throw new Error("authority_directory_contains_unexpected_entries");

  let totalBytes = 0;
  const files = AUTHORITY_FILE_NAMES.map((title) => {
    const filePath = path.join(root, title);
    const stat = safeLstat(filePath, `authority_file_missing:${title}`);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`authority_file_must_be_regular:${title}`);
    }
    if (requirePrivatePermissions && hasGroupOrOtherPermissions(stat.mode)) {
      throw new Error(`authority_file_permissions_must_be_0600:${title}`);
    }
    if (stat.size <= 0) throw new Error(`authority_file_empty:${title}`);
    if (stat.size > fileMaxBytes) throw new Error(`authority_file_too_large:${title}`);
    const body = fs.readFileSync(filePath, "utf8");
    if (/\{\{[A-Z0-9_]+\}\}/.test(body)) {
      throw new Error(`authority_file_contains_unresolved_placeholder:${title}`);
    }
    if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:sk-proj|sk-live|xox[baprs]|ghp|github_pat)[_-][A-Za-z0-9_-]{16,}\b|\bAIza[A-Za-z0-9_-]{30,}\b|\bAKIA[A-Z0-9]{16}\b/.test(body)) {
      throw new Error(`authority_file_contains_likely_secret:${title}`);
    }
    totalBytes += stat.size;
    if (totalBytes > totalMaxBytes) throw new Error("authority_files_total_too_large");
    return { title, path: filePath };
  });

  return files;
}

export function validateAuthorityDirectory(directory, options = {}) {
  const files = authorityFilesFromDirectory(directory, options);
  return {
    ok: true,
    directory: path.resolve(directory),
    files: files.map(({ title, path: filePath }) => ({
      title,
      path: filePath,
      bytes: fs.lstatSync(filePath).size,
      sha256: crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex"),
    })),
  };
}

function safeLstat(target, code) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    const wrapped = new Error(code);
    wrapped.cause = error;
    throw wrapped;
  }
}

function hasGroupOrOtherPermissions(mode) {
  return (mode & 0o077) !== 0;
}
