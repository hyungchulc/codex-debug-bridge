import assert from "node:assert/strict";
import test from "node:test";
import {
  isBlueBubblesDestinationAllowed,
  isBlueBubblesRouteAllowed,
} from "../src/bluebubbles-route.js";

test("rechecks a persisted BlueBubbles reply against the current route allowlists", () => {
  const stored = {
    transport: "bluebubbles",
    chatGuid: "old-chat",
    handle: "old-owner",
  };
  assert.equal(
    isBlueBubblesRouteAllowed(stored, {
      allowedChatGuids: new Set(["old-chat"]),
      allowedHandles: new Set(["old-owner"]),
    }),
    true,
  );
  assert.equal(
    isBlueBubblesRouteAllowed(stored, {
      allowedChatGuids: new Set(["new-chat"]),
      allowedHandles: new Set(["old-owner"]),
    }),
    false,
  );
  assert.equal(
    isBlueBubblesRouteAllowed(stored, {
      allowedChatGuids: new Set(["old-chat"]),
      allowedHandles: new Set(["new-owner"]),
    }),
    false,
  );
  assert.equal(
    isBlueBubblesRouteAllowed(stored, {
      allowedChatGuids: new Set(),
      allowedHandles: new Set(),
    }),
    false,
  );
});

test("operator destinations cannot leave the one configured chat or owner", () => {
  const allowlists = {
    allowedChatGuids: new Set(["allowed-chat"]),
    allowedHandles: new Set(["allowed-owner"]),
  };
  assert.equal(
    isBlueBubblesDestinationAllowed({ chatGuid: "allowed-chat" }, allowlists),
    true,
  );
  assert.equal(
    isBlueBubblesDestinationAllowed({ address: "allowed-owner" }, allowlists),
    false,
  );
  assert.equal(
    isBlueBubblesDestinationAllowed(
      { chatGuid: "allowed-chat", address: "allowed-owner" },
      allowlists,
    ),
    true,
  );
  assert.equal(
    isBlueBubblesDestinationAllowed({ chatGuid: "other-chat" }, allowlists),
    false,
  );
  assert.equal(
    isBlueBubblesDestinationAllowed(
      { chatGuid: "allowed-chat", address: "other-owner" },
      allowlists,
    ),
    false,
  );
  assert.equal(
    isBlueBubblesDestinationAllowed({ chatGuid: "allowed-chat" }, {
      allowedChatGuids: new Set(["allowed-chat", "other-chat"]),
      allowedHandles: new Set(["allowed-owner"]),
    }),
    false,
  );
});
