/** Sliding-window limiter for staff login attempts. */
export class LoginLimiter {
  constructor({ maxAttempts = 20, windowMs = 60 * 1000, now = () => Date.now() } = {}) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.now = now;
    this.entries = new Map();
  }

  #stamps(ip, now) {
    let stamps = this.entries.get(ip);
    if (!stamps) {
      stamps = [];
      this.entries.set(ip, stamps);
    }
    const cutoff = now - this.windowMs;
    while (stamps.length > 0 && stamps[0] <= cutoff) stamps.shift();
    return stamps;
  }

  allow(ip, now = this.now()) {
    const stamps = this.#stamps(ip, now);
    if (stamps.length >= this.maxAttempts) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((stamps[0] + this.windowMs - now) / 1000)) };
    }
    stamps.push(now);
    if (this.entries.size > 5000) {
      for (const [key, value] of this.entries) {
        const cutoff = now - this.windowMs;
        if (value.length === 0 || value[value.length - 1] <= cutoff) this.entries.delete(key);
        if (this.entries.size <= 4000) break;
      }
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  reset(ip) {
    this.entries.delete(ip);
  }
}

/**
 * Suppresses repeat webhook alerts for the same source address and record
 * inside a time window. Every read is still written to the event ledger.
 */
export class AlertDeduper {
  constructor({ windowMs = 0, now = () => Date.now() } = {}) {
    this.windowMs = windowMs;
    this.now = now;
    this.lastAlertAt = new Map();
  }

  claim(key, now = this.now()) {
    const previous = this.lastAlertAt.get(key);
    if (this.windowMs > 0 && previous !== undefined && now - previous < this.windowMs) return false;
    this.lastAlertAt.set(key, now);
    if (this.lastAlertAt.size > 10000) {
      const cutoff = now - Math.max(this.windowMs, 0);
      for (const [entryKey, timestamp] of this.lastAlertAt) {
        if (timestamp <= cutoff) this.lastAlertAt.delete(entryKey);
        if (this.lastAlertAt.size <= 8000) break;
      }
    }
    return true;
  }
}
