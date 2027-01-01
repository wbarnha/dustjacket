import fs from 'node:fs';
import path from 'node:path';
import { randomHex } from './crypto.mjs';
import { summarizeEvent } from './events.mjs';

const MAX_EVENTS_IN_MEMORY = 8000;

const truncate = (value, max = 300) => (typeof value === 'string' ? value.slice(0, max) : '');

/**
 * Append-only event ledger for archive access. Events store metadata only;
 * record payloads never enter the ledger.
 */
export class Ledger {
  constructor({ dataDir }) {
    this.dataDir = dataDir;
    this.eventsPath = path.join(dataDir, 'dj-events.jsonl');
    this.events = this.#load();
  }

  #load() {
    if (!fs.existsSync(this.eventsPath)) return [];
    const raw = fs.readFileSync(this.eventsPath, 'utf8');
    const events = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && parsed.type) events.push(parsed);
      } catch {
        // Ignore a torn line from an unclean shutdown and continue.
      }
    }
    return events.slice(-MAX_EVENTS_IN_MEMORY);
  }

  addEvent({ type, severity = 'info', data = {}, ip = '', ua = '', now = Date.now() }) {
    const event = {
      id: randomHex(8),
      ts: new Date(now).toISOString(),
      type,
      severity,
      ip: ip || null,
      ua: truncate(ua, 300) || null,
      data,
      summary: summarizeEvent(type, data),
    };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS_IN_MEMORY) {
      this.events.splice(0, this.events.length - MAX_EVENTS_IN_MEMORY);
    }
    try {
      fs.appendFileSync(this.eventsPath, `${JSON.stringify(event)}\n`, { mode: 0o600 });
    } catch (error) {
      console.error(`Could not append event log: ${error.message}`);
    }
    return event;
  }

  all() {
    return this.events;
  }

  recent(limit = 100) {
    const safe = Math.min(MAX_EVENTS_IN_MEMORY, Math.max(0, limit));
    return safe === 0 ? [] : this.events.slice(-safe).reverse();
  }
}
