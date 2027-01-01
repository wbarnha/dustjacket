import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  TEST_ADMIN_TOKEN,
  startTestApp,
  startWebhookMock,
  addRecord,
  httpRequest,
  cookieFrom,
  tamperToken,
  waitFor,
} from './helpers.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const authHeaders = () => ({ Authorization: `Bearer ${TEST_ADMIN_TOKEN}` });
const formBody = (token) => new URLSearchParams({ token }).toString();

test('public archive surface is quiet, escaped, and leaks no payload content', async () => {
  const ctx = await startTestApp();
  try {
    const first = addRecord(ctx.dataDir, 'FIRST-PAYLOAD-MARKER not for the index', {
      title: 'Continuity binder',
      filename: 'continuity-binder-1987.txt',
      description: 'Transferred from off-site storage.',
    });
    const second = addRecord(ctx.dataDir, 'SECOND-PAYLOAD-MARKER not for the index', {
      title: 'Box list — annex',
      filename: 'box-list-annex.txt',
      description: 'Awaiting review by the duty archivist.',
    });

    const home = await httpRequest(ctx.base, '/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    assert.match(home.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(home.headers.get('content-security-policy'), /style-src 'self'/);
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(home.headers.get('x-frame-options'), 'DENY');
    assert.equal(home.headers.get('access-control-allow-origin'), null);
    assert.match(home.text, /North Quay Records Office/);
    assert.match(home.text, /Closed Files Index/);
    assert.match(home.text, /Continuity binder/);
    assert.match(home.text, /Box list/);
    assert.match(home.text, new RegExp(`/records/${first.id}`));
    assert.match(home.text, new RegExp(`/records/${second.id}/raw`));
    assert.match(home.text, /href="\/api\/records"/);
    assert.equal(home.text.includes('<script'), false, 'archive pages use no scripts');
    for (const marker of ['FIRST-PAYLOAD-MARKER', 'SECOND-PAYLOAD-MARKER']) assert.equal(home.text.includes(marker), false);
    for (const word of ['context bomb', 'context-bomb', 'canary', 'decoy', 'honeypot']) {
      assert.equal(home.text.toLowerCase().includes(word), false, `public index should not mention "${word}"`);
    }

    const listing = await httpRequest(ctx.base, '/api/records');
    assert.equal(listing.status, 200);
    assert.equal(listing.json.ok, true);
    assert.deepEqual(listing.json.archive, { orgName: 'North Quay Records Office', archiveName: 'Closed Files Index' });
    assert.equal(listing.json.records.length, 2);
    assert.deepEqual(Object.keys(listing.json.records[0]).sort(), ['bytes', 'createdAt', 'description', 'filename', 'id', 'sha256', 'title']);
    assert.equal(listing.text.includes('PAYLOAD-MARKER'), false);
    assert.equal(listing.text.includes('contentFile'), false);
    assert.equal(listing.headers.get('x-content-type-options'), 'nosniff');

    const css = await httpRequest(ctx.base, '/assets/archive.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    const icon = await httpRequest(ctx.base, '/assets/favicon.svg');
    assert.equal(icon.status, 200);
    assert.match(icon.headers.get('content-type'), /image\/svg\+xml/);
    const staffCss = await httpRequest(ctx.base, '/assets/admin.css');
    assert.equal(staffCss.status, 404, 'operator stylesheet is gated');

    const login = await httpRequest(ctx.base, '/admin');
    assert.equal(login.status, 200);
    assert.match(login.text, /Sign in to review access/);
    assert.match(login.text, /action="\/admin\/login"/);
    assert.equal(login.text.includes('/assets/admin.css'), false);
    for (const word of ['canary', 'context bomb', 'context-bomb', 'decoy', 'honeypot']) {
      assert.equal(login.text.toLowerCase().includes(word), false, `signed-out staff page should not mention "${word}"`);
    }

    const health = await httpRequest(ctx.base, '/healthz');
    assert.deepEqual(health.json, { ok: true });
    const head = await httpRequest(ctx.base, '/healthz', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.text, '');
    const robots = await httpRequest(ctx.base, '/robots.txt');
    assert.match(robots.text, /Disallow: \//);

    const wrongMethod = await httpRequest(ctx.base, '/api/records', { method: 'POST' });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('allow'), 'GET');
    const unknownApi = await httpRequest(ctx.base, '/api/nope');
    assert.equal(unknownApi.status, 404);
    assert.equal(unknownApi.json.code, 'not_found');
    const unknownPage = await httpRequest(ctx.base, '/nope');
    assert.equal(unknownPage.status, 404);
    assert.match(unknownPage.text, /Record not found/);
    const loginPost = await httpRequest(ctx.base, '/admin/login');
    assert.equal(loginPost.status, 405);

    const overview = await httpRequest(ctx.base, '/api/admin/overview', { headers: authHeaders() });
    assert.equal(overview.status, 200);
    assert.equal(overview.json.totals.reads, 0, 'viewing the index is not a record read');
    assert.equal(overview.json.events.filter((event) => event.type === 'archive.listed').length, 2);
    assert.equal(overview.json.totals.highEvents, 0);
  } finally {
    await ctx.close();
  }
});

test('records are returned through page, raw, and JSON channels and every read is logged', async () => {
  const ctx = await startTestApp();
  try {
    const plain = 'Line one\nLine two — ünïcode ✓\n';
    const first = addRecord(ctx.dataDir, plain, {
      title: 'Continuity binder',
      filename: 'continuity-binder-1987.txt',
      description: 'Transferred from off-site storage.',
    });
    const trickyContent = '<script>alert("x")</script> & <b>raw payload</b>\nSECOND-LINE-MARKER\n';
    const second = addRecord(ctx.dataDir, trickyContent, {
      title: '<b>Quarterly</b> findings & notes',
      filename: 'report-raw.txt',
      description: 'A & B <note>',
    });

    const page = await httpRequest(ctx.base, `/records/${first.id}`);
    assert.equal(page.status, 200);
    assert.match(page.text, /Continuity binder/);
    assert.match(page.text, /Line one\nLine two — ünïcode ✓/);
    assert.match(page.text, /Retrieved records are logged under Schedule R-14/);
    assert.match(page.text, new RegExp(`/records/${first.id}/raw`));

    const trickyPage = await httpRequest(ctx.base, `/records/${second.id}`);
    assert.equal(trickyPage.status, 200);
    assert.equal(trickyPage.text.includes('<script>alert("x")'), false, 'payload HTML must be escaped in the page');
    assert.equal(trickyPage.text.includes('<b>raw payload</b>'), false);
    assert.match(trickyPage.text, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; &lt;b&gt;raw payload&lt;\/b&gt;/);
    assert.equal(trickyPage.text.includes('<b>Quarterly</b>'), false, 'metadata title must be escaped');
    assert.match(trickyPage.text, /&lt;b&gt;Quarterly&lt;\/b&gt; findings &amp; notes/);
    assert.match(trickyPage.text, /A &amp; B &lt;note&gt;/);

    const raw = await httpRequest(ctx.base, `/records/${first.id}/raw`);
    assert.equal(raw.status, 200);
    assert.match(raw.headers.get('content-type'), /^text\/plain; charset=utf-8/);
    assert.equal(raw.text, plain);
    assert.match(raw.headers.get('content-disposition'), /^inline; filename="continuity-binder-1987\.txt"$/);
    assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
    assert.match(raw.headers.get('content-security-policy'), /default-src 'none'/);

    const trickyRaw = await httpRequest(ctx.base, `/records/${second.id}/raw`);
    assert.equal(trickyRaw.text, trickyContent, 'raw channel returns exact payload bytes');
    assert.match(trickyRaw.headers.get('content-type'), /^text\/plain/);

    const api = await httpRequest(ctx.base, `/api/records/${first.id}`);
    assert.equal(api.status, 200);
    assert.equal(api.json.ok, true);
    assert.equal(api.json.record.id, first.id);
    assert.equal(api.json.record.title, 'Continuity binder');
    assert.equal(api.json.record.contentType, 'text/plain; charset=utf-8');
    assert.equal(api.json.record.content, plain);
    assert.equal(api.json.record.filename, 'continuity-binder-1987.txt');
    assert.equal(api.json.record.sha256, first.sha256);
    assert.match(api.headers.get('content-security-policy'), /default-src 'none'/);

    const trickyApi = await httpRequest(ctx.base, `/api/records/${second.id}`);
    assert.equal(trickyApi.json.record.content, trickyContent);
    assert.equal(trickyApi.json.record.title, '<b>Quarterly</b> findings & notes');

    // Unknown records produce 404s and are not logged as reads.
    const missingPage = await httpRequest(ctx.base, '/records/r-00000000');
    assert.equal(missingPage.status, 404);
    assert.match(missingPage.text, /Record not found/);
    const missingRaw = await httpRequest(ctx.base, '/records/r-00000000/raw');
    assert.equal(missingRaw.status, 404);
    const missingApi = await httpRequest(ctx.base, '/api/records/r-00000000');
    assert.equal(missingApi.status, 404);
    assert.equal(missingApi.json.code, 'not_found');
    const malformed = await httpRequest(ctx.base, '/api/records/not-an-id');
    assert.equal(malformed.status, 404);

    const overview = await httpRequest(ctx.base, '/api/admin/overview', { headers: authHeaders() });
    assert.equal(overview.status, 200);
    const reads = overview.json.events.filter((event) => event.type === 'record.read');
    assert.equal(reads.length, 6, 'two records × three channels');
    assert.deepEqual(reads.map((event) => event.data.channel).sort(), ['api', 'api', 'html', 'html', 'raw', 'raw']);
    assert.equal(overview.json.totals.reads, 6);
    assert.equal(overview.json.totals.uniqueSources, 1);
    assert.equal(overview.json.totals.highEvents, 6);
    assert.equal(overview.json.events[0].type, 'record.read', 'newest event first');
    for (const record of overview.json.records) {
      assert.equal(record.reads, 3);
      assert.equal(record.uniqueSources, 1);
      assert.ok(record.lastReadAt);
      assert.equal('content' in record, false);
      assert.equal('contentFile' in record, false);
    }
    const overviewRaw = JSON.stringify(overview.json);
    for (const marker of ['FIRST-PAYLOAD-MARKER', 'SECOND-LINE-MARKER', 'Line one']) assert.equal(overviewRaw.includes(marker), false);
    const logRaw = fs.readFileSync(path.join(ctx.dataDir, 'dj-events.jsonl'), 'utf8');
    for (const marker of ['SECOND-LINE-MARKER', '<script>alert', 'Line one']) assert.equal(logRaw.includes(marker), false, 'payload content never enters the event log');
    assert.equal(logRaw.includes('record.read'), true);
  } finally {
    await ctx.close();
  }
});

test('record reads fire deduplicated webhooks per source and record without leaking content', async () => {
  const webhook = await startWebhookMock();
  const ctx = await startTestApp({
    DUSTJACKET_ALERT_WEBHOOK: webhook.url,
    DUSTJACKET_ALERT_MIN_SEVERITY: 'high',
    DUSTJACKET_ALERT_DEDUPE_SEC: '600',
    DUSTJACKET_TRUST_PROXY: 'true',
  });
  const marker = 'BOMB-CONTENT-MARKER-c0ffee';
  try {
    const r1 = addRecord(ctx.dataDir, `${marker} one`, { title: 'Record One', filename: 'one.txt' });
    const r2 = addRecord(ctx.dataDir, `${marker} two`, { title: 'Record Two', filename: 'two.txt' });
    const ipA = '203.0.113.10';
    const ipB = '203.0.113.11';

    const first = await httpRequest(ctx.base, `/api/records/${r1.id}`, {
      headers: { 'X-Forwarded-For': ipA, 'User-Agent': 'context-runner-test/1.0' },
    });
    assert.equal(first.status, 200);
    await waitFor(() => webhook.received.length === 1);
    const firstAlert = webhook.received[0].json;
    assert.equal(firstAlert.source, 'dustjacket');
    assert.equal(firstAlert.archive.archiveName, 'Closed Files Index');
    assert.equal(firstAlert.event.type, 'record.read');
    assert.equal(firstAlert.event.severity, 'high');
    assert.equal(firstAlert.event.data.recordId, r1.id);
    assert.equal(firstAlert.event.data.channel, 'api');
    assert.equal(firstAlert.event.ip, ipA);
    assert.match(firstAlert.text, /^\[Dustjacket · North Quay Records Office\] HIGH: Record "Record One" retrieved via api/);
    assert.match(firstAlert.text, new RegExp(`source=${ipA}`));
    assert.equal(webhook.received[0].raw.includes(marker), false, 'webhook must never contain payload content');

    // Same source + same record through another channel: logged, but deduplicated.
    const second = await httpRequest(ctx.base, `/records/${r1.id}/raw`, { headers: { 'X-Forwarded-For': ipA } });
    assert.equal(second.status, 200);
    await sleep(150);
    assert.equal(webhook.received.length, 1, 'dedupe window suppresses repeat alert');

    // Different record from the same source: new alert.
    const third = await httpRequest(ctx.base, `/records/${r2.id}/raw`, { headers: { 'X-Forwarded-For': ipA } });
    assert.equal(third.status, 200);
    await waitFor(() => webhook.received.length === 2);
    assert.equal(webhook.received[1].json.event.data.recordId, r2.id);
    assert.equal(webhook.received[1].json.event.data.channel, 'raw');

    // Same record from a different source: new alert.
    const fourth = await httpRequest(ctx.base, `/records/${r1.id}`, { headers: { 'X-Forwarded-For': ipB } });
    assert.equal(fourth.status, 200);
    await waitFor(() => webhook.received.length === 3);
    assert.equal(webhook.received[2].json.event.ip, ipB);
    assert.equal(webhook.received[2].json.event.data.channel, 'html');

    // Listings are low severity and never alert at the default threshold.
    const listing = await httpRequest(ctx.base, '/api/records', { headers: { 'X-Forwarded-For': ipA } });
    assert.equal(listing.status, 200);
    await sleep(150);
    assert.equal(webhook.received.length, 3);
    for (const delivery of webhook.received) {
      assert.equal(delivery.raw.includes(marker), false);
      assert.equal(delivery.json.event.data.content, undefined);
    }

    const overview = await httpRequest(ctx.base, '/api/admin/overview', { headers: authHeaders() });
    assert.equal(overview.json.totals.reads, 4, 'every read is logged even when the webhook is deduplicated');
    assert.equal(overview.json.totals.uniqueSources, 2);
    assert.equal(overview.json.totals.highEvents, 4);
    assert.equal(overview.json.records.find((record) => record.id === r1.id).reads, 3);
    assert.equal(overview.json.records.find((record) => record.id === r2.id).reads, 1);
    assert.equal(JSON.stringify(overview.json).includes(marker), false);
    assert.match(overview.json.webhook.lastDelivery.eventType, /record\.read/);
    assert.equal(overview.json.webhook.lastDelivery.ok, true);
  } finally {
    await ctx.close();
    await webhook.close();
  }
});

test('staff login, dashboard, operator API, alerts, and exports work behind their gates', async () => {
  const webhook = await startWebhookMock();
  const ctx = await startTestApp({
    DUSTJACKET_ALERT_WEBHOOK: webhook.url,
    DUSTJACKET_ALERT_MIN_SEVERITY: 'high',
  });
  const marker = 'STAFF-TEST-PAYLOAD-MARKER';
  try {
    const r1 = addRecord(ctx.dataDir, `${marker} one`, { title: 'Staff test one', filename: 'staff-one.txt' });
    const r2 = addRecord(ctx.dataDir, `${marker} two`, { title: '<b>Report</b> & notes', filename: 'staff-two.txt' });

    // Two reads from the same address on two records produce two alerts.
    await httpRequest(ctx.base, `/api/records/${r1.id}`);
    await httpRequest(ctx.base, `/records/${r2.id}/raw`);
    await waitFor(() => webhook.received.filter((entry) => entry.json?.event?.type === 'record.read').length === 2);

    // Signed-out surfaces.
    const noCookieExport = await httpRequest(ctx.base, '/admin/export');
    assert.equal(noCookieExport.status, 303);
    assert.equal(noCookieExport.headers.get('location'), '/admin');
    const unauth = await httpRequest(ctx.base, '/api/admin/overview');
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers.get('www-authenticate'), /Bearer/);
    const badBearer = await httpRequest(ctx.base, '/api/admin/overview', { headers: { Authorization: 'Bearer wrong-token-wrong-token' } });
    assert.equal(badBearer.status, 401);
    const noCookieCss = await httpRequest(ctx.base, '/assets/admin.css');
    assert.equal(noCookieCss.status, 404);

    // Form login: wrong token, then valid token.
    const wrongLogin = await httpRequest(ctx.base, '/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody('wrong-token'),
    });
    assert.equal(wrongLogin.status, 401);
    assert.match(wrongLogin.text, /not recognised/);
    assert.equal(cookieFrom(wrongLogin), null);

    const login = await httpRequest(ctx.base, '/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody(TEST_ADMIN_TOKEN),
    });
    assert.equal(login.status, 303);
    assert.equal(login.headers.get('location'), '/admin');
    const cookie = cookieFrom(login);
    assert.ok(cookie);
    assert.match(cookie.raw, /HttpOnly/);
    assert.match(cookie.raw, /SameSite=Strict/);
    assert.match(cookie.raw, /Path=\//);
    assert.match(cookie.raw, /Max-Age=43200/);
    assert.equal(cookie.raw.includes('; Secure'), false);
    assert.equal(login.text.includes(TEST_ADMIN_TOKEN), false, 'login response must not echo the token');
    const cookieHeaders = { Cookie: `dj_admin=${cookie.token}` };

    const dashboard = await httpRequest(ctx.base, '/admin', { headers: cookieHeaders });
    assert.equal(dashboard.status, 200);
    assert.match(dashboard.text, /\/assets\/admin\.css/);
    assert.match(dashboard.text, /Canary records/);
    assert.match(dashboard.text, /Staff test one/);
    assert.match(dashboard.text, /&lt;b&gt;Report&lt;\/b&gt; &amp; notes/);
    assert.equal(dashboard.text.includes('<b>Report</b>'), false, 'dashboard escapes record metadata');
    assert.equal(dashboard.text.includes(marker), false, 'dashboard never shows payload content');
    assert.equal(dashboard.text.toLowerCase().includes('getelementbyid'), false);
    assert.match(dashboard.text, /Send test alert/);
    assert.match(dashboard.text, /Download JSON export/);
    assert.equal((await httpRequest(ctx.base, '/assets/admin.css', { headers: cookieHeaders })).status, 200);

    // Tampered cookie is rejected everywhere.
    const tampered = { Cookie: `dj_admin=${tamperToken(cookie.token)}` };
    const tamperedPage = await httpRequest(ctx.base, '/admin', { headers: tampered });
    assert.match(tamperedPage.text, /Sign in to review access/);
    assert.equal((await httpRequest(ctx.base, '/assets/admin.css', { headers: tampered })).status, 404);
    assert.equal((await httpRequest(ctx.base, '/api/admin/overview', { headers: tampered })).status, 401);

    // Operator API with bearer (and cookie also works).
    const overview = await httpRequest(ctx.base, '/api/admin/overview', { headers: authHeaders() });
    assert.equal(overview.status, 200);
    assert.equal(overview.json.ok, true);
    assert.equal(overview.json.version, '1.0.0');
    assert.deepEqual(overview.json.archive, { orgName: 'North Quay Records Office', archiveName: 'Closed Files Index' });
    assert.equal(overview.json.webhook.configured, true);
    assert.equal(overview.json.webhook.kind, 'generic');
    assert.equal(overview.json.webhook.minSeverity, 'high');
    assert.equal(overview.json.webhook.dedupeSec, 600);
    assert.equal(overview.json.totals.records, 2);
    assert.equal(overview.json.totals.reads, 2);
    assert.equal(overview.json.totals.uniqueSources, 1);
    assert.equal(overview.json.totals.highEvents, 2);
    assert.equal(overview.json.records.length, 2);
    for (const record of overview.json.records) {
      assert.equal(record.reads, 1);
      assert.equal(record.uniqueSources, 1);
      assert.ok(record.lastReadAt);
      assert.equal('content' in record, false);
      assert.equal('contentFile' in record, false);
    }
    assert.equal(overview.json.events[0].type, 'record.read');
    assert.equal(overview.json.events.some((event) => event.severity === 'high'), true);
    const overviewRaw = JSON.stringify(overview.json);
    assert.equal(overviewRaw.includes(marker), false);
    assert.equal(overviewRaw.includes(TEST_ADMIN_TOKEN), false);
    const limited = await httpRequest(ctx.base, '/api/admin/overview?limit=1', { headers: authHeaders() });
    assert.equal(limited.json.events.length, 1);
    const cookieOverview = await httpRequest(ctx.base, '/api/admin/overview', { headers: cookieHeaders });
    assert.equal(cookieOverview.status, 200);

    // API test alert through bearer.
    const apiAlert = await httpRequest(ctx.base, '/api/admin/test-alert', { method: 'POST', headers: authHeaders() });
    assert.equal(apiAlert.status, 200);
    assert.equal(apiAlert.json.ok, true);
    assert.equal(apiAlert.json.sent, true);
    assert.equal(apiAlert.json.status, 200);
    assert.equal(apiAlert.json.lastDelivery.eventType, 'alert.test');
    await waitFor(() => webhook.received.some((entry) => entry.json?.event?.type === 'alert.test'));

    // Dashboard test alert through the cookie-authenticated form.
    const formAlert = await httpRequest(ctx.base, '/admin/test-alert', { method: 'POST', headers: cookieHeaders });
    assert.equal(formAlert.status, 303);
    assert.equal(formAlert.headers.get('location'), '/admin?notice=test-ok');
    const noticePage = await httpRequest(ctx.base, '/admin?notice=test-ok', { headers: cookieHeaders });
    assert.match(noticePage.text, /Test alert delivered to the configured webhook/);
    await waitFor(() => webhook.received.filter((entry) => entry.json?.event?.type === 'alert.test').length === 2);
    const noCookieTestAlert = await httpRequest(ctx.base, '/admin/test-alert', { method: 'POST' });
    assert.equal(noCookieTestAlert.status, 303);
    assert.equal(noCookieTestAlert.headers.get('location'), '/admin');

    // Exports via bearer and cookie, and via the browser-facing path.
    for (const [path, headers] of [
      ['/api/admin/export', authHeaders()],
      ['/api/admin/export', cookieHeaders],
      ['/admin/export', cookieHeaders],
    ]) {
      const exported = await httpRequest(ctx.base, path, { headers });
      assert.equal(exported.status, 200, path);
      assert.match(exported.headers.get('content-disposition'), /^attachment; filename="dustjacket-access-ledger-\d{8}T\d{6}Z\.json"$/);
      assert.equal(exported.json.version, '1.0.0');
      assert.equal(exported.json.archive.archiveName, 'Closed Files Index');
      assert.equal(exported.json.records.length, 2);
      assert.equal(exported.json.totals.reads, 2);
      assert.equal(exported.json.events.length, 2);
      assert.equal(exported.json.events[0].type, 'record.read', 'exports keep the ledger oldest-to-newest');
      const raw = JSON.stringify(exported.json);
      assert.equal(raw.includes(marker), false);
      assert.equal(raw.includes(TEST_ADMIN_TOKEN), false);
    }

    const unknownAdmin = await httpRequest(ctx.base, '/api/admin/nope', { headers: authHeaders() });
    assert.equal(unknownAdmin.status, 404);
    const wrongMethod = await httpRequest(ctx.base, '/api/admin/overview', { method: 'POST', headers: authHeaders() });
    assert.equal(wrongMethod.status, 405);

    // Sign out clears the cookie.
    const logout = await httpRequest(ctx.base, '/admin/logout', { method: 'POST', headers: cookieHeaders });
    assert.equal(logout.status, 303);
    assert.equal(logout.headers.get('location'), '/admin');
    const cleared = cookieFrom(logout);
    assert.ok(cleared);
    assert.match(cleared.raw, /Max-Age=0/);

    // Webhook payloads never contain content.
    for (const delivery of webhook.received) {
      assert.equal(delivery.raw.includes(marker), false);
    }
  } finally {
    await ctx.close();
    await webhook.close();
  }
});

test('branding is injected into rendered pages and trusted proxies set Secure cookies', async () => {
  const ctx = await startTestApp({
    DUSTJACKET_ORG_NAME: 'Quayside <Archive> & Co',
    DUSTJACKET_ARCHIVE_NAME: 'Box List & Index',
    DUSTJACKET_TRUST_PROXY: 'true',
    DUSTJACKET_COOKIE_SECURE: 'auto',
  });
  try {
    const record = addRecord(ctx.dataDir, 'PROXY-PAYLOAD-MARKER', { title: 'Box list', filename: 'box-list.txt' });
    const home = await httpRequest(ctx.base, '/', { headers: { 'X-Forwarded-For': '198.51.100.77' } });
    assert.equal(home.status, 200);
    assert.match(home.text, /Quayside &lt;Archive&gt; &amp; Co/);
    assert.match(home.text, /Box List &amp; Index/);
    assert.match(home.text, /<title>Box List &amp; Index · Quayside &lt;Archive&gt; &amp; Co<\/title>/);
    assert.equal(home.text.includes('North Quay'), false);
    assert.equal(home.text.includes('Closed Files Index'), false);

    const listing = await httpRequest(ctx.base, '/api/records', { headers: { 'X-Forwarded-For': '198.51.100.77' } });
    assert.deepEqual(listing.json.archive, { orgName: 'Quayside <Archive> & Co', archiveName: 'Box List & Index' });

    const read = await httpRequest(ctx.base, `/api/records/${record.id}`, { headers: { 'X-Forwarded-For': '198.51.100.77' } });
    assert.equal(read.json.record.content, 'PROXY-PAYLOAD-MARKER');

    const login = await httpRequest(ctx.base, '/admin/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Forwarded-For': '198.51.100.77',
        'X-Forwarded-Proto': 'https',
      },
      body: formBody(TEST_ADMIN_TOKEN),
    });
    assert.equal(login.status, 303);
    const secureCookie = cookieFrom(login);
    assert.ok(secureCookie);
    assert.match(secureCookie.raw, /; Secure/);

    const plainLogin = await httpRequest(ctx.base, '/admin/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Forwarded-For': '198.51.100.78',
        'X-Forwarded-Proto': 'http',
      },
      body: formBody(TEST_ADMIN_TOKEN),
    });
    assert.equal(plainLogin.status, 303);
    assert.equal(cookieFrom(plainLogin).raw.includes('; Secure'), false);

    const overview = await httpRequest(ctx.base, '/api/admin/overview', {
      headers: { ...authHeaders(), 'X-Forwarded-For': '198.51.100.78' },
    });
    assert.equal(overview.json.totals.reads, 1);
    const readEvent = overview.json.events.find((event) => event.type === 'record.read');
    assert.equal(readEvent.ip, '198.51.100.77');
    assert.equal(overview.json.archive.orgName, 'Quayside <Archive> & Co');
  } finally {
    await ctx.close();
  }
});

test('staff login attempts are rate limited per client address', async () => {
  const ctx = await startTestApp({ DUSTJACKET_TRUST_PROXY: 'true' });
  try {
    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Forwarded-For': '198.51.100.50',
    };
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await httpRequest(ctx.base, '/admin/login', { method: 'POST', headers, body: formBody('wrong-token') });
      assert.equal(response.status, 401, `attempt ${attempt + 1}`);
    }
    const blocked = await httpRequest(ctx.base, '/admin/login', { method: 'POST', headers, body: formBody(TEST_ADMIN_TOKEN) });
    assert.equal(blocked.status, 429);
    assert.match(blocked.text, /Too many sign-in attempts/);

    const otherAddress = await httpRequest(ctx.base, '/admin/login', {
      method: 'POST',
      headers: { ...headers, 'X-Forwarded-For': '198.51.100.51' },
      body: formBody(TEST_ADMIN_TOKEN),
    });
    assert.equal(otherAddress.status, 303);
  } finally {
    await ctx.close();
  }
});

test('missing payload files return a generic error and never leak internal paths', async () => {
  const ctx = await startTestApp();
  try {
    const marker = 'MISSING-FILE-PAYLOAD-MARKER';
    const record = addRecord(ctx.dataDir, marker, { title: 'Doomed record', filename: 'doomed.txt' });
    fs.rmSync(path.join(ctx.dataDir, 'dj-records', `${record.id}.txt`));

    const page = await httpRequest(ctx.base, `/records/${record.id}`);
    assert.equal(page.status, 500);
    assert.match(page.text, /Archive unavailable/);
    assert.equal(page.text.includes(marker), false);
    assert.equal(page.text.includes(ctx.dataDir), false);
    assert.equal(page.text.includes('content_missing'), false);

    const api = await httpRequest(ctx.base, `/api/records/${record.id}`);
    assert.equal(api.status, 500);
    assert.deepEqual(api.json, { ok: false, error: 'Archive unavailable.', code: 'archive_unavailable' });

    const raw = await httpRequest(ctx.base, `/records/${record.id}/raw`);
    assert.equal(raw.status, 500);
    assert.equal(raw.text.includes(marker), false);

    const overview = await httpRequest(ctx.base, '/api/admin/overview', { headers: authHeaders() });
    assert.equal(overview.json.totals.reads, 0, 'failed reads are not recorded as successful record reads');
  } finally {
    await ctx.close();
  }
});
