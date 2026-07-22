export function isBlueBubblesRouteAllowed(
  incoming,
  { allowedChatGuids, allowedHandles } = {},
) {
  const chats = normalizeSet(allowedChatGuids);
  const handles = normalizeSet(allowedHandles);
  if (chats.size === 0 || handles.size === 0) return false;
  return chats.has(String(incoming?.chatGuid || "")) &&
    handles.has(String(incoming?.handle || ""));
}

export function isBlueBubblesDestinationAllowed(
  destination,
  { allowedChatGuids, allowedHandles } = {},
) {
  const chats = normalizeSet(allowedChatGuids);
  const handles = normalizeSet(allowedHandles);
  if (chats.size !== 1 || handles.size !== 1) return false;
  const chatGuid = String(destination?.chatGuid || "");
  const address = String(destination?.address || destination?.handle || "");
  if (!chatGuid || !chats.has(chatGuid)) return false;
  if (address && !handles.has(address)) return false;
  return true;
}

function normalizeSet(value) {
  if (value instanceof Set) return new Set([...value].map(String));
  if (Array.isArray(value)) return new Set(value.map(String));
  return new Set();
}
