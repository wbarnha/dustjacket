import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, VERSION, DEFAULT_ORG_NAME, DEFAULT_ARCHIVE_NAME } from '../src/config.mjs';
import {
  createOperatorCookie,
  verifyOperatorCookie,
  OPERATOR_COOKIE_TTL_SEC,
  constantTimeEqual,
} from '../src/crypto.mjs';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dustjacket-config-'));

test('config generates and persists its own namespaced secrets', () => {
  const dir = tempDir();
  try {
    const first = loadConfig({ DUSTJACKET_DATA_DIR: dir });
    assert.equal(first.version, VERSION);
    assert.equal(first.port, 8790);
    assert.equal(first.orgName, DEFAULT_ORG_NAME);
    assert.equal(first.archiveName, DEFAULT_ARCHIVE_NAME);
    assert.equal(first.generatedAdminToken, true);
    assert.ok(first.adminToken.length >= 24);
    assert.equal(first.alertDedupeSec, 600);
    assert.equal(first.maxContentBytes, 262144);
    assert.equal(first.maxRecords, 500);
    assert.equal(first.trustProxy, false);

    const runtimePath = path.join(dir, 'dj-runtime.json');
    const tokenPath = path.join(dir, 'dj-admin-token.txt');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['dj-admin-token.txt', 'dj-runtime.json']);
    assert.equal(fs.readFileSync(tokenPath, 'utf8').trim(), first.adminToken);
    assert.equal(fs.statSync(runtimePath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(tokenPath).mode & 0o777, 0o600);

    const stored = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
    assert.equal(stored.adminToken, first.adminToken);
    assert.equal(stored.version, 1);

    const second = loadConfig({ DUSTJACKET_DATA_DIR: dir });
    assert.equal(second.generatedAdminToken, false);
    assert.equal(second.adminToken, first.adminToken);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('environment settings override defaults and persisted tokens', () => {
  const dir = tempDir();
  try {
    loadConfig({ DUSTJACKET_DATA_DIR: dir });
    const configured = loadConfig({
      DUSTJACKET_DATA_DIR: dir,
      DUSTJACKET_PORT: '9010',
      DUSTJACKET_HOST: '127.0.0.1',
      DUSTJACKET_ADMIN_TOKEN: 'environment-staff-token',
      DUSTJACKET_ORG_NAME: '  Quayside   Municipal Archive ',
      DUSTJACKET_ARCHIVE_NAME: 'Basement Transfer Index',
      DUSTJACKET_ALERT_WEBHOOK: 'https://hooks.slack.com/services/T/B/X',
      DUSTJACKET_ALERT_MIN_SEVERITY: 'medium',
      DUSTJACKET_ALERT_DEDUPE_SEC: '0',
      DUSTJACKET_TRUST_PROXY: 'true',
      DUSTJACKET_COOKIE_SECURE: 'false',
      DUSTJACKET_MAX_CONTENT_BYTES: '1024',
      DUSTJACKET_MAX_RECORDS: '12',
    });
    assert.equal(configured.port, 9010);
    assert.equal(configured.host, '127.0.0.1');
    assert.equal(configured.adminToken, 'environment-staff-token');
    assert.equal(configured.orgName, 'Quayside Municipal Archive');
    assert.equal(configured.archiveName, 'Basement Transfer Index');
    assert.equal(configured.webhook, 'https://hooks.slack.com/services/T/B/X');
    assert.equal(configured.alertMinSeverity, 'medium');
    assert.equal(configured.alertDedupeSec, 0);
    assert.equal(configured.trustProxy, true);
    assert.equal(configured.cookieSecure, false);
    assert.equal(configured.maxContentBytes, 1024);
    assert.equal(configured.maxRecords, 12);
    assert.equal(fs.readFileSync(path.join(dir, 'dj-admin-token.txt'), 'utf8').trim(), 'environment-staff-token');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid configuration fails at startup with a clear error', () => {
  const dir = tempDir();
  try {
    const cases = [
      { DUSTJACKET_ADMIN_TOKEN: 'short' },
      { DUSTJACKET_PORT: '70000' },
      { DUSTJACKET_ALERT_MIN_SEVERITY: 'loud' },
      { DUSTJACKET_ALERT_WEBHOOK: 'ftp://example.test/hook' },
      { DUSTJACKET_ALERT_DEDUPE_SEC: '-1' },
      { DUSTJACKET_COOKIE_SECURE: 'maybe' },
      { DUSTJACKET_TRUST_PROXY: 'sometimes' },
      { DUSTJACKET_MAX_CONTENT_BYTES: '1' },
      { DUSTJACKET_MAX_RECORDS: '0' },
    ];
    for (const override of cases) {
      assert.throws(() => loadConfig({ DUSTJACKET_DATA_DIR: dir, ...override }), Error, JSON.stringify(override));
    }
    fs.writeFileSync(path.join(dir, 'dj-runtime.json'), '{not json');
    assert.throws(() => loadConfig({ DUSTJACKET_DATA_DIR: dir }), /Could not parse/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('operator cookies are signed, expiring, and tamper-evident', () => {
  const secret = 'operator-secret-for-cookie-tests';
  const now = 1_800_000_000;
  const cookie = createOperatorCookie(secret, now);
  assert.match(cookie, /^v1\.\d+\.[a-f0-9]{12}\.[a-f0-9]{64}$/);
  assert.equal(verifyOperatorCookie(cookie, secret, now), true);
  assert.equal(verifyOperatorCookie(cookie, secret, now + OPERATOR_COOKIE_TTL_SEC - 1), true);
  assert.equal(verifyOperatorCookie(cookie, secret, now + OPERATOR_COOKIE_TTL_SEC), false, 'expired cookie is rejected');
  assert.equal(verifyOperatorCookie(cookie, 'different-secret-0000', now), false);
  assert.equal(verifyOperatorCookie(`${cookie.slice(0, -1)}${cookie.endsWith('0') ? '1' : '0'}`, secret, now), false);
  assert.equal(verifyOperatorCookie(cookie.replace(/\.[a-f0-9]{12}\./, '.aaaaaaaaaaaa.'), secret, now), false);
  assert.equal(verifyOperatorCookie('not-a-cookie', secret, now), false);
  assert.equal(verifyOperatorCookie(null, secret, now), false);
  const second = createOperatorCookie(secret, now);
  assert.notEqual(second, cookie, 'each cookie gets a fresh nonce');

  assert.equal(constantTimeEqual('same', 'same'), true);
  assert.equal(constantTimeEqual('same', 'different'), false);
  assert.equal(constantTimeEqual(null, 'x'), false);
});
