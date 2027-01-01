import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { Library } from '../src/library.mjs';

export const TEST_ADMIN_TOKEN = 'test-staff-token-0123456789';

export async function startTestApp(envOverrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dustjacket-test-'));
  const env = {
    DUSTJACKET_DATA_DIR: dataDir,
    DUSTJACKET_ADMIN_TOKEN: TEST_ADMIN_TOKEN,
    ...envOverrides,
  };
  const app = createApp(env);
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;

  async function close() {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  return { app, base, dataDir, close };
}

/** Write a temporary payload file and import it through the library. */
export function addRecord(dataDir, content, metadata = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dustjacket-payload-'));
  const tempFile = path.join(tempDir, metadata.sourceName || 'payload.txt');
  fs.writeFileSync(tempFile, content);
  try {
    const library = new Library({ dataDir, maxContentBytes: metadata.maxContentBytes || 262144, maxRecords: metadata.maxRecords || 500 });
    const overrides = {};
    for (const key of ['title', 'filename', 'description']) {
      if (metadata[key] !== undefined) overrides[key] = metadata[key];
    }
    return library.importFile(tempFile, { overrides });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export async function httpRequest(base, pathname, { method = 'GET', headers = {}, body, redirect = 'manual' } = {}) {
  const init = { method, headers: { ...headers }, redirect };
  if (body !== undefined) {
    if (typeof body === 'string' || Buffer.isBuffer(body)) {
      init.body = body;
    } else {
      init.body = JSON.stringify(body);
      if (!Object.keys(init.headers).some((key) => key.toLowerCase() === 'content-type')) {
        init.headers['content-type'] = 'application/json';
      }
    }
  }
  const response = await fetch(`${base}${pathname}`, init);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, text, json };
}

export function cookieFrom(response, name = 'dj_admin') {
  const setCookie = response.headers.getSetCookie?.() || [];
  for (const entry of setCookie) {
    const [pair] = entry.split(';');
    const index = pair.indexOf('=');
    if (pair.slice(0, index) === name) return { token: pair.slice(index + 1), raw: entry };
  }
  return null;
}

export function tamperToken(token) {
  const replacement = token.endsWith('0') ? '1' : '0';
  return `${token.slice(0, -1)}${replacement}`;
}

export async function startWebhookMock() {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = JSON.parse(raw);
      } catch {
        json = null;
      }
      received.push({ method: req.method, headers: req.headers, raw, json });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/hook`,
    received,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export async function waitFor(predicate, { timeoutMs = 2500, intervalMs = 15 } = {}) {
  const started = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
