#!/usr/bin/env node
let body = "";
for await (const chunk of process.stdin) body += chunk;
JSON.parse(body || "{}");

console.log(JSON.stringify({
  schema: "codex-debug-bridge-helper-result-v1",
  ok: true,
  section: {
    id: "example",
    title: "Example helper",
    text: "Replace this fixture with a local data adapter.",
  },
  observedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  source: "local fixture",
  scope: "no private data",
  confidence: "fixture only",
}));
