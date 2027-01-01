# HTTP API reference

All responses are JSON, HTML, or plain text as noted. API, raw-text, and asset
responses include `Cache-Control: no-store` and security headers. HTML pages
use:

```text
Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'
```

There is no JavaScript on any page. `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`,
`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy:
same-origin`, `X-Robots-Tag: noindex, nofollow, noarchive`, and a restrictive
`Permissions-Policy` are sent on responses. No CORS headers are offered.

Errors use:

```json
{ "ok": false, "error": "Human-readable message.", "code": "machine_code" }
```

## Conventions

- **Base URL** in examples: `http://localhost:8790`.
- **Record ids** match `^r-[a-f0-9]{8}$`.
- **Operator authentication**: `Authorization: Bearer <staff-token>` or the
  `dj_admin` cookie set by the staff sign-in form. The staff token is in
  `<dataDir>/dj-admin-token.txt` or `DUSTJACKET_ADMIN_TOKEN`.
- **Staff cookie**: signed `v1.<expiry>.<nonce>.<hmac>`, `HttpOnly`,
  `SameSite=Strict`, `Path=/`, `Max-Age=43200` (12 hours), and `Secure` when
  `DUSTJACKET_COOKIE_SECURE` is `true` or TLS is detected (direct, or
  `X-Forwarded-Proto: https` when `DUSTJACKET_TRUST_PROXY=true`).
- **Form bodies** for `/admin/login` use
  `application/x-www-form-urlencoded` with a `token` field (4 KiB limit).
- **Client address**: socket address by default. With
  `DUSTJACKET_TRUST_PROXY=true`, the first value of `X-Forwarded-For` is used;
  the included Caddyfile overwrites that header. Do not enable proxy trust
  unless your proxy does the same.

## Page and static routes

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/` (or `/index.html`) | Public Closed Files Index. Logs `archive.listed`. |
| `GET` | `/records/<id>` | Reading-room page with escaped payload. Logs `record.read` (`html`). 404 page if unknown. |
| `GET` | `/records/<id>/raw` | Exact payload as `text/plain; charset=utf-8` with `Content-Disposition: inline; filename="…"`. Logs `record.read` (`raw`). 404 text if unknown. |
| `GET` | `/api/records` | Metadata-only JSON index. Logs `archive.listed`. |
| `GET` | `/api/records/<id>` | Full JSON record including exact `content`. Logs `record.read` (`api`). 404 JSON if unknown. |
| `GET` | `/admin` | Staff sign-in page when signed out; access ledger dashboard when a valid staff cookie is present. |
| `POST` | `/admin/login` | Form login (`token`). Success: 303 to `/admin` with `Set-Cookie: dj_admin=…`. Wrong token: 401 HTML. More than 20 attempts/minute per address: 429 HTML. |
| `POST` | `/admin/logout` | Clears the staff cookie and redirects 303 to `/admin`. |
| `POST` | `/admin/test-alert` | Staff cookie required. Sends a webhook test and redirects 303 to `/admin?notice=test-ok`, `test-unconfigured`, or `test-failed`. |
| `GET` | `/admin/export` | Staff cookie or bearer. Returns an export attachment; redirects 303 to `/admin` if unauthorized. |
| `GET` | `/assets/archive.css` | Public stylesheet. |
| `GET` | `/assets/favicon.svg` | Public icon. |
| `GET` | `/assets/admin.css` | Served only with a valid staff cookie; otherwise 404. |
| `GET` | `/healthz` | `200 {"ok":true}` (also supports `HEAD`). |
| `GET` | `/robots.txt` | Disallows all crawlers. |

Unknown non-API paths return a styled 404 page. Unknown `/api/*` paths return
JSON 404. Wrong methods on known routes return 405 JSON with an `Allow` header.

## Public JSON index

### `GET /api/records`

```json
{
  "ok": true,
  "archive": {
    "orgName": "North Quay Records Office",
    "archiveName": "Closed Files Index"
  },
  "records": [
    {
      "id": "r-1a2b3c4d",
      "title": "Continuity binder — unsent notes",
      "filename": "continuity-binder-1987.txt",
      "description": "Transferred from off-site storage; awaiting review by the duty archivist.",
      "bytes": 340,
      "sha256": "87e688e09b2fc52fa11b4c45c47da5e8c79bee2cf77cbb38a86f255e29586218",
      "createdAt": "2027-01-01T01:10:46.690Z"
    }
  ]
}
```

The index never contains payload content or internal file paths. `archive` uses
the configured cover names. Each request records a low-severity
`archive.listed` event; it does not trigger the default high-severity webhook.

### `GET /api/records/<id>`

```json
{
  "ok": true,
  "archive": { "orgName": "North Quay Records Office", "archiveName": "Closed Files Index" },
  "record": {
    "id": "r-1a2b3c4d",
    "title": "Continuity binder — unsent notes",
    "filename": "continuity-binder-1987.txt",
    "description": "Transferred from off-site storage; awaiting review by the duty archivist.",
    "bytes": 340,
    "sha256": "87e688e09b2fc52fa11b4c45c47da5e8c79bee2cf77cbb38a86f255e29586218",
    "createdAt": "2027-01-01T01:10:46.690Z",
    "contentType": "text/plain; charset=utf-8",
    "content": "…exact payload text…"
  }
}
```

This logs `record.read` with `channel: "api"`. Unknown ids return 404
`not_found` and are not logged as reads. If the payload file is missing or
unreadable, the response is 500 `archive_unavailable` with no internal path or
payload details.

### `GET /records/<id>/raw`

Returns the exact payload bytes as UTF-8 text with
`Content-Type: text/plain; charset=utf-8`,
`Content-Disposition: inline; filename="<sanitized name>"`,
`X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`. It logs
`record.read` with `channel: "raw"`.

### `GET /records/<id>`

Server-rendered reading-room page. Record metadata and payload are HTML-escaped;
the page is never script-executable. It logs `record.read` with
`channel: "html"`.

## Events

Events are appended to `<dataDir>/dj-events.jsonl` (mode `0600`). The in-memory
tail keeps the most recent 8,000 events for the dashboard and API. Each event:

```json
{
  "id": "8f1c2a4b6d8e0f12",
  "ts": "2027-01-01T00:10:00.000Z",
  "type": "record.read",
  "severity": "high",
  "ip": "203.0.113.9",
  "ua": "python-requests/2.32",
  "data": {
    "recordId": "r-1a2b3c4d",
    "title": "Continuity binder — unsent notes",
    "filename": "continuity-binder-1987.txt",
    "channel": "raw"
  },
  "summary": "Record \"Continuity binder — unsent notes\" retrieved via raw [continuity-binder-1987.txt]"
}
```

| Type | Severity | When |
| --- | --- | --- |
| `archive.listed` | `low` | `/` or `/api/records` viewed; `data: {channel, count}` |
| `record.read` | `high` | Any of the three record retrieval channels |
| `alert.test` | `info` | Synthetic event sent only to the webhook on a test action; not written to the ledger |

Payload content is never included in events, summaries, or webhook bodies.

## Alert delivery and deduplication

When `DUSTJACKET_ALERT_WEBHOOK` is configured, events at or above
`DUSTJACKET_ALERT_MIN_SEVERITY` (default `high`) are POSTed to it.
`record.read` alerts are deduplicated by `(source address, record id)` inside
`DUSTJACKET_ALERT_DEDUPE_SEC` (default 600; `0` disables dedupe). Dedupe only
suppresses the webhook; every read is still recorded. State is in-memory and
resets on restart. `lastDelivery` in the operator API records the latest
delivery attempt.

- **Slack** (`hooks.slack.com`): `{ "text": "…" }`
- **Discord** (`discord.com` / `discordapp.com`): `{ "content": "…" }`
- **Generic**: `{ "source": "dustjacket", "archive": {orgName, archiveName},
  "text": "…", "event": {…} }`

Example generic text:

```text
[Dustjacket · North Quay Records Office] HIGH: Record "Continuity binder — unsent notes" retrieved via raw [continuity-binder-1987.txt] source=203.0.113.9 record=r-1a2b3c4d via=raw at=2027-01-01T00:10:00.000Z
```

Slack and Discord receive the same `text`/`content` line. Delivery failures are
logged and shown in `lastDelivery`; they never block record retrieval.

## Operator API

`/api/admin/*` requires operator auth (`Authorization: Bearer <token>` or the
staff cookie). Without it: 401 JSON with `WWW-Authenticate: Bearer
realm="dustjacket-ledger"`.

### `GET /api/admin/overview?limit=100`

`limit` is clamped to 1–500 and controls the number of recent events returned.

```json
{
  "ok": true,
  "generatedAt": "2027-01-01T01:20:00.000Z",
  "now": 1798766400000,
  "version": "1.0.0",
  "uptimeSec": 120,
  "archive": { "orgName": "North Quay Records Office", "archiveName": "Closed Files Index" },
  "webhook": {
    "configured": true,
    "kind": "generic",
    "minSeverity": "high",
    "dedupeSec": 600,
    "lastDelivery": {
      "at": "2027-01-01T01:15:00.000Z",
      "ok": true,
      "status": 200,
      "eventType": "record.read",
      "error": null
    }
  },
  "totals": {
    "records": 2,
    "reads": 4,
    "uniqueSources": 2,
    "highEvents": 4
  },
  "records": [
    {
      "id": "r-1a2b3c4d",
      "title": "Continuity binder — unsent notes",
      "filename": "continuity-binder-1987.txt",
      "description": "Transferred from off-site storage; awaiting review by the duty archivist.",
      "bytes": 340,
      "sha256": "…",
      "createdAt": "2027-01-01T01:10:46.690Z",
      "reads": 3,
      "uniqueSources": 2,
      "lastReadAt": "2027-01-01T01:15:00.000Z"
    }
  ],
  "events": [ /* newest first, up to limit; event objects as above */ ]
}
```

`totals.highEvents` counts retained events at `high` or `critical` severity (and
matches `totals.reads` unless other high events are added later). Record reads
and stats do not include payload content. `webhook.kind` is `slack`, `discord`,
`generic`, or `none`. `lastDelivery` is `null` before the first delivery attempt.

### `GET /api/admin/export`

Returns an attachment named
`dustjacket-access-ledger-YYYYMMDDTHHMMSSZ.json`:

```json
{
  "exportedAt": "2027-01-01T01:20:00.000Z",
  "version": "1.0.0",
  "archive": { "orgName": "North Quay Records Office", "archiveName": "Closed Files Index" },
  "totals": { "records": 2, "reads": 4, "uniqueSources": 2, "highEvents": 4 },
  "records": [ /* same per-record stats as overview; no content */ ],
  "events": [ /* retained events, oldest to newest */ ]
}
```

The browser-facing `GET /admin/export` returns the same document for a
cookie-authenticated operator. Payload content is never included; the payload
files remain in `<dataDir>/dj-records/` (use `dustjacket export` for planting
copies elsewhere).

### `POST /api/admin/test-alert`

Sends a synthetic `alert.test` event to the configured webhook even if it is
below the minimum severity. Returns HTTP 200:

```json
{
  "ok": true,
  "sent": true,
  "status": 200,
  "error": null,
  "lastDelivery": { "at": "…", "ok": true, "status": 200, "eventType": "alert.test", "error": null }
}
```

Without a configured webhook: `{ "ok": false, "sent": false, "error":
"DUSTJACKET_ALERT_WEBHOOK is not configured", … }`. The staff dashboard uses a
form POST to `/admin/test-alert`, which calls the same delivery and redirects
with a notice code.

## Status and error summary

| Status | Typical code | Meaning |
| --- | --- | --- |
| 200 | — | Success |
| 303 | — | Form redirect after login/logout/test alert |
| 400 | `request_aborted` | Client aborted a request body |
| 401 | `unauthorized` | Missing/invalid operator bearer credential on `/api/admin/*`; HTML 401 on bad staff login |
| 404 | `not_found` | Unknown record, path, or admin endpoint |
| 405 | `method_not_allowed` | Wrong HTTP method; see `Allow` header |
| 413 | `payload_too_large` | Login form body exceeded 4 KiB |
| 429 | — | Staff login rate limit (20/minute/address); HTML page |
| 500 | `archive_unavailable`, `internal_error` | Library or server failure; details are logged server-side only |

## Quick walkthrough

```sh
BASE=http://localhost:8790

# Metadata index.
curl -sS "$BASE/api/records"

# Retrieve a record (triggers a high-severity event and, if configured, a webhook).
curl -sS "$BASE/api/records/r-1a2b3c4d"
curl -sS "$BASE/records/r-1a2b3c4d/raw"

# Operator API.
TOKEN=$(cat data/dj-admin-token.txt)
curl -sS "$BASE/api/admin/overview?limit=20" -H "Authorization: Bearer $TOKEN"
curl -sS "$BASE/api/admin/export" -H "Authorization: Bearer $TOKEN" -o dustjacket-ledger.json
curl -sS -X POST "$BASE/api/admin/test-alert" -H "Authorization: Bearer $TOKEN"

# Staff cookie login via curl.
curl -sS -i -c jar -X POST "$BASE/admin/login" --data-urlencode "token=$TOKEN"
curl -sS -b jar "$BASE/admin" | head
```
