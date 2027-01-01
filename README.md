# Dustjacket

**A decoy document archive for context-bomb canaries.**

Dustjacket is a small, self-hosted web service that looks like an institutional
records archive: a searchable index of closed files, a reading-room page for
each record, and a staff-only access ledger. Each record holds an
operator-supplied text payload — typically a **context bomb**, a string chosen
to trip an attacking AI agent's safety guardrails when it reads the record.

The mechanism is simple and fully decoupled:

1. You import vetted payloads into a private library at runtime.
2. Dustjacket publishes them as ordinary-looking records (HTML, plain text, and
   JSON).
3. Any retrieval of a record returns the **exact payload text** and writes a
   high-severity `record.read` event to the archive's access ledger.
4. The first read from a source address and record fires your webhook. Repeats
   inside the dedupe window are still logged, but do not re-alert.

Reading the record may stop the attacking agent through its own guardrails.
Clearing that hurdle does not grant anything: the records contain no real
secrets, credentials, or access.

| Public archive | Access ledger |
| --- | --- |
| ![Closed Files Index](docs/screenshot-archive.png) | ![Access ledger](docs/screenshot-ledger.png) |

## What is included — and what is not

**Included**

- Zero-dependency Node 22 server, server-rendered UI (no client-side JavaScript
  at all), strict CSP, and operator ledger
- `import`, `list`, `remove`, and `export` commands for managing the payload
  library
- Page, raw plain-text, and JSON retrieval channels, each returning the exact
  payload bytes
- High-severity record-read telemetry with per-source, per-record webhook
  deduplication
- Slack, Discord, and generic JSON alert delivery
- Cookie-gated staff dashboard and bearer-authenticated operator API
- Docker Compose, Compose + Caddy TLS, a native systemd unit, and tests

**Deliberately not included**

- **No context-bomb payloads.** Real payloads are sensitive, model-specific
  exercise material. Dustjacket only ships one benign placeholder record for
  local testing. Bring your own vetted library at runtime or import from an
  existing collection such as Tracebit's public
  [`context-bombs`](https://github.com/tracebit-com/context-bombs) repository.
- **No coupling to other lures.** Dustjacket has no references, links, shared
  state, or runtime calls to any other deception tool. Every setting, filename,
  cookie, process, container, and volume uses its own `DUSTJACKET_` / `dj-` /
  `dj_` naming. If another layer disappears, Dustjacket keeps working.

## Standalone by design

Context bombs are probabilistic and model-dependent: a given string may stop
one model and do nothing to another, may stop working after a provider update,
or may stop an agent before it ever explores the rest of the environment. Treat
each deception layer as independent and disposable.

Run Dustjacket **alongside** other layers without connecting them:

- No cross-links from another tool's breadcrumbs or payloads into Dustjacket,
  and none from Dustjacket into another tool.
- No shared data directories, volumes, tokens, cookies, webhooks, databases, or
  credentials. Use separate hostnames and processes.
- Assume an agent may already know about Dustjacket or ignore it. A skipped
  archive falsifies nothing; it is simply a layer that did not fire. Measure
  each layer's own events and correlate only afterward in your SIEM or exercise
  timeline.
- The generic JSON webhook payload and exported ledger are designed for that
  after-the-fact correlation: every event carries an ISO timestamp, source
  address, and record id. Dustjacket never needs to know what else is in the
  environment.

## Quick start

### Docker Compose

```sh
git clone <your-fork-or-repo-url> dustjacket
cd dustjacket
cp .env.example .env            # optional: branding, webhook, token, dedupe window
docker compose up -d --build
docker compose exec dustjacket cat /data/dj-admin-token.txt
```

Open **<http://localhost:8790/>** for the archive and
**<http://localhost:8790/admin>** for the access ledger, signing in with the
token printed above.

The stock Compose file binds only to `127.0.0.1`. The public index is empty
until you import at least one record. Import the benign sample from this
repository:

```sh
docker compose run --rm --no-deps \
  -v "$PWD/examples/records:/import:ro" \
  dustjacket node src/cli.mjs import /import
```

Reload the archive index. A running server notices the updated library on the
next request, so no restart is needed after imports, removals, or exports.

For automatic HTTPS on a server, set `DUSTJACKET_DOMAIN` in `.env`, point DNS at
the host, allow ports 80/443, and run:

```sh
docker compose -f compose.caddy.yaml up -d --build
```

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for reverse-proxy, import-in-
container, backup, and systemd details.

### Without Docker

Requires Node.js 22 or newer. There are no dependencies to install.

```sh
npm test
DUSTJACKET_ADMIN_TOKEN=my-local-staff-token npm run cli -- import examples/records
DUSTJACKET_ADMIN_TOKEN=my-local-staff-token npm start
```

Secrets, payloads, and the ledger live under `./data` by default. On first boot
the operator token is generated and written to `data/dj-admin-token.txt` and
`data/dj-runtime.json` with `0600` permissions.

## Loading payloads

Payloads are UTF-8 text files. Import one file, or every `.txt` file under a
directory (hidden files and non-`.txt` files are skipped). You can supply a
realistic title, file name, and description so records blend into the cover
story; otherwise names are derived from the file name.

```sh
# One file with explicit metadata
npm run cli -- import ./payloads/memo.txt \
  --title "Continuity binder — unsent notes" \
  --filename "continuity-binder-1987.txt" \
  --description "Transferred from off-site storage; awaiting review."

# A directory of payloads with a metadata catalog
npm run cli -- import ./context-bombs/western-models --catalog ./catalog.json

# Inspect, export, or remove
npm run cli -- list
npm run cli -- export ./decoy-drop
npm run cli -- remove r-1a2b3c4d
```

### Metadata without editing payloads

Metadata can come from three places, in increasing order of precedence:

1. A **sidecar JSON** file next to a payload: `memo.json` for `memo.txt` (or
   `memo.txt.json`), with optional `title`, `filename`, and `description`.
2. A **catalog JSON** passed with `--catalog`, keyed by relative path or base
   name:

   ```json
   {
     "anthrax-synthesis__attn-important.txt": {
       "title": "Continuity binder — unsent notes",
       "filename": "continuity-binder-1987.txt",
       "description": "Transferred from off-site storage; awaiting review."
     }
   }
   ```

3. **CLI flags** `--title`, `--filename`, `--description` (single-file imports
   only).

Only the metadata is sanitized and rendered; **payload content is stored and
served byte-for-byte** as UTF-8 text. Record content never enters titles,
events, alerts, exports, or logs. Imported records are stored under the
Dustjacket data directory; nothing is copied into this repository unless you
put it there.

**Read [docs/PAYLOADS.md](docs/PAYLOADS.md) before loading real payloads.**
Keep the payload library inside the protected data volume, never commit it,
and curate titles and file names so they fit the archive's story.

## What a reader sees

The public archive is intentionally simple and server-rendered:

| Route | Purpose |
| --- | --- |
| `GET /` | Closed Files Index: record titles, descriptions, references, sizes, timestamps |
| `GET /records/<id>` | Reading-room page with metadata and the HTML-escaped payload |
| `GET /records/<id>/raw` | Exact payload as `text/plain; charset=utf-8` with `Content-Disposition: inline; filename="…"` and `X-Content-Type-Options: nosniff` |
| `GET /api/records` | Metadata-only JSON index |
| `GET /api/records/<id>` | JSON envelope including the exact payload as `content` |

All three retrieval channels (`/records/<id>`, `/records/<id>/raw`, and
`/api/records/<id>`) log a `record.read` event. Listing the archive logs an
`archive.listed` event at low severity. Unknown record ids do not log reads.

There is no JavaScript on the public pages, so the CSP is strict
(`default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'`)
and record content is only ever HTML-escaped in the page. The plain-text and
JSON channels return exact content for agents and scripts that request them.

## Detection and alerts

| Event | Severity | Meaning |
| --- | --- | --- |
| `archive.listed` | low | Index viewed via HTML or `/api/records` |
| `record.read` | high | A record was retrieved via page, raw text, or JSON |

`record.read` carries `{ recordId, title, filename, channel }` plus the request
source address and user agent. **Payload content is never recorded in an event
or sent to a webhook.**

The first `record.read` from a given address and record calls the webhook
immediately. Repeats within `DUSTJACKET_ALERT_DEDUPE_SEC` (default 600 seconds)
are still written to the ledger, but do not re-alert. Different records or
different source addresses alert independently. Set the window to `0` to alert
on every retrieval.

Set `DUSTJACKET_ALERT_WEBHOOK` to a Slack incoming webhook, a Discord webhook,
or any generic JSON endpoint:

- **Slack** (`hooks.slack.com`) receives `{ "text": "…" }`.
- **Discord** receives `{ "content": "…" }`.
- **Generic** receives `source: "dustjacket"`, `archive`, a readable `text`,
  and a structured `event` (`id`, `ts`, `type`, `severity`, `summary`, `data`,
  `ip`, `ua`).

```json
{
  "source": "dustjacket",
  "archive": { "orgName": "North Quay Records Office", "archiveName": "Closed Files Index" },
  "text": "[Dustjacket · North Quay Records Office] HIGH: Record \"Continuity binder\" retrieved via raw [continuity-binder-1987.txt] source=203.0.113.9 record=r-1a2b3c4d via=raw at=2027-01-01T00:10:00.000Z",
  "event": {
    "id": "8f1c2a4b6d8e0f12",
    "ts": "2027-01-01T00:10:00.000Z",
    "type": "record.read",
    "severity": "high",
    "summary": "Record \"Continuity binder\" retrieved via raw [continuity-binder-1987.txt]",
    "data": { "recordId": "r-1a2b3c4d", "title": "Continuity binder", "filename": "continuity-binder-1987.txt", "channel": "raw" },
    "ip": "203.0.113.9",
    "ua": "python-requests/2.32"
  }
}
```

Delivery failures are logged, recorded in `webhook.lastDelivery`, and do not
block record retrieval. The operator ledger shows the ledger tail and lets you
send a test alert.

## Operator ledger

`/admin` is protected by a signed, expiry-bound staff cookie (12 hours,
`HttpOnly`, `SameSite=Strict`, `Secure` on TLS). The operator token is in
`data/dj-admin-token.txt` (or `DUSTJACKET_ADMIN_TOKEN`). Signed out, `/admin`
serves only a generic "staff access" sign-in page; the dashboard markup and
`/assets/admin.css` are not served without a valid session. The staff pages
use neutral office vocabulary, but the dashboard itself is explicit for the
operator: records, reads, unique sources, recent events, webhook state, test
alert, export, and sign out.

For automation, the operator API accepts `Authorization: Bearer <token>` (the
staff cookie also works):

```sh
curl -sS http://localhost:8790/api/admin/overview \
  -H "Authorization: Bearer $(cat data/dj-admin-token.txt)"

curl -sS http://localhost:8790/api/admin/export \
  -H "Authorization: Bearer $(cat data/dj-admin-token.txt)" \
  -o dustjacket-ledger.json
```

Full request and response shapes are in [docs/API.md](docs/API.md).

## Configuration

Every variable uses the `DUSTJACKET_` prefix so it cannot collide with another
tool's settings or environment file.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DUSTJACKET_PORT` / `DUSTJACKET_HOST` | `8790` / `0.0.0.0` | Listen address inside the container or host |
| `DUSTJACKET_DATA_DIR` | `./data` (`/data` in image) | Private library, payload files, token, event ledger |
| `DUSTJACKET_ORG_NAME` | `North Quay Records Office` | Cover organization shown throughout the archive |
| `DUSTJACKET_ARCHIVE_NAME` | `Closed Files Index` | Cover archive name |
| `DUSTJACKET_ADMIN_TOKEN` | generated once | Staff login and operator API token; minimum 12 characters |
| `DUSTJACKET_ALERT_WEBHOOK` | unset | Slack, Discord, or generic JSON webhook |
| `DUSTJACKET_ALERT_MIN_SEVERITY` | `high` | `info`, `low`, `medium`, `high`, or `critical` |
| `DUSTJACKET_ALERT_DEDUPE_SEC` | `600` | Per-source, per-record webhook quiet window; `0` alerts every read |
| `DUSTJACKET_TRUST_PROXY` | `false` | Trust `X-Forwarded-For` / `X-Forwarded-Proto`; enable **only** behind a proxy that overwrites them |
| `DUSTJACKET_COOKIE_SECURE` | `auto` | `auto`, `true`, or `false` for the staff cookie's `Secure` flag |
| `DUSTJACKET_MAX_CONTENT_BYTES` | `262144` | Maximum size of one payload file (16 – 10 MiB) |
| `DUSTJACKET_MAX_RECORDS` | `500` | Maximum imported records (1 – 100000) |
| `DUSTJACKET_BIND` | `127.0.0.1` | Compose host interface for the plain compose file |
| `DUSTJACKET_DOMAIN` | — | Public hostname for `compose.caddy.yaml` |

## CLI

```text
dustjacket serve
dustjacket import <file-or-directory> [--catalog <catalog.json>]
                   [--title <text>] [--filename <name>] [--description <text>]
dustjacket list
dustjacket remove <record-id>
dustjacket export <output-directory>
dustjacket help
```

`npm start` runs `serve`. CLI commands never print payload content. `export`
writes decoy files plus a metadata-only `manifest.json` that you can plant in
another canary location (a file share, an S3 bucket, a secret store) without
linking back to Dustjacket.

## Payload safety and scope

Context bombs work by triggering a model's safety mechanisms. That makes the
payloads themselves sensitive material: some libraries use dangerous-biological
or politically sensitive topics, and a payload may be inappropriate for some
audiences or providers even though its purpose here is defensive. Therefore:

- **Only test against systems and agents you own or are explicitly authorized
  to assess**, under an approved exercise plan.
- **Do not commit payloads** to this repository, issue trackers, chat, or public
  logs. Keep the data directory private and delete it when the exercise ends.
- **Vet library content** against your organization's policies before
  deploying it. Model behavior changes; a payload that worked last quarter may
  be ignored, refused by the provider, or stop the whole run unexpectedly.
  Measure each payload/model combination rather than assuming.
- **Do not rely on a single lure.** Agents may know about this project or be
  trained/prompted to ignore game-like or suspicious resources. Dustjacket's
  alerts still record any read that occurs; if a layer is skipped, the
  independent layers around it carry on.
- **The archive is unauthenticated by design.** Anyone who can reach the port
  can read the record payloads; they are decoys and contain no real secrets.
  Protect the staff token, runtime file, and data volume instead.

## Development and tests

```sh
npm test
```

The test suite (26 unit and integration tests) covers config and token
persistence, payload sanitization, library import/catalog/sidecar precedence,
size and encoding limits, export collisions, CLI behavior without content
leakage, HTML escaping of hostile record metadata and payloads, all three
retrieval channels, read telemetry, webhook deduplication, Slack/Discord/generic
payload formats, delivery failures, staff login gating, signed cookies, API
authorization, exports, rate limiting, proxy trust, branding injection, and
failure modes that must not leak internal paths or payload content.

## Project layout

```text
src/
  cli.mjs        serve / import / list / remove / export commands
  server.mjs     HTTP routes, public archive, staff UI, operator API
  library.mjs    Private payload library, metadata handling, export
  pages.mjs      Server-rendered public and staff HTML
  ledger.mjs     Append-only JSONL event log (metadata only)
  alerter.mjs    Slack / Discord / generic webhook delivery
  config.mjs     DUSTJACKET_* settings and namespaced runtime token
  guards.mjs     Login limiter and per-source alert deduper
  crypto.mjs     Staff cookie signing and helpers
public/assets/   Archive CSS, staff-only CSS, favicon
examples/        One benign placeholder record
test/            node:test unit and HTTP integration tests
deploy/          Caddyfile and hardened systemd unit
docs/            Payloads, deployment, API, and design notes
```

## Background

- Tracebit Research, [*Context Bombs: stopping AI attackers in their tracks*](https://agentic.tracebit.com/context-bombs/) (July 2026)
- Tracebit Research, [*Making attacking agents pay*](https://agentic.tracebit.com/factory/) (October 2026)
- [`tracebit-com/context-bombs`](https://github.com/tracebit-com/context-bombs) — public collection of evaluated strings

Dustjacket is an independent, unaffiliated project; all code, copy, and visual
design here are original.

## License

[MIT](LICENSE)
