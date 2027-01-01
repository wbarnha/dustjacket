import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const randomHex = (bytes = 16) => randomBytes(bytes).toString('hex');
export const randomToken = (bytes = 24) => randomBytes(bytes).toString('base64url');

export const sha256Hex = (value) => createHash('sha256').update(String(value)).digest('hex');

/** Constant-time comparison that does not leak input lengths. */
export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = createHash('sha256').update(a).digest();
  const right = createHash('sha256').update(b).digest();
  return timingSafeEqual(left, right);
}

/* ------------------------------------------------------------------ */
/* Staff session cookie (stateless, expiry-signed)                     */
/* ------------------------------------------------------------------ */

export const OPERATOR_COOKIE_TTL_SEC = 12 * 3600;

function operatorSignature(adminToken, expiresAt, nonce) {
  return createHmac('sha256', adminToken)
    .update(`dustjacket-staff-session:v1:${expiresAt}:${nonce}`)
    .digest('hex');
}

export function createOperatorCookie(adminToken, nowSec = Math.floor(Date.now() / 1000)) {
  const expiresAt = nowSec + OPERATOR_COOKIE_TTL_SEC;
  const nonce = randomHex(6);
  return `v1.${expiresAt}.${nonce}.${operatorSignature(adminToken, expiresAt, nonce)}`;
}

export function verifyOperatorCookie(value, adminToken, nowSec = Math.floor(Date.now() / 1000)) {
  if (typeof value !== 'string') return false;
  const match = /^v1\.(\d{9,12})\.([a-f0-9]{12})\.([a-f0-9]{64})$/.exec(value);
  if (!match) return false;
  const expiresAt = Number(match[1]);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= nowSec) return false;
  const expected = operatorSignature(adminToken, expiresAt, match[2]);
  const left = Buffer.from(match[3], 'hex');
  const right = Buffer.from(expected, 'hex');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
