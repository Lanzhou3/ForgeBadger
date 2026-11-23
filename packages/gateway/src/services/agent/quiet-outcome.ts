/**
 * The "nothing to send" outcome of a background run (always-on outbox rule:
 * start quiet). A run that has nothing worth the owner's attention answers
 * NO_UPDATE_MARKER; such a reply, an empty one, or a verbatim repeat of the
 * previous report completes without a notification.
 */
export const NO_UPDATE_MARKER = "[NO_UPDATE]";

function normalize(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

export function shouldNotifyReport(content: string, previous: { content: string } | undefined): boolean {
  const current = normalize(content);
  if (!current || current.startsWith(NO_UPDATE_MARKER)) return false;
  return !previous || normalize(previous.content) !== current;
}
