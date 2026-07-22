import {
  isBlueBubblesDestinationAllowed,
} from "./bluebubbles-route.js";
import { resolveExistingAttachmentPath } from "./attachment-path.js";

export function validateGeneratedRichLinkSend({
  enabled = true,
  destination,
  payload,
  allowedChatGuids,
  allowedHandles,
  assetRoot,
  maxBytes,
}) {
  if (!enabled) throw new Error("transport_disabled");
  if (
    !isBlueBubblesDestinationAllowed(destination, {
      allowedChatGuids,
      allowedHandles,
    })
  ) {
    throw new Error("bluebubbles_route_not_allowed");
  }

  const attachmentFilePath = payload?.attachmentFilePath
    ? resolveExistingAttachmentPath({
        root: assetRoot,
        filePath: payload.attachmentFilePath,
        maxBytes,
      })
    : null;
  return {
    ...(payload || {}),
    attachmentFilePath,
  };
}
