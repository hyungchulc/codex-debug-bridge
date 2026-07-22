import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMemoryContext,
  buildMemoryQuery,
  filterRelevantCandidates,
  shouldIncludeDailyMemory,
  shouldRetrieveMemory,
} from "../src/memory-context.js";

test("uses generic memory cues and substantial messages", () => {
  assert.equal(shouldRetrieveMemory({ query: "ok" }), false);
  assert.equal(shouldRetrieveMemory({ query: "remember the previous setup" }), true);
  assert.equal(shouldRetrieveMemory({ query: "메모리에서 이전 설정을 찾아줘" }), true);
  assert.equal(shouldRetrieveMemory({ query: "This is a sufficiently substantial request that needs context." }), true);
});

test("builds a bounded query without transport identifiers", () => {
  assert.equal(
    buildMemoryQuery({
      incoming: { text: "why did it fail", handle: "private@example.test", chatGuid: "private-chat" },
      replyContextText: "target says previous setup",
    }),
    "why did it fail target says previous setup",
  );
});

test("formats route metadata without injecting raw memory body text", async () => {
  const text = await buildMemoryContext({
    incoming: { text: "remember the previous setup" },
    config: {
      memoryContextEnabled: true,
      memoryContextScript: "/example/memory-retrieve",
    },
    execFileImpl(_python, _args, _options, callback) {
      callback(null, JSON.stringify({
        ok: true,
        query: "remember the previous setup",
        classification: { intent: "memory_routing" },
        candidates: [{
          rel_path: "memory/procedure.md",
          line_start: 12,
          title: "Setup procedure",
          score: 48,
          memory_type: "procedural",
          reasons: ["preferred_layer=procedure", "branch=setup"],
          text: "PRIVATE BODY MUST NOT BE INJECTED",
        }],
      }));
    },
  });
  assert.match(text, /^# Local Memory Route Advice/);
  assert.match(text, /memory\/procedure\.md:12/);
  assert.doesNotMatch(text, /PRIVATE BODY/);
});

test("filters low-signal hits and includes daily only for recent cues", () => {
  assert.deepEqual(filterRelevantCandidates([
    { score: 50, reasons: [] },
    { score: 45, reasons: ["branch=setup"] },
  ]), [{ score: 45, reasons: ["branch=setup"] }]);
  assert.equal(shouldIncludeDailyMemory("what happened today"), true);
  assert.equal(shouldIncludeDailyMemory("general memory method"), false);
});
