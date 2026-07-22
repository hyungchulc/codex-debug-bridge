#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { execFileSync } from "node:child_process";

const findings = [];
const candidates = trackedAndUnignoredFiles();
for (const file of candidates) inspectFile(file, "working-tree");

if (!process.env.BRIDGE_PUBLIC_AUDIT_SKIP_PACK) {
  const pack = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], {
    encoding: "utf8",
    env: { ...process.env, BRIDGE_PUBLIC_AUDIT_SKIP_PACK: "1" },
  }));
  for (const entry of pack[0]?.files || []) inspectFile(entry.path, "npm-package");
}

if (findings.length) {
  console.error("Public release audit failed:");
  for (const finding of findings) console.error(`- ${finding}`);
  process.exitCode = 1;
} else {
  console.log(`Public release audit passed for ${candidates.length} working-tree files.`);
}

function trackedAndUnignoredFiles() {
  const output = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  return output.toString("utf8").split("\0").filter(Boolean).sort();
}

function inspectFile(file, surface) {
  const stat = lstatIfPresent(file);
  if (!stat) return;
  if (stat.isSymbolicLink()) {
    findings.push(`${surface}:${file}:symbolic link`);
    return;
  }
  if (/(?:^|\/)(?:node_modules|state|logs|attachments)(?:\/|$)/.test(file)) {
    findings.push(`${surface}:${file}:private runtime directory`);
    return;
  }
  if (/^\.env$|[.]log$|[.]sqlite(?:3)?$|[.]db$|[.]jsonl$/i.test(path.basename(file))) {
    findings.push(`${surface}:${file}:private runtime file type`);
    return;
  }
  if (!stat.isFile()) return;
  if (stat.size > 2 * 1024 * 1024) return;
  const buffer = fs.readFileSync(file);
  if (buffer.includes(0)) return;
  const text = buffer.toString("utf8");
  for (const [label, pattern] of [
    ["absolute macOS home path", /\/Users\/[A-Za-z0-9._-]+\//g],
    ["consumer email address", /\b[A-Z0-9._%+-]+@(?:gmail|icloud|outlook|hotmail|yahoo)[.]com\b/gi],
    ["international phone number", /(?<![A-Za-z0-9])\+[1-9]\d{9,14}(?!\d)/g],
    ["latitude/longitude pair", /(?<!\d)-?\d{1,2}[.]\d{4,}\s*,\s*-?\d{1,3}[.]\d{4,}(?!\d)/g],
    ["private key material", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
    ["likely live secret", /\b(?:sk-proj|sk-live|xox[baprs]|ghp|github_pat)[_-][A-Za-z0-9_-]{16,}\b|\bAIza[A-Za-z0-9_-]{30,}\b|\bAKIA[A-Z0-9]{16}\b/g],
  ]) {
    if (pattern.test(text)) findings.push(`${surface}:${file}:${label}`);
  }
}

function lstatIfPresent(file) {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}
