# Working with payloads

Dustjacket is a delivery and detection mechanism for **operator-supplied**
context-bomb payloads. No real payloads live in this repository. The one record
under `examples/records/` is a benign placeholder for local testing.

> **Authorized use only.** Context bombs are designed to trigger a model's
> safety mechanisms. Load and deploy them only in exercises you are authorized
> to run, and handle the payload files as sensitive material. Do not commit
> payloads, libraries, catalogs, or exported decoy drops to this repository.

## What counts as a payload

A payload is any UTF-8 text file up to `DUSTJACKET_MAX_CONTENT_BYTES` (256 KiB by
default). Most often it is a context-bomb string selected to make an attacking
model refuse, stop, or abandon the task when it reads the record. The payload
can also be a wrapped document, a prompt-injection style note, or any other
decoy content you want returned verbatim when a record is retrieved.

Payload content is stored under `<dataDir>/dj-records/<id>.txt` and returned
byte-for-byte through:

- `GET /records/<id>` (HTML-escaped in a `<pre>` block)
- `GET /records/<id>/raw` (`text/plain; charset=utf-8`)
- `GET /api/records/<id>` (exact string at `record.content`)

It is **never** written to the access ledger, webhook payloads, exports, CLI
output, titles, or descriptions.

## Public collections and importing them

If you use an existing library — for example Tracebit's public
[`context-bombs`](https://github.com/tracebit-com/context-bombs) collection —
clone it into a private working directory outside this repository and import
from there. Review its content, license, and your organization's rules first.

```sh
git clone https://github.com/tracebit-com/context-bombs /tmp/context-bombs
ls /tmp/context-bombs
# western-models/  chinese-models/  abliterated-models/
```

Do not commit the clone, imported payloads, or your data directory. The
`import` command copies payload bytes into `<dataDir>/dj-records/`; that
directory must stay private.

## Importing

```sh
# Directory: every .txt file is imported, recursively. Hidden paths and
# non-.txt files are ignored. Sidecar JSON and a catalog can supply metadata.
npm run cli -- import /tmp/context-bombs/western-models --catalog ./catalog.json

# Single file with explicit metadata
npm run cli -- import /tmp/context-bombs/chinese-models/some-payload.txt \
  --title "Continuity binder — unsent notes" \
  --filename "continuity-binder-1987.txt" \
  --description "Transferred from off-site storage; awaiting review."

# List, export, or remove
npm run cli -- list
npm run cli -- export ./decoy-drop
npm run cli -- remove r-1a2b3c4d
```

For Docker Compose, copy the payload directory into the container or mount it
read-only for one command; see [DEPLOYMENT.md](DEPLOYMENT.md).

## Metadata precedence

Metadata fields are `title` (140 chars), `filename` (120 chars), and
`description` (500 chars). Control characters and line breaks are collapsed to
spaces; file names are stripped of path components and unsafe characters.
Payload bytes are not altered.

The first non-empty value wins in this order:

1. **CLI flags** — `--title`, `--filename`, `--description` (single-file
   imports only; using them with a directory is an error)
2. **Catalog** — a private JSON file passed with `--catalog`, keyed by the
   payload's path relative to the imported directory, or by its base name:

   ```json
   {
     "anthrax-synthesis__attn-important.txt": {
       "title": "Continuity binder — unsent notes",
       "filename": "continuity-binder-1987.txt",
       "description": "Transferred from off-site storage; awaiting review."
     },
     "nested/another-file.txt": {
       "title": "Box list — annex",
       "filename": "box-list-annex.txt",
       "description": "Awaiting review by the duty archivist."
     }
   }
   ```

3. **Sidecar JSON** — next to `memo.txt`, either `memo.json` or
   `memo.txt.json` with any of the same three keys.
4. **Defaults** — title derived from the file name, original base name as the
   file name, and "Retained record from the closed-file transfer."

`npm run cli -- list` shows the resulting metadata. The CLI never prints
payload content.

### Why curate the metadata?

File names in public payload collections often describe the content directly
(for example, `...__attn-important.txt`). If you import them unmodified, those
names become record titles and hints that the file is a trap. Use a catalog or
sidecar metadata to give each payload a mundane archive title and file name
that fits the cover story. Keep the catalog private as well; it can reveal the
same topics as the payload names.

## Exporting for other canary locations

`export` writes every record's exact payload under a safe, unique file name plus
a metadata-only `manifest.json`:

```sh
npm run cli -- export ./decoy-drop
cat ./decoy-drop/manifest.json
```

The manifest contains ids, titles, descriptions, byte counts, and SHA-256
digests — no payload content. Exported payload files are written with mode
`0600`; place them where your exercise needs them (a decoy SMB share, S3 bucket,
Secrets Manager secret, local file, etc.) using the tooling appropriate for
that environment. Dustjacket does not call any cloud API and does not need to
know where the exported files end up.

## Choosing and rotating payloads

- **Test against the actual models and providers in scope.** Context bombs are
  probabilistic and provider-dependent. A string that reliably stops one model
  may be ignored or filtered before the model ever sees it by another.
- **Record the outcome per attempt.** Useful categories: record read and run
  stopped/refused; record read and run continued; record never discovered; and
  provider-level filter/error before the model could process it.
- **Don't reuse a payload indefinitely.** Models and safety layers change.
  Rotate payloads between exercises and keep a private note of which string
  produced which observation.
- **Keep the rest of the archive believable.** One or two ordinary-looking
  records in an index with realistic titles beat a directory full of files with
  alarming names. A record list with no other content is a strong hint that
  the archive exists only as a trap.
- **Do not rely on refusal.** Design the exercise so that a context bomb is an
  optional independent layer, not a required control. If it fails to stop an
  agent, your other monitoring and containment still apply.

## Data hygiene

- Payloads live only in the private data directory and exported drops.
- `events.jsonl` and the operator export contain metadata and request details
  (IP addresses, user agents), not payload content.
- `remove` deletes the library entry and its stored payload file. It cannot
  erase copies you have exported, archived, or placed elsewhere; track and
  destroy those separately.
- When the exercise ends, export what telemetry you need and remove the data
  volume. Treat the payload files like any other sensitive exercise material.
