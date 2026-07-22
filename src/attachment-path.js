import fs from "node:fs";
import path from "node:path";

export function buildIncomingAttachmentPath({ root, guid, transferName }) {
  const safeGuid = sanitizeAttachmentPathSegment(guid, "attachment-guid");
  const safeName = sanitizeAttachmentPathSegment(
    transferName || `${guid}.bin`,
    "attachment.bin",
  );
  return {
    safeGuid,
    safeName,
    outputPath: path.join(root, safeGuid, safeName),
  };
}

export function sanitizeAttachmentPathSegment(value, fallback) {
  const sanitized = String(value)
    .replace(/[\u0000-\u001f\u007f/:\\]/g, "_")
    .slice(0, 180);
  return !sanitized || sanitized === "." || sanitized === ".."
    ? fallback
    : sanitized;
}

export function resolveExistingAttachmentPath({ root, filePath, maxBytes }) {
  const resolvedRoot = path.resolve(String(root || ""));
  const rootStat = fs.lstatSync(resolvedRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("attachment_root_must_be_real_directory");
  }
  const realRoot = fs.realpathSync(resolvedRoot);
  const candidate = path.resolve(String(filePath || ""));
  if (!isPathInside(resolvedRoot, candidate)) {
    throw new Error("attachment_path_outside_private_root");
  }
  const candidateStat = fs.lstatSync(candidate);
  if (!candidateStat.isFile() || candidateStat.isSymbolicLink()) {
    throw new Error("attachment_path_must_be_regular_file");
  }
  const realCandidate = fs.realpathSync(candidate);
  if (!isPathInside(realRoot, realCandidate)) {
    throw new Error("attachment_path_outside_private_root");
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error("attachment_max_bytes_invalid");
  }
  if (candidateStat.size > maxBytes) {
    throw new Error(`attachment_path_exceeds_limit:${maxBytes}`);
  }
  return realCandidate;
}

export function resolveExistingAttachmentPathFromRoots({
  roots,
  filePath,
  maxBytes,
}) {
  const candidate = path.resolve(String(filePath || ""));
  for (const root of roots || []) {
    const resolvedRoot = path.resolve(String(root || ""));
    if (!isPathInside(resolvedRoot, candidate)) continue;
    return resolveExistingAttachmentPath({ root: resolvedRoot, filePath: candidate, maxBytes });
  }
  throw new Error("attachment_path_outside_allowed_roots");
}

function isPathInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return Boolean(relative) &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative);
}
