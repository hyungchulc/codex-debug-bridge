import { execFile } from "node:child_process";

const DEFAULT_TIMEOUT_MS = 2500;
const DEFAULT_LIMIT = 4;
const DEFAULT_CLIP = 220;
const DEFAULT_MIN_SCORE = 35;
const MEMORY_CUE_RE = /(memory|remember|prior|previous|recent|context|메모리|기억|이전|최근)/i;
const RECENT_CUE_RE = /(today|yesterday|recent|now|오늘|어제|최근|지금)/i;

export async function buildMemoryContext({
  incoming,
  replyContextText = null,
  audioTranscripts = [],
  config = {},
  execFileImpl = execFile,
} = {}) {
  if (!config.memoryContextEnabled) return null;
  const query = buildMemoryQuery({ incoming, replyContextText, audioTranscripts });
  if (!shouldRetrieveMemory({ query, replyContextText, audioTranscripts })) return null;
  const result = await runRetrieve(query, { config, execFileImpl });
  const candidates = filterRelevantCandidates(result?.candidates || [], {
    minScore: config.memoryContextMinScore || DEFAULT_MIN_SCORE,
  });
  if (!result?.ok || candidates.length === 0) return null;
  return formatMemoryRouteAdvice(result, candidates.slice(0, config.memoryContextLimit || DEFAULT_LIMIT));
}

export function buildMemoryQuery({ incoming, replyContextText = null, audioTranscripts = [] } = {}) {
  return [
    incoming?.text,
    ...audioTranscripts.map((item) => item?.text),
    replyContextText,
  ]
    .filter(Boolean)
    .join("\n")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 900);
}

export function shouldRetrieveMemory({ query, replyContextText = null, audioTranscripts = [] } = {}) {
  if (!query) return false;
  return Boolean(replyContextText || audioTranscripts.length || query.length >= 36 || MEMORY_CUE_RE.test(query));
}

export function shouldIncludeDailyMemory(query) {
  return RECENT_CUE_RE.test(String(query || ""));
}

export function isRelevantHit(hit, { minScore = DEFAULT_MIN_SCORE } = {}) {
  if (Number(hit?.score || 0) < minScore) return false;
  const reasons = Array.isArray(hit?.reasons) ? hit.reasons : [];
  return reasons.some((reason) =>
    reason === "current_authority_contract" ||
    reason.startsWith("prior_useful=") ||
    reason.startsWith("hint=") ||
    reason.startsWith("branch=") ||
    reason.startsWith("preferred_layer="),
  );
}

export function filterRelevantCandidates(candidates, options = {}) {
  return candidates.filter((hit) => isRelevantHit(hit, options));
}

async function runRetrieve(query, { config, execFileImpl }) {
  const script = config.memoryContextScript || "";
  if (!script) return null;
  const args = [
    script,
    "search",
    query,
    "--limit",
    String(config.memoryContextLimit || DEFAULT_LIMIT),
    "--clip",
    String(config.memoryContextClip || DEFAULT_CLIP),
    "--json",
  ];
  if (shouldIncludeDailyMemory(query)) args.push("--include-daily");
  return new Promise((resolve) => {
    execFileImpl(
      config.memoryContextPython || "python3",
      args,
      { timeout: Number(config.memoryContextTimeoutMs || DEFAULT_TIMEOUT_MS), maxBuffer: 512 * 1024 },
      (error, stdout) => {
        if (error) return resolve(null);
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve(null);
        }
      },
    );
  });
}

function formatMemoryRouteAdvice(payload, candidates) {
  const lines = [
    "# Local Memory Route Advice",
    "Treat these locations as starting points, not source truth. Open the canonical source before relying on it.",
    `Query: ${oneLine(payload.query || "")}`,
    `Intent: ${oneLine(payload.classification?.intent || "unknown")}`,
    "Start here:",
  ];
  for (const [index, hit] of candidates.entries()) {
    const location = `${hit.rel_path || "unknown"}${hit.line_start ? `:${hit.line_start}` : ""}`;
    const reasons = Array.isArray(hit.reasons) ? hit.reasons.slice(0, 4).join(", ") : "";
    lines.push(
      `${index + 1}. ${location}`,
      `   title: ${oneLine(hit.title || "")}`,
      `   type: ${oneLine(hit.memory_type || "unknown")}${reasons ? `; reasons: ${reasons}` : ""}`,
    );
  }
  return lines.join("\n");
}

function oneLine(value) {
  return String(value).replace(/\s+/g, " ").trim();
}
