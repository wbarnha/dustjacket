import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Alerter } from '../src/alerter.mjs';
import { summarizeEvent, severityAtLeast } from '../src/events.mjs';

const event = {
  id: 'evt-1',
  ts: '2027-01-01T00:00:00.000Z',
  type: 'record.read',
  severity: 'high',
  summary: 'Record "Continuity binder" retrieved via api [binder.txt]',
  data: { recordId: 'r-0123abcd', title: 'Continuity binder', filename: 'binder.txt', channel: 'api' },
  ip: '203.0.113.9',
  ua: 'test-agent',
};

test('event summaries and severity ordering are predictable and content-free', () => {
  assert.match(summarizeEvent('record.read', { title: 'Binder', recordId: 'r-0123abcd', filename: 'binder.txt', channel: 'raw' }), /Record "Binder" retrieved via raw/);
  assert.match(summarizeEvent('archive.listed', { count: 7, channel: 'api' }), /7 record\(s\).*api/);
  assert.equal(summarizeEvent('alert.test', {}), 'Operator test alert from the access ledger');
  assert.equal(summarizeEvent('custom.event', {}), 'Custom Event');
  assert.equal(severityAtLeast('high', 'high'), true);
  assert.equal(severityAtLeast('low', 'high'), false);
});

test('payload shapes for Slack, Discord, and generic webhooks', () => {
  const slack = new Alerter({ webhook: 'https://hooks.slack.com/services/T/B/X', minSeverity: 'high', orgName: 'Archive Org', archiveName: 'Closed Files' });
  assert.equal(slack.kind, 'slack');
  const slackPayload = slack.buildPayload(event);
  assert.deepEqual(Object.keys(slackPayload), ['text']);
  assert.match(slackPayload.text, /^\[Dustjacket · Archive Org\] HIGH: Record "Continuity binder"/);
  assert.match(slackPayload.text, /source=203\.0\.113\.9/);
  assert.match(slackPayload.text, /record=r-0123abcd/);
  assert.match(slackPayload.text, /via=api/);

  const discord = new Alerter({ webhook: 'https://discord.com/api/webhooks/1/x', minSeverity: 'high', orgName: 'Archive Org', archiveName: 'Closed Files' });
  assert.equal(discord.kind, 'discord');
  assert.deepEqual(Object.keys(discord.buildPayload(event)), ['content']);

  const generic = new Alerter({ webhook: 'https://alerts.example.test/hook', minSeverity: 'high', orgName: 'Archive Org', archiveName: 'Closed Files' });
  assert.equal(generic.kind, 'generic');
  const payload = generic.buildPayload(event);
  assert.equal(payload.source, 'dustjacket');
  assert.equal(payload.archive.archiveName, 'Closed Files');
  assert.equal(payload.event.type, 'record.read');
  assert.equal(payload.event.severity, 'high');
  assert.equal(payload.event.data.recordId, 'r-0123abcd');
  assert.equal(JSON.stringify(payload).includes('content'), false, 'payload must not add record content');
});

test('notify filters by webhook presence and severity', async () => {
  const silent = new Alerter({ webhook: '', minSeverity: 'high', orgName: 'Org', archiveName: 'Archive' });
  assert.equal(silent.configured, false);
  assert.equal(silent.notify(event), null);
  const result = await silent.test();
  assert.equal(result.sent, false);
  assert.match(result.error, /DUSTJACKET_ALERT_WEBHOOK is not configured/);

  const picky = new Alerter({ webhook: 'https://alerts.example.test/hook', minSeverity: 'critical', orgName: 'Org', archiveName: 'Archive' });
  assert.equal(picky.notify(event), null, 'high is below a critical threshold');
  assert.equal(picky.shouldSend({ ...event, severity: 'critical' }), true);
});

test('delivery handles success, HTTP failure, and network failure', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/fail') {
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end('maintenance');
      return;
    }
    res.writeHead(204);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const good = new Alerter({ webhook: `http://127.0.0.1:${port}/ok`, minSeverity: 'high', orgName: 'Org', archiveName: 'Archive' });
    const delivered = await good.test();
    assert.equal(delivered.sent, true);
    assert.equal(delivered.ok, true);
    assert.equal(delivered.status, 204);
    assert.equal(good.lastWebhook.ok, true);

    const failing = new Alerter({ webhook: `http://127.0.0.1:${port}/fail`, minSeverity: 'high', orgName: 'Org', archiveName: 'Archive' });
    const failed = await failing.test();
    assert.equal(failed.sent, true);
    assert.equal(failed.ok, false);
    assert.equal(failed.status, 503);
    assert.match(failed.error, /HTTP 503/);
    assert.equal(failing.lastWebhook.ok, false);

    const unreachable = new Alerter({ webhook: 'http://127.0.0.1:1/hook', minSeverity: 'high', orgName: 'Org', archiveName: 'Archive', timeoutMs: 800 });
    const offline = await unreachable.test();
    assert.equal(offline.sent, true);
    assert.equal(offline.ok, false);
    assert.equal(offline.status, null);
    assert.ok(offline.error);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
