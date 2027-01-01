const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ESCAPES[character]);
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function formatUtc(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

function formatUptime(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  if (safe < 60) return `${safe}s`;
  if (safe < 3600) return `${Math.floor(safe / 60)}m ${safe % 60}s`;
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  return days > 0 ? `${days}d ${hours}h` : `${hours}h ${Math.floor((safe % 3600) / 60)}m`;
}

function layout({ meta, title, body, aside = 'Schedule R-14 · Access monitored', extraCss = [], bodyClass = 'page-public', home = '/' }) {
  const css = ['/assets/archive.css', ...extraCss].map((href) => `<link rel="stylesheet" href="${href}" />`).join('\n    ');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light" />
    <meta name="robots" content="noindex, nofollow" />
    <title>${escapeHtml(title)}</title>
    <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml" />
    ${css}
  </head>
  <body class="${escapeHtml(bodyClass)}">
    <div class="shell">
      <header class="masthead">
        <a class="brand" href="${home}" aria-label="${escapeHtml(meta.orgName)}">
          <img src="/assets/favicon.svg" width="40" height="40" alt="" />
          <span class="brand-text">
            <span class="brand-org">${escapeHtml(meta.orgName)}</span>
            <span class="brand-sub">${escapeHtml(meta.archiveName)}</span>
          </span>
        </a>
        <span class="masthead-aside">${escapeHtml(aside)}</span>
      </header>
      ${body}
      <footer class="site-footer">
        <span>${escapeHtml(meta.orgName)}</span>
        <span>Records access · Schedule R-14</span>
      </footer>
    </div>
  </body>
</html>
`;
}

export function renderIndex(meta, records) {
  const count = records.length;
  const items = records
    .map((record) => {
      const id = encodeURIComponent(record.id);
      return `        <li class="record-row">
          <div class="record-main">
            <p class="record-ref">${escapeHtml(record.id)} <span aria-hidden="true">·</span> ${escapeHtml(formatBytes(record.bytes))} <span aria-hidden="true">·</span> Transferred ${escapeHtml(formatUtc(record.createdAt))}</p>
            <h3><a href="/records/${id}">${escapeHtml(record.title)}</a></h3>
            <p class="record-desc">${escapeHtml(record.description)}</p>
            <p class="record-file">${escapeHtml(record.filename)}</p>
          </div>
          <div class="record-actions">
            <a class="btn btn-primary" href="/records/${id}">Open record</a>
            <a class="btn btn-quiet" href="/records/${id}/raw">Plain text</a>
          </div>
        </li>`;
    })
    .join('\n');

  const body = `<main class="wrap">
      <section class="hero">
        <p class="eyebrow">Closed files · Transferred records</p>
        <h1>${escapeHtml(meta.archiveName)}</h1>
        <p class="lede">Closed records held by the ${escapeHtml(meta.orgName)} are listed below. Access is logged under Schedule R-14.</p>
      </section>

      <section class="panel records-panel" aria-labelledby="records-heading">
        <div class="panel-head">
          <div>
            <p class="kicker">Reading room</p>
            <h2 id="records-heading">Available records</h2>
          </div>
          <span class="pill">${count} file${count === 1 ? '' : 's'}</span>
        </div>
        ${
          count === 0
            ? '<p class="empty">No records have been transferred to this index yet.</p>'
            : `<ul class="record-list">\n${items}\n        </ul>`
        }
      </section>

      <p class="fineprint">Machine-readable index: <a href="/api/records">/api/records</a>. Plain-text copies are provided for accessibility.</p>
    </main>`;

  return layout({ meta, title: `${meta.archiveName} · ${meta.orgName}`, body });
}

export function renderRecord(meta, record, content) {
  const id = encodeURIComponent(record.id);
  const body = `<main class="wrap wrap-narrow">
      <p class="crumbs"><a href="/"><span aria-hidden="true">←</span> Back to the index</a></p>

      <article class="panel document-card">
        <header class="document-head">
          <p class="eyebrow">Closed file · ${escapeHtml(record.id)}</p>
          <h1>${escapeHtml(record.title)}</h1>
          <p class="lede">${escapeHtml(record.description)}</p>
          <dl class="meta-grid">
            <div><dt>File name</dt><dd>${escapeHtml(record.filename)}</dd></div>
            <div><dt>Size</dt><dd>${escapeHtml(formatBytes(record.bytes))}</dd></div>
            <div><dt>Transferred</dt><dd>${escapeHtml(formatUtc(record.createdAt))}</dd></div>
            <div><dt>Reference</dt><dd>${escapeHtml(record.id)}</dd></div>
          </dl>
          <div class="document-actions">
            <a class="btn btn-primary" href="/records/${id}/raw">Plain-text copy</a>
            <a class="btn btn-quiet" href="/api/records/${id}">JSON</a>
          </div>
        </header>
        <div class="document-body">
          <pre class="record-body">${escapeHtml(content)}</pre>
        </div>
        <footer class="document-foot">Retrieved records are logged under Schedule R-14.</footer>
      </article>
    </main>`;

  return layout({ meta, title: `${record.title} · ${meta.archiveName}`, body });
}

export function renderNotFound(meta) {
  const body = `<main class="wrap wrap-narrow">
      <section class="panel message-card">
        <p class="eyebrow">No matching file</p>
        <h1>Record not found</h1>
        <p class="lede">That record is not held in the ${escapeHtml(meta.archiveName)}. It may have been returned to its originating office.</p>
        <p class="message-actions"><a class="btn btn-primary" href="/">Return to the index</a></p>
      </section>
    </main>`;
  return layout({ meta, title: `Record not found · ${meta.archiveName}`, body });
}

export function renderLogin(meta, { error = null } = {}) {
  const body = `<main class="wrap wrap-narrow staff-login">
      <section class="panel login-card">
        <p class="eyebrow">Records office · Staff access</p>
        <h1>Access ledger</h1>
        <p class="lede">Sign in to review access to this archive. Staff sessions expire after twelve hours.</p>
        <form class="login-form" method="post" action="/admin/login">
          <label for="token">Operator token</label>
          <input id="token" name="token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Enter operator token" required autofocus />
          ${error ? `<p class="form-error" role="alert">${escapeHtml(error)}</p>` : ''}
          <button class="btn btn-primary btn-block" type="submit">Open ledger</button>
        </form>
        <p class="fineprint">Authorised staff only. Sign-in attempts are rate limited.</p>
      </section>
    </main>`;

  return layout({
    meta,
    title: `Access ledger · ${meta.orgName}`,
    body,
    aside: 'Staff area',
    bodyClass: 'page-staff',
    home: '/admin',
  });
}

const NOTICES = {
  'test-ok': { tone: 'ok', text: 'Test alert delivered to the configured webhook.' },
  'test-unconfigured': { tone: 'warn', text: 'No webhook is configured. Set DUSTJACKET_ALERT_WEBHOOK and restart to receive alerts.' },
  'test-failed': { tone: 'error', text: 'Test alert failed. Check the server log and webhook settings.' },
};

function severityBadge(severity) {
  const safe = ['info', 'low', 'medium', 'high', 'critical'].includes(severity) ? severity : 'info';
  return `<span class="badge badge-${safe}">${escapeHtml(safe)}</span>`;
}

export function renderDashboard(meta, data, { notice = null } = {}) {
  const noticeInfo = notice && NOTICES[notice] ? NOTICES[notice] : null;
  const noticeHtml = noticeInfo
    ? `<div class="notice notice-${noticeInfo.tone}" role="status">${escapeHtml(noticeInfo.text)}</div>`
    : '';

  const recordsRows = data.records.length === 0
    ? '<tr><td colspan="5" class="empty-cell">No records are stored in this archive yet. Import payload files with the CLI.</td></tr>'
    : data.records
        .map((record) => `            <tr>
              <td class="mono">${escapeHtml(record.id)}</td>
              <td><span class="cell-title">${escapeHtml(record.title)}</span><span class="cell-sub">${escapeHtml(record.filename)} · ${escapeHtml(formatBytes(record.bytes))}</span></td>
              <td class="num">${escapeHtml(String(record.reads))}</td>
              <td class="num">${escapeHtml(String(record.uniqueSources))}</td>
              <td class="nowrap">${record.lastReadAt ? escapeHtml(formatUtc(record.lastReadAt)) : '<span class="muted">—</span>'}</td>
            </tr>`)
        .join('\n');

  const eventRows = data.events.length === 0
    ? '<tr><td colspan="4" class="empty-cell">No events have been recorded yet.</td></tr>'
    : data.events
        .map((event) => `            <tr>
              <td class="nowrap muted">${escapeHtml(formatUtc(event.ts))}</td>
              <td>${severityBadge(event.severity)}</td>
              <td><span class="cell-title">${escapeHtml(event.summary)}</span><span class="cell-sub">${escapeHtml(event.type)}${event.ip ? ` · ${escapeHtml(event.ip)}` : ''}</span></td>
              <td class="mono muted">${escapeHtml(event.ip || '—')}</td>
            </tr>`)
        .join('\n');

  const delivery = data.webhook.lastDelivery;
  const deliveryText = delivery
    ? `${delivery.ok ? 'Delivered' : 'Failed'}${delivery.status ? ` · HTTP ${delivery.status}` : ''} · ${formatUtc(delivery.at)}${delivery.error ? ` — ${delivery.error}` : ''}`
    : 'No delivery yet';

  const body = `<main class="wrap">
      ${noticeHtml}
      <section class="admin-hero">
        <div>
          <p class="eyebrow">Operator view · Live telemetry</p>
          <h1>Access ledger</h1>
          <p class="lede">Reads of canary records held by <strong>${escapeHtml(meta.archiveName)}</strong>. A read returns an operator-supplied context-bomb payload and fires the alert webhook once per source within the dedupe window.</p>
        </div>
        <div class="admin-meta">
          <div><span class="meta-label">Archive</span><span class="mono">${escapeHtml(meta.archiveName)}</span></div>
          <div><span class="meta-label">Uptime</span><span class="mono">${escapeHtml(formatUptime(data.uptimeSec))}</span></div>
          <div><span class="meta-label">Version</span><span class="mono">v${escapeHtml(data.version)}</span></div>
        </div>
      </section>

      <section class="metric-grid" aria-label="Summary">
        <article class="metric"><p class="metric-label">Records</p><p class="metric-value">${escapeHtml(String(data.totals.records))}</p><p class="metric-sub">payload files in the archive</p></article>
        <article class="metric"><p class="metric-label">Record reads</p><p class="metric-value">${escapeHtml(String(data.totals.reads))}</p><p class="metric-sub">HTML, plain-text and JSON retrievals</p></article>
        <article class="metric"><p class="metric-label">Unique sources</p><p class="metric-value">${escapeHtml(String(data.totals.uniqueSources))}</p><p class="metric-sub">distinct addresses that read a record</p></article>
        <article class="metric${data.totals.reads > 0 ? ' metric-alert' : ''}"><p class="metric-label">High-signal events</p><p class="metric-value">${escapeHtml(String(data.totals.highEvents))}</p><p class="metric-sub">reads and above in the retained ledger</p></article>
      </section>

      <section class="panel admin-panel" aria-labelledby="records-heading">
        <div class="panel-head">
          <div><p class="kicker">Payload library</p><h2 id="records-heading">Canary records</h2></div>
          <span class="pill">${escapeHtml(String(data.totals.records))} record${data.totals.records === 1 ? '' : 's'}</span>
        </div>
        <div class="table-wrap">
          <table class="data-table" aria-label="Canary records">
            <thead><tr><th scope="col">Reference</th><th scope="col">Record</th><th scope="col">Reads</th><th scope="col">Sources</th><th scope="col">Last read</th></tr></thead>
            <tbody>
${recordsRows}
            </tbody>
          </table>
        </div>
      </section>

      <div class="admin-columns">
        <section class="panel admin-panel" aria-labelledby="events-heading">
          <div class="panel-head">
            <div><p class="kicker">Ledger tail</p><h2 id="events-heading">Recent events</h2></div>
            <span class="pill">${escapeHtml(String(data.events.length))} shown</span>
          </div>
          <div class="table-wrap">
            <table class="data-table data-table-events" aria-label="Recent events">
              <thead><tr><th scope="col">Time</th><th scope="col">Severity</th><th scope="col">Event</th><th scope="col">Source</th></tr></thead>
              <tbody>
${eventRows}
              </tbody>
            </table>
          </div>
        </section>

        <aside class="panel admin-panel ops-panel" aria-labelledby="ops-heading">
          <div class="panel-head">
            <div><p class="kicker">Plumbing</p><h2 id="ops-heading">Alerts &amp; exports</h2></div>
          </div>
          <dl class="kv-list">
            <dt>Webhook</dt>
            <dd>${data.webhook.configured ? `${escapeHtml(data.webhook.kind)} webhook · minimum severity ${escapeHtml(data.webhook.minSeverity)}` : 'Not configured — reads stay in this ledger and the server log'}</dd>
            <dt>Dedupe window</dt>
            <dd>${escapeHtml(String(data.webhook.dedupeSec))} seconds per source and record</dd>
            <dt>Last delivery</dt>
            <dd>${escapeHtml(deliveryText)}</dd>
          </dl>
          <div class="ops-actions">
            <form method="post" action="/admin/test-alert"><button class="btn btn-primary" type="submit">Send test alert</button></form>
            <a class="btn btn-quiet" href="/admin/export">Download JSON export</a>
          </div>
          <div class="ops-footer">
            <a class="text-link" href="/admin">Refresh ledger</a>
            <form method="post" action="/admin/logout"><button class="text-link text-link-button" type="submit">Sign out</button></form>
          </div>
        </aside>
      </div>
    </main>`;

  return layout({
    meta,
    title: `Access ledger · ${meta.orgName}`,
    body,
    aside: 'Staff area',
    extraCss: ['/assets/admin.css'],
    bodyClass: 'page-admin',
    home: '/admin',
  });
}

export function renderErrorPage(meta, status, title, message) {
  const body = `<main class="wrap wrap-narrow">
      <section class="panel message-card">
        <p class="eyebrow">Error ${escapeHtml(String(status))}</p>
        <h1>${escapeHtml(title)}</h1>
        <p class="lede">${escapeHtml(message)}</p>
      </section>
    </main>`;
  return layout({ meta, title: `${title} · ${meta.archiveName}`, body });
}
