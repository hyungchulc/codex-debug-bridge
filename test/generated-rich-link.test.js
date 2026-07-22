import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { validateGeneratedRichLinkSend } from "../src/generated-rich-link.js";

test("generated rich-link sends recheck the exact route and private asset root", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-rich-link-guard-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const assetRoot = path.join(parent, "rich-link-assets");
  fs.mkdirSync(assetRoot, { mode: 0o700 });
  const asset = path.join(assetRoot, "preview.png");
  const outside = path.join(parent, "outside.png");
  fs.writeFileSync(asset, "png", { mode: 0o600 });
  fs.writeFileSync(outside, "private", { mode: 0o600 });
  const base = {
    enabled: true,
    destination: { chatGuid: "fixture-chat", address: "fixture-owner" },
    payload: { payloadData: "fixture", attachmentFilePath: asset },
    allowedChatGuids: new Set(["fixture-chat"]),
    allowedHandles: new Set(["fixture-owner"]),
    assetRoot,
    maxBytes: 1024,
  };

  assert.equal(
    validateGeneratedRichLinkSend(base).attachmentFilePath,
    fs.realpathSync(asset),
  );
  assert.throws(
    () => validateGeneratedRichLinkSend({
      ...base,
      destination: { chatGuid: "other-chat", address: "fixture-owner" },
    }),
    /bluebubbles_route_not_allowed/,
  );
  assert.throws(
    () => validateGeneratedRichLinkSend({
      ...base,
      payload: { ...base.payload, attachmentFilePath: outside },
    }),
    /attachment_path_outside_private_root/,
  );
});
