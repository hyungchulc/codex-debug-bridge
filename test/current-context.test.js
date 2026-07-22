import assert from "node:assert/strict";
import test from "node:test";
import { buildCurrentContext, formatCurrentContext } from "../src/current-context.js";

test("builds generic time context without a location implementation in core", async () => {
  const context = await buildCurrentContext({
    now: new Date("2026-05-19T17:42:10.000Z"),
    config: { currentContextTimeZone: "Asia/Tokyo" },
  });
  assert.equal(context.time.timeZone, "Asia/Tokyo");
  assert.match(context.time.local, /2026-05-20T02:42:10 Asia\/Tokyo/);
  const text = formatCurrentContext(context);
  assert.match(text, /^# Current Context/);
  assert.match(text, /Location context: not provided by the bridge core/);
  assert.doesNotMatch(text, /latitude|longitude|FindMy/i);
});

test("keeps the timezone unknown when neither config nor runtime can provide it", async () => {
  const original = Intl.DateTimeFormat;
  Intl.DateTimeFormat = function DateTimeFormatShim(...args) {
    if (args.length === 0) return { resolvedOptions: () => ({}) };
    return new original(...args);
  };
  try {
    const context = await buildCurrentContext({
      now: new Date("2026-05-19T17:42:10.000Z"),
      config: {},
    });
    assert.equal(context.time.timeZone, null);
    assert.match(formatCurrentContext(context), /User timezone: unknown/);
  } finally {
    Intl.DateTimeFormat = original;
  }
});
