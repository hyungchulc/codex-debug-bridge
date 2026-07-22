import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export function ensurePrivateDirectory(target) {
  const resolved = path.resolve(target);
  const stat = lstatIfPresent(resolved);
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
    throw new Error(`private_directory_must_be_real:${resolved}`);
  }
  if (!stat) fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  fs.chmodSync(resolved, 0o700);
  return resolved;
}

export function ensurePrivateFileIfPresent(target) {
  const resolved = path.resolve(target);
  const stat = lstatIfPresent(resolved);
  if (!stat) return resolved;
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`private_file_must_be_real:${resolved}`);
  }
  fs.chmodSync(resolved, 0o600);
  return resolved;
}

export function appendPrivateFile(target, content) {
  const resolved = path.resolve(target);
  const directory = ensurePrivateDirectory(path.dirname(resolved));
  const existed = Boolean(lstatIfPresent(resolved));
  ensurePrivateFileIfPresent(resolved);
  const descriptor = fs.openSync(
    resolved,
    fs.constants.O_WRONLY |
      fs.constants.O_APPEND |
      fs.constants.O_CREAT |
      fs.constants.O_NOFOLLOW,
    0o600,
  );
  try {
    fs.fchmodSync(descriptor, 0o600);
    fs.writeFileSync(descriptor, content);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  if (!existed) fsyncDirectory(directory);
}

export function writePrivateFileAtomic(target, content) {
  const resolved = path.resolve(target);
  const directory = ensurePrivateDirectory(path.dirname(resolved));
  ensurePrivateFileIfPresent(resolved);
  const temporaryPath = path.join(
    directory,
    `.${path.basename(resolved)}.${process.pid}.${randomUUID()}.tmp`,
  );
  const descriptor = fs.openSync(
    temporaryPath,
    fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      fs.constants.O_NOFOLLOW,
    0o600,
  );
  try {
    fs.writeFileSync(descriptor, content);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  try {
    fs.renameSync(temporaryPath, resolved);
    fsyncDirectory(directory);
  } catch (error) {
    try {
      fs.unlinkSync(temporaryPath);
    } catch {}
    throw error;
  }
}

function fsyncDirectory(directory) {
  let descriptor;
  try {
    descriptor = fs.openSync(directory, fs.constants.O_RDONLY);
    fs.fsyncSync(descriptor);
  } catch {
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

export function secureRuntimeState(config) {
  for (const directory of [
    config.dataDir,
    config.stateDir,
    config.logDir,
    config.attachmentDir,
    config.richLinkAssetDir,
  ]) {
    ensurePrivateDirectory(directory);
  }
  for (const file of [
    config.bridgeAuthTokenFile,
    config.messageIndexPath,
    config.incomingJobLogPath,
    config.transportInboxPath,
    config.pendingReplyPath,
    config.audioTranscriptCachePath,
    config.threadRelayStatePath,
    config.codexReadyStatePath,
    config.codexDesiredStatePath,
  ].filter(Boolean)) {
    ensurePrivateFileIfPresent(file);
  }
}

function lstatIfPresent(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}
