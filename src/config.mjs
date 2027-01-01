import fs from 'node:fs';
import path from 'node:path';
import { randomToken } from './crypto.mjs';

export const VERSION = '1.0.0';
export const DEFAULT_ORG_NAME = 'North Quay Records Office';
export const DEFAULT_ARCHIVE_NAME = 'Closed Files Index';

const SEVERITIES = new Set(['info', 'low', 'medium', 'high', 'critical']);
const RUNTIME_FILE = 'dj-runtime.json';
const TOKEN_FILE = 'dj-admin-token.txt';

function parseInteger(value, fallback, { min, max, name }) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${name}: ${JSON.stringify(value)} (expected an integer from ${min} to ${max})`);
  }
  return parsed;
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const lower = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(lower)) return true;
  if (['0', 'false', 'no', 'off'].includes(lower)) return false;
  throw new Error(`Invalid boolean value: ${JSON.stringify(value)}`);
}

function cleanLabel(value, fallback, maxLength = 80) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.trim().replace(/\s+/g, ' ');
  return cleaned ? cleaned.slice(0, maxLength) : fallback;
}

function writePrivateFile(filePath, content) {
  fs.writeFileSync(filePath, content, { mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Non-POSIX filesystems may ignore mode changes; the container volume is the boundary.
  }
}

/**
 * Load environment settings and reconcile them with this tool's own runtime
 * file. Every filename and environment variable uses the Dustjacket-specific
 * prefix so a data directory can never be confused with another tool's.
 */
export function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.DUSTJACKET_DATA_DIR || 'data');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dataDir, 0o700);
  } catch {
    // Ignore filesystems without POSIX permissions.
  }

  const runtimePath = path.join(dataDir, RUNTIME_FILE);
  let runtime = {};
  if (fs.existsSync(runtimePath)) {
    try {
      runtime = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
    } catch (error) {
      throw new Error(`Could not parse ${runtimePath}: ${error.message}`);
    }
  }

  let adminToken;
  let generatedAdminToken = false;
  if (env.DUSTJACKET_ADMIN_TOKEN) {
    adminToken = String(env.DUSTJACKET_ADMIN_TOKEN);
    if (adminToken.length < 12) throw new Error('DUSTJACKET_ADMIN_TOKEN must be at least 12 characters');
  } else if (typeof runtime.adminToken === 'string' && runtime.adminToken.length >= 12) {
    adminToken = runtime.adminToken;
  } else {
    adminToken = randomToken(24);
    generatedAdminToken = true;
  }

  runtime.version = 1;
  runtime.adminToken = adminToken;
  runtime.updatedAt = new Date().toISOString();
  writePrivateFile(runtimePath, `${JSON.stringify(runtime, null, 2)}\n`);
  writePrivateFile(path.join(dataDir, TOKEN_FILE), `${adminToken}\n`);

  const webhook = env.DUSTJACKET_ALERT_WEBHOOK ? String(env.DUSTJACKET_ALERT_WEBHOOK).trim() : '';
  if (webhook) {
    let parsed;
    try {
      parsed = new URL(webhook);
    } catch {
      throw new Error('DUSTJACKET_ALERT_WEBHOOK must be a valid http(s) URL');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('DUSTJACKET_ALERT_WEBHOOK must use http or https');
    }
  }

  const alertMinSeverity = String(env.DUSTJACKET_ALERT_MIN_SEVERITY || 'high').trim().toLowerCase();
  if (!SEVERITIES.has(alertMinSeverity)) {
    throw new Error('DUSTJACKET_ALERT_MIN_SEVERITY must be one of: info, low, medium, high, critical');
  }

  const cookieSecureRaw = env.DUSTJACKET_COOKIE_SECURE === undefined
    ? 'auto'
    : String(env.DUSTJACKET_COOKIE_SECURE).trim().toLowerCase();
  if (!['auto', 'true', 'false'].includes(cookieSecureRaw)) {
    throw new Error('DUSTJACKET_COOKIE_SECURE must be auto, true, or false');
  }
  let cookieSecure = cookieSecureRaw;
  if (cookieSecureRaw === 'true') cookieSecure = true;
  else if (cookieSecureRaw === 'false') cookieSecure = false;

  return {
    version: VERSION,
    dataDir,
    runtimePath,
    port: parseInteger(env.DUSTJACKET_PORT ?? env.PORT, 8790, { min: 1, max: 65535, name: 'DUSTJACKET_PORT' }),
    host: env.DUSTJACKET_HOST ? String(env.DUSTJACKET_HOST) : '0.0.0.0',
    orgName: cleanLabel(env.DUSTJACKET_ORG_NAME, DEFAULT_ORG_NAME),
    archiveName: cleanLabel(env.DUSTJACKET_ARCHIVE_NAME, DEFAULT_ARCHIVE_NAME),
    adminToken,
    webhook,
    alertMinSeverity,
    alertDedupeSec: parseInteger(env.DUSTJACKET_ALERT_DEDUPE_SEC, 600, {
      min: 0,
      max: 86400,
      name: 'DUSTJACKET_ALERT_DEDUPE_SEC',
    }),
    trustProxy: parseBoolean(env.DUSTJACKET_TRUST_PROXY, false),
    cookieSecure,
    loginMaxAttempts: 20,
    loginWindowSec: 60,
    maxContentBytes: parseInteger(env.DUSTJACKET_MAX_CONTENT_BYTES, 262144, {
      min: 16,
      max: 10 * 1024 * 1024,
      name: 'DUSTJACKET_MAX_CONTENT_BYTES',
    }),
    maxRecords: parseInteger(env.DUSTJACKET_MAX_RECORDS, 500, {
      min: 1,
      max: 100000,
      name: 'DUSTJACKET_MAX_RECORDS',
    }),
    generatedAdminToken,
  };
}
