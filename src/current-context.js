export async function buildCurrentContext({ now = null, config = {} } = {}) {
  const timeNow = now || new Date();
  const timeZone = config.currentContextTimeZone || systemTimeZone();
  return {
    time: {
      iso: timeNow.toISOString(),
      timeZone,
      local: formatLocalTime(timeNow, timeZone),
    },
  };
}

export function formatCurrentContext(currentContext) {
  if (!currentContext) return null;
  const time = currentContext.time || {};
  return [
    "# Current Context",
    `Current time: ${time.local || time.iso || "unknown"}`,
    `Current time ISO: ${time.iso || "unknown"}`,
    `User timezone: ${time.timeZone || "unknown"}`,
    "Location context: not provided by the bridge core; use an explicitly configured helper.",
  ].join("\n");
}

function systemTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

function formatLocalTime(date, timeZone) {
  if (!timeZone) return date.toISOString();
  try {
    const formatter = new Intl.DateTimeFormat("sv-SE", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    const parts = Object.fromEntries(
      formatter.formatToParts(date).map((part) => [part.type, part.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second} ${timeZone}`;
  } catch {
    return date.toISOString();
  }
}
