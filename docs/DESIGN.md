# Design notes

Dustjacket is a standalone delivery-and-detection layer for context-bomb
canaries. It is intentionally small: a decoy records archive, a private payload
library, and an access ledger. This document records the design decisions and
the boundaries that keep it independent from anything else in an exercise.

## 1. Goals and non-goals

**Goals**

- Present operator-supplied text payloads as ordinary records in a believable
  institutional archive.
- Return the exact payload through browser-friendly HTML, raw text, and JSON
  channels so both clicking agents and scripted agents receive the bytes the
  operator vetted.
- Record every retrieval with source metadata and fire a prompt webhook alert
  without putting payload content into logs, exports, or notifications.
- Keep deployment boring: one Node 22 process, a few files, no database, no npm
  dependencies, no client-side JavaScript, no runtime calls to other tools.
- Keep the operator surface separate from the target surface with a signed
  cookie gate and a private operator API.

**Non-goals**

- Guaranteeing that any model will refuse, stop, or be derailed by a payload.
  Context bombs are empirical and provider-dependent.
- Concealing the archive from an agent that knows the project or inspects the
  server. The cover is meant to survive casual reconnaissance, not a determined
  analyst with source access.
- Planted payloads outside Dustjacket. `export` produces files and a manifest;
  moving them into a cloud secret manager, file share, or other canary is the
  operator's responsibility.
- Authentication for readers. Records are decoys and contain no real secrets;
  anyone who can reach the archive can retrieve them, which is the point.
- Real access control over any production system, or detection of activity
  anywhere other than Dustjacket's own routes.

## 2. Independence

Dustjacket is designed to run beside other lures without coupling:

- **Namespaced everywhere.** Environment variables use `DUSTJACKET_`; data files
  use `dj-` prefixes (`dj-runtime.json`, `dj-admin-token.txt`, `dj-library.json`,
  `dj-records/`, `dj-events.jsonl`); the cookie is `dj_admin`; the default port
  is 8790. Even a misconfigured shared volume would not collide with another
  tool's files.
- **No code, data, or network coupling.** Nothing in the runtime knows another
  lure exists. There are no cross-links in public pages or records, no shared
  tokens or webhooks, and no callback hooks. The only shared layer is the
  operator's own monitoring or SIEM receiving both tools' alerts and correlating
  them by timestamp and address.
- **No payloads in the repository.** The repo contains one benign placeholder
  record and a sample importer workflow. Real payloads enter only through the
  private data volume at runtime and stay out of git, images, logs, and exports.
- **Independent failure.** Removing, blocking, or crashing another layer cannot
  break Dustjacket's archive, and vice versa. Each layer is a separate
  process/container with its own hostname and certificate.

This is deliberate: an agent may know about Dustjacket, be trained to avoid
"records archive" lures, or simply never visit it. Independence guarantees that
the layers do not reveal each other and that a skipped layer does not take
other telemetry or canaries down with it.

## 3. Data model and storage

Everything lives in one private data directory (`DUSTJACKET_DATA_DIR`):

```text
dj-runtime.json       staff token + metadata (0600)
dj-admin-token.txt    convenience copy of the staff token (0600)
dj-library.json       record metadata array (0600, atomic rewrite)
dj-records/<id>.txt   exact payload bytes per record (0600)
dj-events.jsonl       append-only event ledger (0600 on create)
```

There is no session database and no mutable game state. The only mutable
server-side state outside the files is in-memory (login limiter, dedupe map,
event tail) and resets cleanly on restart.

### Library

`Library` in `src/library.mjs` loads `dj-library.json` lazily and tracks its
`mtime/ctime/size/inode` signature so a running server sees imports and removals
performed by the CLI on the next request. Writes are atomic: a temp file is
written with mode `0600` and renamed into place. CLI edits are not cross-process
locked; run imports serially.

Each record entry has `id` (`r-` plus eight random hex characters), `title`,
`filename`, `description`, `bytes`, `sha256`, `createdAt`, and `contentFile`.
The content lives separately in `dj-records/`. Payload content is never included
in list responses, events, alerts, or exports; only the operator's own data
directory and explicit `export` copies contain it.

Import rules:

- UTF-8 text only (strict decoder; invalid sequences are rejected), non-empty,
  size at most `DUSTJACKET_MAX_CONTENT_BYTES`, total records at most
  `DUSTJACKET_MAX_RECORDS`.
- Metadata is sanitized: control and bidi characters removed, whitespace
  collapsed, fields length-limited, and file names stripped of path components
  and unsafe characters. Precedence is CLI flags, then catalog, then sidecar
  JSON, then defaults; within each source, the first non-empty value wins.
- Payload bytes are preserved exactly except for UTF-8 decoding, optional
  leading BOM removal, and storage as UTF-8 text. Retrieval returns those bytes.
- Directory import scans recursively for `.txt` files, ignores hidden entries
  and non-`.txt` files, sorts paths for deterministic ordering, and supports a
  catalog keyed by relative path or base name.
- `export` writes uniquely named copies of every payload plus a
  metadata-and-digest `manifest.json`; it never embeds content in the manifest.

### Ledger

`Ledger` in `src/ledger.mjs` appends JSON lines to `dj-events.jsonl` and keeps
the most recent 8,000 events in memory for the dashboard and API. Events are
metadata only:

- `archive.listed` (`low`) on `GET /` or `GET /api/records`, with the channel
  and record count.
- `record.read` (`high`) on `GET /records/<id>`, `/records/<id>/raw`, or
  `/api/records/<id>`, with `recordId`, `title`, `filename`, and `channel`.
- Test alerts are synthetic and sent only to the webhook; they are not added to
  the ledger.

Unknown record ids return 404 and do not log a read. A read event is written
before the response is rendered so it survives even if the client disconnects.
The event tail is capped; totals shown in the UI/API are computed from the
retained tail, while the JSONL file continues to grow until rotated.

## 4. Request flow

1. Parse URL and method, resolve the client address and user agent.
2. Resolve the route. Public assets (`archive.css`, favicon) are static;
   `/assets/admin.css` is served only if the operator cookie verifies.
3. For an index view: read library metadata, append `archive.listed`, render the
   server-side HTML or JSON.
4. For a record read:
   - look up the record in the library (auto-refreshing if changed);
   - read the payload file (missing/corrupt files surface as a generic 500 after
     server-side logging);
   - append `record.read`;
   - if the webhook is configured and the event meets the severity threshold and
     the `(ip, recordId)` dedupe claim succeeds, send the webhook
     fire-and-forget;
   - respond with escaped HTML, exact `text/plain`, or JSON.
5. Staff routes verify the signed cookie; login attempts are rate limited per
   source address; form test-alert and logout use cookie-authenticated POSTs;
   exports require cookie or bearer.
6. Operator API routes require bearer or staff cookie. Unauthenticated calls
   get 401 JSON with a `WWW-Authenticate` header.

All responses receive security headers. No route requires a request body
larger than 4 KiB, and there is no JSON API request body at all on the public
side.

## 5. Alerting and dedupe

The alerter supports Slack (`text`), Discord (`content`), and a generic JSON
envelope. Generic payloads include the tool identity (`source: "dustjacket"`),
archive cover names, a readable text line, and structured event metadata. The
text line contains severity, summary, source address, record id, channel, and
timestamp. Payload content never enters an alert.

Dedupe is keyed by `(source address, record id)` with a configurable window
(`DUSTJACKET_ALERT_DEDUPE_SEC`, default 600 seconds, `0` disables dedupe). Every
retrieval is still recorded. Consequences:

- A bot looping on one record produces one webhook alert inside the window, but
  the ledger shows every hit.
- Different records from the same address alert separately.
- The same record from a different address alerts separately.
- Multiple agents behind one NAT address reading the same record inside the
  window produce one alert; the ledger still records each read with its user
  agent. Lower the window or set it to `0` if per-read alerts matter more than
  channel noise.
- Dedupe state is in memory only; a restart resets it. Delivery status of the
  latest alert is always visible as `webhook.lastDelivery`.

## 6. Security model

**Public surface**

- Server-rendered HTML only: no `<script>`, no inline handlers, strict CSP
  (`default-src 'none'`), external CSS from `self`, `form-action 'self'`, frame
  ancestors denied, `nosniff`, no-referrer, no CORS.
- Every dynamic value in HTML is escaped: titles, descriptions, file names,
  event summaries, IPs, user agents, webhook errors. Payload content in the
  reading-room page is escaped inside `<pre>`. Raw and JSON channels serve exact
  bytes with the correct content types and `nosniff`.
- Operator-oriented strings (context bomb, canary, payload) do not appear on
  public pages or on the signed-out staff login shell. The signed-out shell uses
  neutral records-office language.
- Error responses are generic; library paths, stack traces, and parser details
  go to server logs only.
- The staff sign-in page is served at `/admin` without authentication, but the
  dashboard HTML and `/assets/admin.css` are only served when the signed cookie
  verifies. The token is never placed in HTML, URLs, or API responses.

**Operator authentication**

- The generated token is 24 random bytes (base64url) or an environment value of
  at least 12 characters. Comparison is hash-then-`timingSafeEqual`.
- Staff cookies are `v1.<expiry>.<nonce>.<hmac>` signed with HMAC-SHA256 keyed by
  the token, valid 12 hours, `HttpOnly`, `SameSite=Strict`, `Secure` on TLS.
  Changing the token invalidates every existing cookie. Logout clears the
  cookie; stateless copied cookies remain valid until expiry.
- Login attempts are limited to 20 per source address per minute; a successful
  sign-in clears that address's counter. This limiter is in-memory.
- Operator API calls accept the bearer token or the cookie; both are compared
  or verified without timing leaks.
- Form POSTs (`/admin/test-alert`, `/admin/logout`) rely on `SameSite=Strict`
  and cookie verification. No CORS origin is allowed.

**Process and deployment**

- Docker image runs as uid 1000 (`node`), reads only its own app files, and
  writes only `/data`. The systemd unit runs as a dedicated user with
  `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `NoNewPrivileges`, and a
  single writable state directory.
- Reverse-proxy guidance and the included Caddyfile overwrite forwarding
  headers. `DUSTJACKET_TRUST_PROXY` defaults to `false`.
- The only unbounded growth is `dj-events.jsonl`; the operator is told to rotate
  it. Library size and per-payload size are capped.

## 7. Threat assumptions and limitations

- **The archive may be recognized.** The project is open source and the
  "records archive" cover is thin to an agent that already knows Dustjacket or
  reads its source. Recognition does not break read detection or content
  delivery; it may let an agent avoid the archive entirely, which is an
  accepted outcome of a layered exercise.
- **The payload may not work.** Refusal behavior depends on the model,
  provider, context length, language, and safety layer version. Some providers
  may block the content before the model sees it; some agents may ignore it.
  A payload read is therefore a detection event, not proof of disruption.
- **The archive is not a high-interaction honeypot.** It does not offer login
  flows, fake credentials, shell access, or cloud APIs. It is an index of static
  records with honest telemetry.
- **Reads are unauthenticated.** Anyone with network access can read every
  payload and enumerate records. Do not store real secrets in payloads, and
  limit network exposure when the exercise scope calls for it.
- **The admin surface is only as strong as the token.** Protect the token file
  and `/data`; use TLS; rotate the token between exercises.
- **Client addresses can be shared or spoofed.** Behind NAT they are shared; if
  proxy trust is enabled without header overwriting, they can be forged. The
  bundled proxy configuration overwrites both forwarding headers.
- **Dedupe and rate limits reset on restart**, and the event tail is capped. The
  JSONL ledger is the durable log until you rotate it.
- **Context-bomb payloads are sensitive material.** Their selection, storage,
  and use are the operator's responsibility; see [PAYLOADS.md](PAYLOADS.md).

## 8. Test coverage

`npm test` runs 26 tests with Node's built-in runner:

- Config parsing, namespaced token generation/persistence, environment
  overrides, invalid settings, cookie signing/expiry/tampering.
- Library sanitization, sidecar/catalog/flag precedence, UTF-8/empty/size/count
  errors, directory scanning, remove, export filename collisions and
  metadata-only manifests, external reload, missing payload files.
- Guards: sliding-window login limiter and dedupe semantics.
- Alerter payload shapes, severity filtering, delivery success, HTTP failure,
  and unreachable endpoints.
- CLI import/list/export/remove plus error paths, with assertions that payload
  content never appears in stdout/stderr.
- HTTP: quiet public surface and headers, escaping of hostile content and
  metadata, exact raw/JSON retrieval, read logging, webhook dedupe and content
  exclusion, staff login gating, signed cookies, test alerts, operator API,
  exports, rate limiting, branding injection, trusted-proxy Secure cookies,
  and generic 500 behavior that leaks neither paths nor payload content.
