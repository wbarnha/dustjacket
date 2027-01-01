# Contributing

Thanks for helping improve Dustjacket.

## Ground rules

- **Authorized use only.** Do not add exploit code, real credentials, cloud
  attack logic, or anything aimed at systems the operator does not own.
- **No payloads in the repository.** Do not add real context-bomb strings,
  payload libraries, catalogs of real payload names, or exported decoy drops.
  The benign placeholder in `examples/records/` is the only record that belongs
  in git. Tests may use synthetic marker strings.
- **Stay independent.** Do not add references, links, shared files, shared
  environment variables, webhooks, or API calls that couple Dustjacket to
  another lure or canary tool. Each layer must keep working if the others are
  absent.
- **No runtime dependencies.** The server, CLI, and tests use Node 22 built-ins
  only.
- **No client-side JavaScript on public pages.** The archive is
  server-rendered; keep it that way and keep the strict CSP intact.
- **Never log payload content.** Events, summaries, error pages, alerts, CLI
  output, and exports must not include record content. Error pages must not
  reveal internal filesystem paths.

## Development

```sh
npm test
npm start                 # http://localhost:8790; creates ./data
npm run cli -- help
```

For a local demo:

```sh
DUSTJACKET_ADMIN_TOKEN=local-staff-token-123 npm run cli -- import examples/records
DUSTJACKET_ADMIN_TOKEN=local-staff-token-123 npm start
```

Then open `http://localhost:8790/` and `http://localhost:8790/admin`.

`npm test` uses temporary directories and writes nothing into the repository.
`npm start` writes runtime secrets, the library, and events under `data/`
(gitignored). Never commit `data/`, `.env`, or payload files.

## Design expectations for changes

- Keep the public surface neutral: no "context bomb", "canary", "decoy", or
  "honeypot" wording in public pages, public assets, public JSON, or headers.
  Operator-only pages and `/assets/admin.css` are gated.
- Any new route that returns record content must log a `record.read` event with
  its channel and must not place content in the event.
- Any new metadata field must be sanitized on import and HTML-escaped on
  output.
- Any change to dedupe, auth, or exports needs tests. See `test/server.test.mjs`
  for the existing coverage patterns.
- Update `docs/DESIGN.md` and `docs/API.md` when behavior changes.

## Pull requests

Include tests, note any change to the public surface or the payload contract,
and keep diffs focused. UI changes should preserve the server-rendered,
no-JavaScript design and the responsive layout.
