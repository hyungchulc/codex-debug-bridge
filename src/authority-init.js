import fs from "node:fs";
import path from "node:path";
import { AUTHORITY_FILE_NAMES, validateAuthorityDirectory } from "./authority-files.js";

export const DEFAULT_AUTHORITY_ANSWERS = Object.freeze({
  assistantName: "Local Assistant",
  userName: "User",
  language: "English",
  tone: "concise, direct, and evidence-backed",
  timezone: "unknown until verified",
  workspaceScope: "the user-owned local workspace",
  reversibleChanges: "bounded, reversible local changes inside the configured workspace",
  changeMode: "review changes before external side effects",
  optionalHelpers: "mail, calendar, location, reminders, contacts, local documents, transcription",
  freshFacts: "mutable facts that affect decisions, permissions, timing, cost, safety, or delivery",
  completionProof: "the directly observed saved, rendered, delivered, or tested result for the requested outcome",
});

export function preflightAuthorityOutput(outputDirectory, { force = false } = {}) {
  const output = path.resolve(requiredText(outputDirectory, "output_directory_required"));
  if (!fs.existsSync(output)) return { output, conflicts: [] };

  const stat = fs.lstatSync(output);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error("authority_output_must_be_real_directory");
  }
  const entries = fs.readdirSync(output);
  const unexpected = entries.filter((name) => !AUTHORITY_FILE_NAMES.includes(name));
  if (unexpected.length) throw new Error("authority_output_contains_unexpected_entries");
  const entrySet = new Set(entries);
  const conflicts = AUTHORITY_FILE_NAMES.filter((name) => entrySet.has(name));
  if (conflicts.length && !force) throw new Error("authority_files_already_exist");
  for (const name of conflicts) {
    const fileStat = fs.lstatSync(path.join(output, name));
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
      throw new Error(`authority_output_file_must_be_regular:${name}`);
    }
  }
  return { output, conflicts };
}

export function initializeAuthorityDirectory({
  outputDirectory,
  templateDirectory,
  answers = {},
  force = false,
} = {}) {
  const { output, conflicts } = preflightAuthorityOutput(outputDirectory, { force });
  const templates = path.resolve(requiredText(templateDirectory, "template_directory_required"));
  const values = { ...DEFAULT_AUTHORITY_ANSWERS, ...normalizeAnswers(answers) };
  const renderedBodies = new Map();
  for (const name of AUTHORITY_FILE_NAMES) {
    const templatePath = path.join(templates, name);
    const templateStat = fs.lstatSync(templatePath);
    if (!templateStat.isFile() || templateStat.isSymbolicLink()) {
      throw new Error(`authority_template_invalid:${name}`);
    }
    renderedBodies.set(name, ensureTrailingNewline(
      renderTemplate(fs.readFileSync(templatePath, "utf8"), values),
    ));
  }

  if (!fs.existsSync(output)) {
    fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  }
  fs.chmodSync(output, 0o700);

  const replaceNames = new Set(force ? conflicts : []);
  for (const name of AUTHORITY_FILE_NAMES) {
    const target = path.join(output, name);
    writeAuthorityFileSafely(target, renderedBodies.get(name), {
      replace: replaceNames.has(name),
    });
  }
  return validateAuthorityDirectory(output);
}

export function normalizeAnswers(value = {}) {
  const result = {};
  for (const key of Object.keys(DEFAULT_AUTHORITY_ANSWERS)) {
    if (value[key] == null) continue;
    const text = String(value[key]).trim();
    if (text) result[key] = text;
  }
  return result;
}

function renderTemplate(template, values) {
  return String(template).replace(/\{\{([A-Z0-9_]+)\}\}/g, (_match, token) => {
    const key = token.toLowerCase().replace(/_([a-z])/g, (_all, letter) => letter.toUpperCase());
    if (!(key in values)) throw new Error(`unknown_authority_template_token:${token}`);
    return values[key];
  });
}

function ensureTrailingNewline(value) {
  return `${String(value).trim()}\n`;
}

function requiredText(value, code) {
  const text = String(value || "").trim();
  if (!text) throw new Error(code);
  return text;
}

function writeAuthorityFileSafely(target, body, { replace = false } = {}) {
  const { O_CLOEXEC, O_CREAT, O_EXCL, O_NOFOLLOW, O_TRUNC, O_WRONLY } = fs.constants;
  const flags = replace
    ? O_WRONLY | O_TRUNC | O_NOFOLLOW | O_CLOEXEC
    : O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC;
  const descriptor = fs.openSync(target, flags, 0o600);
  try {
    fs.fchmodSync(descriptor, 0o600);
    fs.writeFileSync(descriptor, body, { encoding: "utf8" });
  } finally {
    fs.closeSync(descriptor);
  }
}
