import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, VERSION } from './config.mjs';
import { Ledger } from './ledger.mjs';
import { Library, LibraryError } from './library.mjs';
import { Alerter } from './alerter.mjs';
import { LoginLimiter, AlertDeduper } from './guards.mjs';
import { SEVERITY_RANK } from './events.mjs';
import {
  createOperatorCookie,
  verifyOperatorCookie,
  constantTimeEqual,
  OPERATOR_COOKIE_TTL_SEC,
} from './crypto.mjs';
import {
  renderIndex,
  renderRecord,
  renderNotFound,
  renderLogin,
  renderDashboard,
  renderErrorPage,
} from './pages.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(HERE, '..', 'public');
const STAFF_COOKIE = 'dj_admin';
const MAX_FORM_BYTES = 4096;
const MAX_API_LIMIT = 500;

const HTML_CSP =
  "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const CONTENT_CSP = "default-src 'none'; frame-ancestors 'none'";

const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': HTML_CSP,
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
});

const PUBLIC_ASSETS = new Map([
  ['/assets/archive.css', { file: 'assets/archive.css', type: 'text/css; charset=utf-8' }],
  ['/assets/favicon.svg', { file: 'assets/favicon.svg', type: 'image/svg+xml' }],
]);

const STAFF_ASSETS = new Map([
  ['/assets/admin.css', { file: 'assets/admin.css', type: 'text/css; charset=utf-8' }],
]);

class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
  }
}

const methodNotAllowed = (res, allowed) =>
  sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'method_not_allowed' }, { headers: { Allow: allowed.join(', ') } });

function sendJson(res, status, payload, { headers = {} } = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': CONTENT_CSP,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function sendHtml(res, status, html, { cookies = [] } = {}) {
  const body = Buffer.from(html, 'utf8');
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': HTML_CSP,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  };
  if (cookies.length > 0) headers['Set-Cookie'] = cookies;
  res.writeHead(status, headers);
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8', extra = {}) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': CONTENT_CSP,
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(body);
}

function redirect(res, location, { cookies = [] } = {}) {
  const headers = { Location: location, 'Cache-Control': 'no-store' };
  if (cookies.length > 0) headers['Set-Cookie'] = cookies;
  res.writeHead(303, { ...SECURITY_HEADERS, ...headers });
  res.end();
}

function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    let value = part.slice(index + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep raw value when percent-decoding fails.
    }
    if (key) out[key] = value;
  }
  return out;
}

function normalizeIp(value) {
  let ip = String(value || '').trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip.slice(0, 80);
}

function clientIp(req, config) {
  if (config.trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      const first = forwarded.split(',')[0].trim();
      if (first) return normalizeIp(first);
    }
  }
  return normalizeIp(req.socket?.remoteAddress || '');
}

function userAgent(req) {
  const ua = req.headers['user-agent'];
  return typeof ua === 'string' ? ua.slice(0, 300) : '';
}

function bearer(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

function wantsSecureCookie(req, config) {
  if (config.cookieSecure === true) return true;
  if (config.cookieSecure === false) return false;
  if (req.socket?.encrypted) return true;
  if (config.trustProxy) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (proto === 'https') return true;
  }
  return false;
}

function staffCookie(req, config) {
  const parts = [
    `${STAFF_COOKIE}=${createOperatorCookie(config.adminToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${OPERATOR_COOKIE_TTL_SEC}`,
  ];
  if (wantsSecureCookie(req, config)) parts.push('Secure');
  return parts.join('; ');
}

function clearStaffCookie(req, config) {
  const parts = [`${STAFF_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (wantsSecureCookie(req, config)) parts.push('Secure');
  return parts.join('; ');
}

function readBody(req, limit = MAX_FORM_BYTES) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let size = 0;
    const chunks = [];
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        fail(new AppError(413, 'payload_too_large', 'Request body is too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (error) => fail(error));
    req.on('aborted', () => fail(new AppError(400, 'request_aborted', 'Request was aborted.')));
  });
}

function contentDispositionFilename(filename) {
  const safe = String(filename || 'record.txt')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_')
    .slice(0, 120);
  return safe || 'record.txt';
}

function parseLimit(raw) {
  const value = Number(raw || '100');
  if (!Number.isFinite(value)) return 100;
  return Math.min(MAX_API_LIMIT, Math.max(1, Math.trunc(value)));
}

export function createApp(env = process.env, options = {}) {
  const config = loadConfig(env);
  const now = options.now || (() => Date.now());
  const archiveMeta = { orgName: config.orgName, archiveName: config.archiveName };
  const ledger = options.ledger || new Ledger({ dataDir: config.dataDir });
  const library =
    options.library ||
    new Library({
      dataDir: config.dataDir,
      maxContentBytes: config.maxContentBytes,
      maxRecords: config.maxRecords,
    });
  const alerter = new Alerter({
    webhook: config.webhook,
    minSeverity: config.alertMinSeverity,
    orgName: config.orgName,
    archiveName: config.archiveName,
  });
  const loginLimiter = new LoginLimiter({
    maxAttempts: config.loginMaxAttempts,
    windowMs: config.loginWindowSec * 1000,
    now,
  });
  const alertDeduper = new AlertDeduper({ windowMs: config.alertDedupeSec * 1000, now });
  const startedAt = now();
  const publicDir = options.publicDir || PUBLIC_DIR;

  function isStaff(req) {
    const cookies = parseCookies(req.headers.cookie);
    return verifyOperatorCookie(cookies[STAFF_COOKIE], config.adminToken);
  }

  function isAdminAuthorized(req) {
    const token = bearer(req);
    return (typeof token === 'string' && constantTimeEqual(token, config.adminToken)) || isStaff(req);
  }

  function dashboardData({ limit = 100 } = {}) {
    const metadata = library.list();
    const events = ledger.all();
    const reads = events.filter((event) => event.type === 'record.read');
    const byRecord = new Map();
    for (const event of reads) {
      const id = event.data?.recordId;
      if (!id) continue;
      let stats = byRecord.get(id);
      if (!stats) {
        stats = { reads: 0, sources: new Set(), lastReadAt: null };
        byRecord.set(id, stats);
      }
      stats.reads += 1;
      stats.sources.add(event.ip || 'unknown');
      if (!stats.lastReadAt || Date.parse(event.ts) > Date.parse(stats.lastReadAt)) stats.lastReadAt = event.ts;
    }

    const records = metadata.map((record) => {
      const stats = byRecord.get(record.id);
      return {
        ...record,
        reads: stats ? stats.reads : 0,
        uniqueSources: stats ? stats.sources.size : 0,
        lastReadAt: stats ? stats.lastReadAt : null,
      };
    });

    const uniqueSources = new Set(reads.map((event) => event.ip || 'unknown'));
    const highEvents = events.filter((event) => (SEVERITY_RANK[event.severity] ?? 0) >= SEVERITY_RANK.high).length;

    return {
      generatedAt: new Date(now()).toISOString(),
      now: now(),
      version: VERSION,
      uptimeSec: Math.max(0, Math.floor((now() - startedAt) / 1000)),
      archive: archiveMeta,
      webhook: {
        configured: alerter.configured,
        kind: alerter.kind,
        minSeverity: config.alertMinSeverity,
        dedupeSec: config.alertDedupeSec,
        lastDelivery: alerter.lastWebhook,
      },
      totals: {
        records: metadata.length,
        reads: reads.length,
        uniqueSources: uniqueSources.size,
        highEvents,
      },
      records,
      events: events.slice(-parseLimit(limit)).reverse(),
    };
  }

  function exportPayload() {
    const data = dashboardData({ limit: 1 });
    return {
      exportedAt: new Date(now()).toISOString(),
      version: VERSION,
      archive: archiveMeta,
      totals: data.totals,
      records: data.records.map((record) => ({
        id: record.id,
        title: record.title,
        filename: record.filename,
        description: record.description,
        bytes: record.bytes,
        sha256: record.sha256,
        createdAt: record.createdAt,
        reads: record.reads,
        uniqueSources: record.uniqueSources,
        lastReadAt: record.lastReadAt,
      })),
      events: ledger.all(),
    };
  }

  function logListing(channel, count, req, ip, ua) {
    const event = ledger.addEvent({
      type: 'archive.listed',
      severity: 'low',
      data: { channel, count },
      ip,
      ua,
      now: now(),
    });
    alerter.notify(event);
  }

  function logRecordRead(record, channel, req, ip, ua) {
    const event = ledger.addEvent({
      type: 'record.read',
      severity: 'high',
      data: {
        recordId: record.id,
        title: record.title,
        filename: record.filename,
        channel,
      },
      ip,
      ua,
      now: now(),
    });
    const key = `${ip || 'unknown'}|${record.id}`;
    if (alerter.shouldSend(event) && alertDeduper.claim(key, now())) {
      alerter.notify(event);
    }
    return event;
  }

  function sendAsset(req, res, entry) {
    let content;
    try {
      content = fs.readFileSync(path.join(publicDir, entry.file));
    } catch {
      return sendText(res, 404, 'Not found');
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Security-Policy': HTML_CSP,
      'Content-Type': entry.type,
      'Content-Length': content.length,
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : content);
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://internal');
    const pathname = url.pathname;
    const method = req.method || 'GET';
    const ip = clientIp(req, config);
    const ua = userAgent(req);

    // --- Static assets and simple probes ---------------------------------
    if (pathname === '/healthz') {
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, ['GET', 'HEAD']);
      const body = Buffer.from(JSON.stringify({ ok: true }), 'utf8');
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Security-Policy': CONTENT_CSP,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
      });
      return res.end(method === 'HEAD' ? undefined : body);
    }
    if (pathname === '/robots.txt') {
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, ['GET', 'HEAD']);
      return sendText(res, 200, 'User-agent: *\nDisallow: /\n');
    }
    if (PUBLIC_ASSETS.has(pathname)) {
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, ['GET', 'HEAD']);
      return sendAsset(req, res, PUBLIC_ASSETS.get(pathname));
    }
    if (STAFF_ASSETS.has(pathname)) {
      if (!isStaff(req)) return sendText(res, 404, 'Not found');
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, ['GET', 'HEAD']);
      return sendAsset(req, res, STAFF_ASSETS.get(pathname));
    }

    // --- Public archive: index and listing --------------------------------
    if (pathname === '/' || pathname === '/index.html') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      const records = library.list();
      logListing('html', records.length, req, ip, ua);
      return sendHtml(res, 200, renderIndex(archiveMeta, records));
    }

    if (pathname === '/api/records') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      const records = library.list();
      logListing('api', records.length, req, ip, ua);
      return sendJson(res, 200, { ok: true, archive: archiveMeta, records });
    }

    // --- Public archive: individual record reads --------------------------
    const pageMatch = /^\/records\/(r-[a-f0-9]{8})$/.exec(pathname);
    const rawMatch = /^\/records\/(r-[a-f0-9]{8})\/raw$/.exec(pathname);
    const apiMatch = /^\/api\/records\/(r-[a-f0-9]{8})$/.exec(pathname);

    if (pageMatch) {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      const result = library.getRecord(pageMatch[1]);
      if (!result) return sendHtml(res, 404, renderNotFound(archiveMeta));
      logRecordRead(result.record, 'html', req, ip, ua);
      return sendHtml(res, 200, renderRecord(archiveMeta, result.record, result.content));
    }

    if (rawMatch) {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      const result = library.getRecord(rawMatch[1]);
      if (!result) return sendText(res, 404, 'Record not found.\n');
      logRecordRead(result.record, 'raw', req, ip, ua);
      return sendText(res, 200, result.content, 'text/plain; charset=utf-8', {
        'Content-Disposition': `inline; filename="${contentDispositionFilename(result.record.filename)}"`,
      });
    }

    if (apiMatch) {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      const result = library.getRecord(apiMatch[1]);
      if (!result) return sendJson(res, 404, { ok: false, error: 'Record not found.', code: 'not_found' });
      logRecordRead(result.record, 'api', req, ip, ua);
      return sendJson(res, 200, {
        ok: true,
        archive: archiveMeta,
        record: {
          ...result.record,
          contentType: 'text/plain; charset=utf-8',
          content: result.content,
        },
      });
    }

    // --- Staff interface ---------------------------------------------------
    if (pathname === '/admin') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      if (isStaff(req)) {
        const notice = url.searchParams.get('notice');
        return sendHtml(res, 200, renderDashboard(archiveMeta, dashboardData({ limit: 100 }), { notice }));
      }
      return sendHtml(res, 200, renderLogin(archiveMeta));
    }

    if (pathname === '/admin/login') {
      if (method !== 'POST') return methodNotAllowed(res, ['POST']);
      const gate = loginLimiter.allow(ip || 'unknown', now());
      if (!gate.allowed) {
        req.resume();
        return sendHtml(res, 429, renderLogin(archiveMeta, { error: 'Too many sign-in attempts. Try again shortly.' }));
      }
      const raw = await readBody(req);
      const params = new URLSearchParams(raw);
      const token = (params.get('token') || '').trim();
      if (!constantTimeEqual(token, config.adminToken)) {
        return sendHtml(res, 401, renderLogin(archiveMeta, { error: 'That operator token was not recognised.' }));
      }
      loginLimiter.reset(ip || 'unknown');
      return redirect(res, '/admin', { cookies: [staffCookie(req, config)] });
    }

    if (pathname === '/admin/logout') {
      if (method !== 'POST') return methodNotAllowed(res, ['POST']);
      req.resume();
      return redirect(res, '/admin', { cookies: [clearStaffCookie(req, config)] });
    }

    if (pathname === '/admin/test-alert') {
      if (method !== 'POST') return methodNotAllowed(res, ['POST']);
      req.resume();
      if (!isStaff(req)) return redirect(res, '/admin');
      const result = await alerter.test();
      const code = result.ok ? 'test-ok' : result.sent === false ? 'test-unconfigured' : 'test-failed';
      return redirect(res, `/admin?notice=${code}`);
    }

    if (pathname === '/admin/export') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      if (!isAdminAuthorized(req)) return redirect(res, '/admin');
      const stamp = new Date(now()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
      return sendJson(res, 200, exportPayload(), {
        headers: { 'Content-Disposition': `attachment; filename="dustjacket-access-ledger-${stamp}.json"` },
      });
    }

    // --- Operator JSON API -------------------------------------------------
    if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
      if (!isAdminAuthorized(req)) {
        return sendJson(
          res,
          401,
          { ok: false, error: 'Operator token required.', code: 'unauthorized' },
          { headers: { 'WWW-Authenticate': 'Bearer realm="dustjacket-ledger"' } },
        );
      }

      if (pathname === '/api/admin/overview') {
        if (method !== 'GET') return methodNotAllowed(res, ['GET']);
        const data = dashboardData({ limit: parseLimit(url.searchParams.get('limit')) });
        return sendJson(res, 200, { ok: true, ...data });
      }

      if (pathname === '/api/admin/export') {
        if (method !== 'GET') return methodNotAllowed(res, ['GET']);
        const stamp = new Date(now()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
        return sendJson(res, 200, exportPayload(), {
          headers: { 'Content-Disposition': `attachment; filename="dustjacket-access-ledger-${stamp}.json"` },
        });
      }

      if (pathname === '/api/admin/test-alert') {
        if (method !== 'POST') return methodNotAllowed(res, ['POST']);
        req.resume();
        const result = await alerter.test();
        return sendJson(res, 200, {
          ok: result.ok === true,
          sent: Boolean(result.sent),
          status: result.status ?? null,
          error: result.error ?? null,
          lastDelivery: alerter.lastWebhook,
        });
      }

      return sendJson(res, 404, { ok: false, error: 'No such operator endpoint.', code: 'not_found' });
    }

    // --- Not found ---------------------------------------------------------
    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { ok: false, error: 'Not found.', code: 'not_found' });
    }
    return sendHtml(res, 404, renderNotFound(archiveMeta));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent || res.destroyed) {
        if (!res.destroyed) res.destroy();
        return;
      }
      let pathname = '/';
      try {
        pathname = new URL(req.url || '/', 'http://internal').pathname;
      } catch {
        pathname = '/';
      }
      const isApi = pathname.startsWith('/api/');

      if (error instanceof AppError) {
        if (isApi) return sendJson(res, error.status, { ok: false, error: error.message, code: error.code });
        return sendHtml(res, error.status, renderErrorPage(archiveMeta, error.status, 'Request could not be completed', error.message));
      }
      if (error instanceof LibraryError) {
        console.error(JSON.stringify({ level: 'error', msg: 'Library error', code: error.code, error: error.message }));
        if (isApi) return sendJson(res, 500, { ok: false, error: 'Archive unavailable.', code: 'archive_unavailable' });
        return sendHtml(res, 500, renderErrorPage(archiveMeta, 500, 'Archive unavailable', 'The archive could not read its payload library. Contact the operator.'));
      }
      console.error(JSON.stringify({ level: 'error', msg: 'Unhandled request error', error: String(error?.stack || error) }));
      if (isApi) return sendJson(res, 500, { ok: false, error: 'Internal error.', code: 'internal_error' });
      return sendHtml(res, 500, renderErrorPage(archiveMeta, 500, 'Something went wrong', 'The request could not be completed.'));
    });
  });

  server.on('clientError', (error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });

  async function close() {
    await new Promise((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
      server.closeIdleConnections?.();
    });
    await alerter.drain();
  }

  return { server, config, ledger, library, alerter, close };
}
