import test from 'node:test';
import assert from 'node:assert/strict';
import { AlertDeduper, LoginLimiter } from '../src/guards.mjs';

test('AlertDeduper suppresses repeat keys only inside the window', () => {
  const dedupe = new AlertDeduper({ windowMs: 60000 });
  assert.equal(dedupe.claim('a|r-1', 1000), true);
  assert.equal(dedupe.claim('a|r-1', 2000), false);
  assert.equal(dedupe.claim('a|r-2', 2000), true, 'different record is independent');
  assert.equal(dedupe.claim('b|r-1', 2000), true, 'different source is independent');
  assert.equal(dedupe.claim('a|r-1', 60999), false);
  assert.equal(dedupe.claim('a|r-1', 61000), true, 'window elapsed');

  const noDedupe = new AlertDeduper({ windowMs: 0 });
  assert.equal(noDedupe.claim('x', 1), true);
  assert.equal(noDedupe.claim('x', 1), true);
});

test('LoginLimiter enforces a per-address sliding window and resets on success', () => {
  const limiter = new LoginLimiter({ maxAttempts: 2, windowMs: 1000 });
  assert.equal(limiter.allow('198.51.100.1', 1000).allowed, true);
  assert.equal(limiter.allow('198.51.100.1', 1500).allowed, true);
  const blocked = limiter.allow('198.51.100.1', 1600);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSec, 1);
  assert.equal(limiter.allow('198.51.100.2', 1600).allowed, true, 'other addresses unaffected');
  assert.equal(limiter.allow('198.51.100.1', 2001).allowed, true, 'old attempts aged out');

  limiter.reset('198.51.100.1');
  assert.equal(limiter.allow('198.51.100.1', 2002).allowed, true);
  assert.equal(limiter.allow('198.51.100.1', 2003).allowed, true);
  assert.equal(limiter.allow('198.51.100.1', 2004).allowed, false);
});
