#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import {
  DEFAULT_AUTHORITY_ANSWERS,
  initializeAuthorityDirectory,
  preflightAuthorityOutput,
} from "../src/authority-init.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }
  const outputDirectory = path.resolve(options.output || path.join(process.cwd(), ".bridge-authority"));
  preflightAuthorityOutput(outputDirectory, { force: options.force });
  const answers = options.answers
    ? readAnswers(options.answers)
    : await collectInteractiveAnswers();

  const result = initializeAuthorityDirectory({
    outputDirectory,
    templateDirectory: path.join(root, "templates", "authority"),
    answers,
    force: options.force,
  });

  console.log(`Created and validated ${result.files.length} authority files in ${result.directory}`);
  console.log(`BRIDGE_AUTHORITY_DIR=${JSON.stringify(result.directory)}`);
}

function parseArgs(args) {
  const result = { force: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--force") result.force = true;
    else if (arg === "--output") result.output = requiredOptionValue(args, ++index, arg);
    else if (arg === "--answers") result.answers = requiredOptionValue(args, ++index, arg);
    else if (arg === "--help" || arg === "-h") result.help = true;
    else throw new Error(`unknown_argument:${arg}`);
  }
  return result;
}

function readAnswers(value) {
  const source = String(value || "").trim();
  if (!source) throw new Error("answers_value_required");
  const target = path.resolve(source);
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch (error) {
    if (error?.code === "ENOENT") throw new Error("answers_file_unavailable");
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error("answers_file_must_be_regular");
  }
  if ((stat.mode & 0o077) !== 0) throw new Error("answers_file_permissions_must_be_0600");
  if (stat.size > 64 * 1024) throw new Error("answers_file_too_large");
  const text = fs.readFileSync(target, "utf8");
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("answers_must_be_json_object");
  }
  return parsed;
}

async function collectInteractiveAnswers() {
  if (!process.stdin.isTTY) {
    throw new Error("Interactive input is unavailable. Pass --answers with a private JSON file.");
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answers = {};
    for (const [key, label] of [
      ["assistantName", "Assistant name"],
      ["userName", "User name"],
      ["language", "Default reply language"],
      ["tone", "Reply tone"],
      ["timezone", "Timezone rule"],
      ["workspaceScope", "Workspace scope"],
      ["reversibleChanges", "Pre-authorized reversible changes"],
      ["changeMode", "Actions requiring confirmation"],
      ["optionalHelpers", "Optional helpers"],
      ["freshFacts", "Facts that always require fresh verification"],
      ["completionProof", "Required completion proof"],
    ]) {
      const fallback = DEFAULT_AUTHORITY_ANSWERS[key];
      answers[key] = (await rl.question(`${label} [${fallback}]: `)).trim() || fallback;
    }
    return answers;
  } finally {
    rl.close();
  }
}

function requiredOptionValue(args, index, option) {
  const value = args[index];
  if (!value || value.startsWith("--")) throw new Error(`${option}_value_required`);
  return value;
}

function printUsage() {
  console.log("Usage: node scripts/init-authority.js [--output DIR] [--answers FILE] [--force]");
  console.log("Answer keys: assistantName, userName, language, tone, timezone, workspaceScope,");
  console.log("  reversibleChanges, changeMode, optionalHelpers, freshFacts, completionProof");
  console.log("Example: examples/authority/answers.example.json");
}
