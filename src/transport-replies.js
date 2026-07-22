export async function sendTransportReply({ reply, transportName, adapters }) {
  const adapter = adapters?.[transportName];
  if (!adapter || typeof adapter.sendText !== "function") {
    throw new Error("transport_disabled");
  }
  const route = reply?.incoming?.route;
  if (!route || route.transport !== transportName) {
    throw new Error("transport_reply_route_missing");
  }
  const sourceMessages =
    Array.isArray(reply.messages) && reply.messages.length > 0
      ? reply.messages
      : [{ text: reply.text }];
  const messages = sourceMessages.map((message) => ({
    text: typeof message === "string" ? message : message?.text,
    attachments: Array.isArray(message?.attachments) ? message.attachments : [],
  }));
  if (messages.some((message) => message.attachments.length > 0)) {
    throw new Error("transport_attachments_not_supported");
  }

  const results = [];
  for (const message of messages) {
    if (!message.text) continue;
    const result = transportName === "whatsapp"
      ? await adapter.sendText({
          phoneNumberId: route.phoneNumberId,
          to: route.to,
          text: message.text,
          replyMessageId: route.replyMessageId,
        })
      : await adapter.sendText({ route, text: message.text });
    if (Array.isArray(result)) results.push(...result);
    else results.push(result);
  }
  return results;
}
