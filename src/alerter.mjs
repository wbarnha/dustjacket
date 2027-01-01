import { severityAtLeast } from './events.mjs';

function webhookKind(url) {
  if (!url) return 'none';
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'hooks.slack.com') return 'slack';
    if (host === 'discord.com' || host === 'discordapp.com' || host.endsWith('.discord.com')) return 'discord';
  } catch {
    return 'generic';
  }
  return 'generic';
}

function alertText(event, archive) {
  const parts = [
    `[Dustjacket · ${archive.orgName}]`,
    `${String(event.severity || 'info').toUpperCase()}:`,
    event.summary || event.type,
  ];
  if (event.ip) parts.push(`source=${event.ip}`);
  if (event.data?.recordId) parts.push(`record=${event.data.recordId}`);
  if (event.data?.channel) parts.push(`via=${event.data.channel}`);
  parts.push(`at=${event.ts}`);
  return parts.join(' ');
}

/**
 * Delivers alerts for record reads and operator tests. Payload content is
 * never included in a webhook body; only metadata and summaries travel.
 */
export class Alerter {
  constructor({ webhook, minSeverity, orgName, archiveName, timeoutMs = 7000 }) {
    this.webhook = webhook || '';
    this.kind = webhookKind(this.webhook);
    this.minSeverity = minSeverity;
    this.orgName = orgName;
    this.archiveName = archiveName;
    this.timeoutMs = timeoutMs;
    this.lastWebhook = null;
    this.pending = new Set();
  }

  get configured() {
    return Boolean(this.webhook);
  }

  shouldSend(event) {
    return this.configured && severityAtLeast(event.severity, this.minSeverity);
  }

  buildPayload(event) {
    const text = alertText(event, { orgName: this.orgName, archiveName: this.archiveName });
    if (this.kind === 'slack') return { text };
    if (this.kind === 'discord') return { content: text };
    return {
      source: 'dustjacket',
      archive: { orgName: this.orgName, archiveName: this.archiveName },
      text,
      event: {
        id: event.id,
        ts: event.ts,
        type: event.type,
        severity: event.severity,
        summary: event.summary,
        data: event.data || {},
        ip: event.ip || null,
        ua: event.ua || null,
      },
    };
  }

  async deliver(payload, { eventType = 'alert', now = Date.now() } = {}) {
    if (!this.configured) {
      return { sent: false, ok: false, error: 'DUSTJACKET_ALERT_WEBHOOK is not configured' };
    }
    let record;
    try {
      const response = await fetch(this.webhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Dustjacket-Alert/1.0' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      let snippet = '';
      try {
        snippet = (await response.text()).slice(0, 300);
      } catch {
        snippet = '';
      }
      record = {
        at: new Date(now).toISOString(),
        ok: response.ok,
        status: response.status,
        eventType,
        error: response.ok ? null : `Webhook returned HTTP ${response.status}${snippet ? `: ${snippet}` : ''}`,
      };
    } catch (error) {
      record = {
        at: new Date(now).toISOString(),
        ok: false,
        status: null,
        eventType,
        error: error?.name === 'TimeoutError' ? 'Webhook request timed out' : String(error?.message || error),
      };
    }
    this.lastWebhook = record;
    console.log(JSON.stringify({
      level: record.ok ? 'alert-delivered' : 'alert-failed',
      webhook: this.kind,
      status: record.status,
      error: record.error,
      eventType,
    }));
    return { sent: true, ...record };
  }

  /** Fire-and-forget alert for a ledger event. Returns null when filtered out. */
  notify(event) {
    if (!this.shouldSend(event)) return null;
    const promise = this.deliver(this.buildPayload(event), { eventType: event.type }).finally(() => {
      this.pending.delete(promise);
    });
    this.pending.add(promise);
    return promise;
  }

  async test() {
    const now = Date.now();
    const event = {
      id: 'test',
      ts: new Date(now).toISOString(),
      type: 'alert.test',
      severity: 'info',
      summary: 'Operator test alert from the access ledger',
      data: {},
      ip: null,
      ua: null,
    };
    return this.deliver(this.buildPayload(event), { eventType: 'alert.test', now });
  }

  async drain() {
    await Promise.allSettled([...this.pending]);
  }
}
