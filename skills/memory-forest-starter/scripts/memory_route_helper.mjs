#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const LAYERS = ["01 xltm", "02 ltm", "03 mtm", "04 stm", "05 daily"];
const MAX_FILES_DEFAULT = 500;
const MAX_TOTAL_BYTES_DEFAULT = 2 * 1024 * 1024;

try {
  const options = parseArgs(process.argv.slice(2));
  const request = JSON.parse(await readStdin(64 * 1024));
  if (request?.schema !== "codex-debug-bridge-helper-request-v1") {
    throw new Error("invalid_memory_helper_request");
  }
  const root = validateRoot(options.root);
  const query = String(request.query || "").trim().slice(0, 2000);
  const scan = scanForest(root, {
    query,
    maxFiles: options.maxFiles,
    maxTotalBytes: options.maxTotalBytes,
    limit: options.limit,
  });
  const observedAt = new Date();
  process.stdout.write(`${JSON.stringify({
    schema: "codex-debug-bridge-helper-result-v1",
    ok: true,
    section: {
      id: "memory",
      title: "Memory route advice",
      text: formatCandidates(scan.candidates),
    },
    observedAt: observedAt.toISOString(),
    expiresAt: new Date(observedAt.getTime() + 5 * 60_000).toISOString(),
    source: "private Memory Forest bounded route scan",
    scope: `${scan.filesRead} Markdown files, ${scan.bytesRead} bytes, canonical layers only`,
    confidence: scan.candidates[0]?.score > 0 ? "lexical route match" : "root fallback only",
  })}\n`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

function parseArgs(args) {
  const result = {
    root: "",
    limit: 4,
    maxFiles: MAX_FILES_DEFAULT,
    maxTotalBytes: MAX_TOTAL_BYTES_DEFAULT,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--root") result.root = requiredOptionValue(args, ++index, arg);
    else if (arg === "--limit") result.limit = positiveInteger(requiredOptionValue(args, ++index, arg), arg, 20);
    else if (arg === "--max-files") result.maxFiles = positiveInteger(requiredOptionValue(args, ++index, arg), arg, 5000);
    else if (arg === "--max-bytes") result.maxTotalBytes = positiveInteger(requiredOptionValue(args, ++index, arg), arg, 16 * 1024 * 1024);
    else if (arg === "--help") {
      console.log("Usage: memory_route_helper.mjs --root DIR [--limit N] [--max-files N] [--max-bytes N]");
      process.exit(0);
    } else throw new Error(`unknown_argument:${arg}`);
  }
  if (!result.root) throw new Error("--root_value_required");
  return result;
}

function validateRoot(value) {
  const root = path.resolve(value);
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("memory_root_must_be_real_directory");
  return root;
}

function scanForest(root, { query, maxFiles, maxTotalBytes, limit }) {
  const tokens = tokenize(query);
  const candidates = [];
  let filesRead = 0;
  let bytesRead = 0;
  const roots = [path.join(root, "INDEX.md"), ...LAYERS.map((layer) => path.join(root, layer))];
  for (const target of roots) {
    for (const file of markdownFiles(target)) {
      if (filesRead >= maxFiles) break;
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) continue;
      if (bytesRead + stat.size > maxTotalBytes) break;
      const body = fs.readFileSync(file, "utf8");
      filesRead += 1;
      bytesRead += stat.size;
      const relativePath = path.relative(root, file);
      const title = firstHeading(body) || path.basename(file, ".md");
      const score = scoreCandidate({ tokens, relativePath, title, body });
      if (score > 0 || relativePath === "INDEX.md") {
        candidates.push({ relativePath, title, score });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.relativePath.localeCompare(b.relativePath));
  return { filesRead, bytesRead, candidates: candidates.slice(0, limit) };
}

function* markdownFiles(target) {
  if (!fs.existsSync(target)) return;
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) return;
  if (stat.isFile()) {
    if (target.endsWith(".md")) yield target;
    return;
  }
  if (!stat.isDirectory()) return;
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const child = path.join(target, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) yield* markdownFiles(child);
    else if (entry.isFile() && entry.name.endsWith(".md")) yield child;
  }
}

function scoreCandidate({ tokens, relativePath, title, body }) {
  if (!tokens.length) return relativePath === "INDEX.md" ? 1 : 0;
  const route = `${relativePath} ${title}`.toLocaleLowerCase();
  const content = body.toLocaleLowerCase();
  return tokens.reduce((score, token) => {
    if (route.includes(token)) score += 5;
    if (content.includes(token)) score += 1;
    return score;
  }, 0);
}

function formatCandidates(candidates) {
  if (!candidates.length) return "No matching route was found in the bounded scan.";
  return [
    "Treat these paths as route candidates, not source truth. Open the selected file before relying on it.",
    ...candidates.map((item, index) => `${index + 1}. ${item.relativePath} | ${item.title} | score ${item.score}`),
  ].join("\n");
}

function tokenize(value) {
  return [...new Set(String(value || "").toLocaleLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]+/gu) || [])]
    .filter((token) => token.length >= 2)
    .slice(0, 24);
}

function firstHeading(value) {
  return String(value).match(/^#\s+(.+)$/m)?.[1]?.trim() || "";
}

function readStdin(maxBytes) {
  return new Promise((resolve, reject) => {
    let body = Buffer.alloc(0);
    let finished = false;
    process.stdin.on("data", (chunk) => {
      if (finished) return;
      body = Buffer.concat([body, chunk]);
      if (body.length > maxBytes) {
        finished = true;
        process.stdin.pause();
        reject(new Error("memory_helper_request_too_large"));
      }
    });
    process.stdin.on("end", () => {
      if (!finished) resolve(body.toString("utf8"));
    });
    process.stdin.on("error", (error) => {
      if (!finished) reject(error);
    });
  });
}

function requiredOptionValue(args, index, option) {
  const value = args[index];
  if (!value || value.startsWith("--")) throw new Error(`${option}_value_required`);
  return value;
}

function positiveInteger(value, option, maximum) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0 || number > maximum) {
    throw new Error(`${option}_must_be_positive_integer_at_most_${maximum}`);
  }
  return number;
}
