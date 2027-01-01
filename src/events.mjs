export const SEVERITY_RANK = Object.freeze({
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
});

export const severityAtLeast = (severity, minimum) =>
  (SEVERITY_RANK[severity] ?? 0) >= (SEVERITY_RANK[minimum] ?? 0);

/** Human-readable summaries never include record content. */
export function summarizeEvent(type, data = {}) {
  switch (type) {
    case 'archive.listed':
      return `Archive index viewed (${Number(data.count) || 0} record(s), ${data.channel || 'unknown'} channel)`;
    case 'record.read': {
      const channel = data.channel || 'unknown';
      const filename = data.filename ? ` [${data.filename}]` : '';
      return `Record "${data.title || data.recordId || 'unknown'}" retrieved via ${channel}${filename}`;
    }
    case 'alert.test':
      return 'Operator test alert from the access ledger';
    default:
      return String(type || 'event')
        .replace(/[._-]+/g, ' ')
        .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
}
