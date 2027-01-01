# Deployment guide

Dustjacket is a single small Node 22 process with no runtime dependencies. It
can run on any Linux host as a Docker container or under systemd. This guide
covers both paths, importing payloads into a running deployment, TLS, and
routine operations.

## Requirements

- Linux host with Docker Engine + Compose v2, **or** Node.js 22+.
- Outbound HTTPS for alert webhooks (Slack, Discord, or your own endpoint).
- For a public deployment: a hostname with DNS pointing at the server and
  ports 80/443 reachable by the target audience.
- A private location for payload files (see [PAYLOADS.md](PAYLOADS.md)).

Dustjacket is sized for exercise-scale telemetry (hundreds of records, a handful
of agents). The event ledger is appended per event, and payload files are read
from disk on demand.

## Option A — Docker Compose (local or behind your own proxy)

```sh
cp .env.example .env    # optional: branding, token, webhook, dedupe window
docker compose up -d --build
docker compose logs -f dustjacket
docker compose exec dustjacket cat /data/dj-admin-token.txt
```

The stock `compose.yaml`:

- builds `node:22-alpine` and runs as the unprivileged `node` user (uid 1000);
- publishes the app on **`127.0.0.1:8790`** by default;
- keeps `/data` in the named volume `dustjacket-data`;
- forwards `DUSTJACKET_*` settings from `.env`;
- checks `/healthz` with a container health check.

The archive starts empty. Import the benign sample, then your real payloads:

```sh
# Benign example record
docker compose run --rm --no-deps \
  -v "$PWD/examples/records:/import:ro" \
  dustjacket node src/cli.mjs import /import

# Your private payload directory (never commit this directory)
docker compose run --rm --no-deps \
  -v "$PWD/private-payloads:/import:ro" \
  dustjacket node src/cli.mjs import /import --catalog /import/catalog.json
```

Both commands write to the same named volume as the running service. A running
server detects the updated library on the next request; no restart is needed.
Inspect with:

```sh
docker compose exec dustjacket node src/cli.mjs list
```

To expose the plain Compose stack without Caddy, set `DUSTJACKET_BIND=0.0.0.0`
in `.env` and allow the port in your firewall or cloud security group. Plain
HTTP is only appropriate for an isolated lab or when another TLS proxy sits in
front. Never send the staff token over untrusted networks without TLS.

## Option B — Compose + Caddy with automatic HTTPS

Use this on a VPS with a public hostname:

```sh
# 1. Point archive.example.com (A/AAAA) at this server.
# 2. Allow inbound TCP 80 and 443 (and UDP 443 for HTTP/3).
# 3. Put the hostname and settings in .env, e.g.:
#      DUSTJACKET_DOMAIN=archive.example.com
#      DUSTJACKET_ALERT_WEBHOOK=...
# 4. Start both services.
docker compose -f compose.caddy.yaml up -d --build
```

What `compose.caddy.yaml` changes:

- Caddy publishes ports 80/443 and obtains/renews certificates automatically,
  keeping state in `caddy-data` and `caddy-config` volumes.
- Dustjacket is not published on the host; Caddy reaches it at
  `dustjacket:8790` on the Compose network.
- `DUSTJACKET_TRUST_PROXY` is forced to `"true"`. `deploy/Caddyfile` overwrites
  `X-Forwarded-For` with `{remote_host}` and `X-Forwarded-Proto` with
  `{scheme}`, so sources cannot spoof their address or scheme while the app
  still sets `Secure` cookies.
- The Caddyfile strips `Server`/`X-Powered-By`, adds HSTS for the host,
  compresses responses, and logs to Caddy's stdout.

Useful commands:

```sh
docker compose -f compose.caddy.yaml ps
docker compose -f compose.caddy.yaml logs -f caddy dustjacket
docker compose -f compose.caddy.yaml pull caddy
docker compose -f compose.caddy.yaml up -d --build
docker compose -f compose.caddy.yaml exec dustjacket cat /data/dj-admin-token.txt
```

## Reverse-proxy checklist (nginx, Traefik, HAProxy, etc.)

1. Terminate TLS at the proxy and forward to `http://127.0.0.1:8790` (or the
   internal service address). Keep the app on localhost or a private network.
2. Set `DUSTJACKET_TRUST_PROXY=true` and make the proxy **overwrite**
   `X-Forwarded-For` with the client address and set `X-Forwarded-Proto`
   correctly. For nginx:

   ```nginx
   location / {
       proxy_pass http://127.0.0.1:8790;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $remote_addr;
       proxy_set_header X-Forwarded-Proto $scheme;
   }
   ```

   Patterns that append to a client-supplied `X-Forwarded-For` allow address
   spoofing of rate limits and telemetry unless the leftmost value is stripped
   first. The bundled Caddyfile uses `header_up X-Forwarded-For {remote_host}`.
3. Leave `DUSTJACKET_COOKIE_SECURE=auto` (or force `true`). Behind proxy trust,
   the app marks the staff cookie `Secure` when `X-Forwarded-Proto: https`.
4. Forward request bodies (the login form limit is 4 KiB). No WebSocket support
   is needed.
5. Do not cache `/api/*`, HTML, or assets (the app sends `Cache-Control:
   no-store`). HSTS can be added at the proxy.

When `DUSTJACKET_TRUST_PROXY=false` (default), `X-Forwarded-*` headers are
ignored. That is correct for direct access and local development; behind a
proxy without trust, every event appears to come from the proxy address and
cookies may lack `Secure`.

## Native systemd install (no Docker)

Requires Node.js 22 at `/usr/bin/node` (adjust `ExecStart` if yours differs).

```sh
sudo useradd --system --home-dir /var/lib/dustjacket --shell /usr/sbin/nologin dustjacket
sudo mkdir -p /opt/dustjacket
sudo cp -r src public examples package.json /opt/dustjacket/
sudo chown -R root:root /opt/dustjacket
sudo install -m 0644 deploy/dustjacket.service /etc/systemd/system/dustjacket.service
sudo install -m 0600 -o root -g root /dev/null /etc/dustjacket.env   # optional settings
# Edit /etc/dustjacket.env if needed, then:
sudo systemctl daemon-reload
sudo systemctl enable --now dustjacket
sudo cat /var/lib/dustjacket/dj-admin-token.txt
```

The supplied unit runs as `dustjacket`, listens on `127.0.0.1:8790`, stores
data in `/var/lib/dustjacket`, reads optional settings from
`/etc/dustjacket.env`, and applies systemd hardening (`NoNewPrivileges`,
`ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, and limited writable
paths). Put a TLS reverse proxy in front. To import payloads on a native
install:

```sh
sudo -u dustjacket env DUSTJACKET_DATA_DIR=/var/lib/dustjacket \
  node /opt/dustjacket/src/cli.mjs import /path/to/private-payloads --catalog /path/to/catalog.json
```

## Settings and secret lifecycle

Copy `.env.example` to `.env`. Every setting uses the `DUSTJACKET_` prefix; see
the table in the [README](../README.md#configuration).

- On first boot, if `DUSTJACKET_ADMIN_TOKEN` is unset, a random token is
  generated and written to `<dataDir>/dj-runtime.json` and
  `<dataDir>/dj-admin-token.txt` (both `0600`). The token is never printed to
  logs.
- `DUSTJACKET_ADMIN_TOKEN` overrides the persisted token on each boot. Removing
  it later falls back to the last value written in `dj-runtime.json`. To force
  a new generated token, remove the key from both or supply a new value.
- Changing the token invalidates all existing staff cookies immediately.
- `DUSTJACKET_ORG_NAME` and `DUSTJACKET_ARCHIVE_NAME` are rendered directly
  into every HTML page, so changing them applies on restart (or immediately for
  CLI commands that load config).
- The payload library, its metadata, and payload files are independent of the
  token. Rotating the token does not affect records or telemetry.
- Library changes made by the CLI (`import`, `remove`, `export`) are picked up
  by the server on its next request without restart. Avoid running two import
  commands at the exact same moment; edits use atomic writes but are not
  cross-process locked.

## Data, backups, and resets

`<dataDir>` (named volume `dustjacket-data` in Compose) contains:

| File / directory | Contents | Backup? |
| --- | --- | --- |
| `dj-runtime.json` | Staff token and metadata | Only if you need to resume with the same token; otherwise disposable |
| `dj-admin-token.txt` | Copy of the active staff token | No (rewritten on boot) |
| `dj-library.json` | Record metadata library | Optional |
| `dj-records/` | Exact payload files (private!) | **Only if you need the decoy corpus**; handle as sensitive |
| `dj-events.jsonl` | Append-only access ledger | **Yes, for exercise evidence** |

Copy data out for an archive:

```sh
docker compose cp dustjacket:/data ./dustjacket-data-archive
# or with Caddy:
docker compose -f compose.caddy.yaml cp dustjacket:/data ./dustjacket-data-archive
```

Structured operator export (metadata and events, no payload content):

```sh
curl -sS http://localhost:8790/api/admin/export \
  -H "Authorization: Bearer $(cat ./dustjacket-data-archive/dj-admin-token.txt)" \
  -o dustjacket-ledger.json
```

Start a clean exercise by removing the data volume and restarting
(`docker compose down -v && docker compose up -d --build`). That destroys the
library, token, and ledger. Keep archives of anything you need first, and
delete archived payload copies when no longer required.

`dj-events.jsonl` grows with archive views and record reads. For long-running
deployments, stop the service, rotate the file, and restart. The in-memory tail
keeps the most recent 8,000 events for the dashboard/API; exports include the
retained tail. Alert dedupe state and the staff login rate limiter are
in-memory and reset on restart.

## Hardening checklist

- Put TLS in front of every non-local deployment; the staff token and cookie
  should only travel over HTTPS.
- Keep the data volume private. Payloads are not secrets in the offensive sense,
  but they are sensitive exercise material and should not be readable by
  unrelated users. The container runs as uid 1000; bind mounts must be owned by
  that uid.
- Set `DUSTJACKET_ALERT_WEBHOOK` and test it from the ledger before the target
  starts. Do not rely on someone watching the dashboard.
- Use a hostname, cover organization, archive name, and record metadata that fit
  the exercise. Avoid linking the archive from unrelated public pages; the app
  sends `noindex` headers and a disallowing `robots.txt`, but links and
  certificates can still reveal it.
- Consider a firewall or access proxy limiting which source networks can reach
  the archive. Do not put the staff interface behind a weaker separate gate;
  the signed cookie and token are the boundary.
- Rebuild periodically to pick up Node and Caddy security updates. Optional
  container hardening for aggressive scanners: `mem_limit`, `pids_limit`,
  `read_only: true` with `/data` as the only writable mount.
- Do not embed payloads in images, repos, or CI. Deliver them through the data
  volume at runtime.

## Health check and troubleshooting

| Symptom | Things to check |
| --- | --- |
| `docker compose ps` shows unhealthy | `docker compose logs dustjacket`; check `/healthz` inside the container |
| Archive index is empty | Import at least one payload: `docker compose exec dustjacket node src/cli.mjs list`; remember only `.txt` files are imported from directories |
| Record request returns 500 "Archive unavailable" | A payload file in `dj-records/` is missing/unreadable or `dj-library.json` is corrupt. Check server logs and the `dj-records/` files; re-import if needed |
| Webhook test fails | Check URL reachability; Slack/Discord endpoints expect native payload shapes, selected automatically by hostname |
| Webhook fires only once per source/record | Expected inside `DUSTJACKET_ALERT_DEDUPE_SEC`; set it to `0` to alert on every read |
| Staff login fails repeatedly with 429 | Rate limit is 20 attempts/minute per source address; wait or restart the process (in-memory limiter clears) |
| Every event shows the proxy's address | Enable `DUSTJACKET_TRUST_PROXY=true` and make the proxy overwrite `X-Forwarded-For` |
| Staff cookie lacks `Secure` behind TLS | Set `DUSTJACKET_TRUST_PROXY=true` and send `X-Forwarded-Proto: https`, or set `DUSTJACKET_COOKIE_SECURE=true` |
| Import fails with "not valid UTF-8 text" | Payloads must be UTF-8 text; convert or wrap binary content before importing |
| Caddy cannot get a certificate | DNS must resolve to the host and port 80 must be reachable; check `docker compose -f compose.caddy.yaml logs caddy` |
