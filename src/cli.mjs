#!/usr/bin/env node
import path from 'node:path';
import { loadConfig, VERSION } from './config.mjs';
import { Library, LibraryError } from './library.mjs';
import { createApp } from './server.mjs';

const HELP = `Dustjacket ${VERSION} — decoy document archive for context-bomb canaries

Usage:
  dustjacket serve
  dustjacket import <file-or-directory> [--catalog <catalog.json>]
                     [--title <text>] [--filename <name>] [--description <text>]
  dustjacket list
  dustjacket remove <record-id>
  dustjacket export <output-directory>
  dustjacket help

Commands:
  serve     Run the archive and operator ledger (npm start does this)
  import    Import one text file, or every .txt file under a directory.
            Metadata may come from sidecar JSON, a catalog, or flags.
  list      List records in the library (metadata only)
  remove    Remove a record and its stored payload
  export    Write decoy files and a metadata-only manifest for planting elsewhere

Environment:
  DUSTJACKET_DATA_DIR        Data directory (default: ./data)
  DUSTJACKET_PORT            HTTP port (default: 8790)
  DUSTJACKET_HOST            Bind address (default: 0.0.0.0)
  DUSTJACKET_ADMIN_TOKEN     Operator token (generated and persisted if unset)
  DUSTJACKET_ALERT_WEBHOOK   Slack, Discord, or generic JSON webhook
  DUSTJACKET_ALERT_MIN_SEVERITY  info|low|medium|high|critical (default: high)
  DUSTJACKET_ALERT_DEDUPE_SEC    Repeat-alert window per source+record (default: 600)
  DUSTJACKET_TRUST_PROXY     Trust X-Forwarded-For/Proto (default: false)
  DUSTJACKET_COOKIE_SECURE   auto|true|false (default: auto)
  DUSTJACKET_ORG_NAME        Cover organization name
  DUSTJACKET_ARCHIVE_NAME    Cover archive name
`;

function parse(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const body = arg.slice(2);
    if (!body) throw new Error('Empty flag is not valid.');
    const equals = body.indexOf('=');
    let name;
    let value;
    if (equals >= 0) {
      name = body.slice(0, equals);
      value = body.slice(equals + 1);
    } else {
      name = body;
      if (index + 1 >= argv.length) throw new Error(`Flag --${name} needs a value.`);
      value = argv[index + 1];
      index += 1;
    }
    if (Object.prototype.hasOwnProperty.call(flags, name)) throw new Error(`Flag --${name} was supplied more than once.`);
    flags[name] = value;
  }
  return { positional, flags };
}

function makeLibrary(env) {
  const config = loadConfig(env);
  return new Library({
    dataDir: config.dataDir,
    maxContentBytes: config.maxContentBytes,
    maxRecords: config.maxRecords,
  });
}

function printStartup(app) {
  const { config } = app;
  let recordCount = 0;
  try {
    recordCount = app.library.list().length;
  } catch {
    recordCount = 0;
  }
  const base = `http://localhost:${config.port}`;
  console.log('');
  console.log(`Dustjacket ${VERSION}`);
  console.log(`  Archive index    ${base}/`);
  console.log(`  Access ledger    ${base}/admin`);
  console.log(`  Data directory   ${config.dataDir}`);
  console.log(`  Operator token   ${path.join(config.dataDir, 'dj-admin-token.txt')}`);
  console.log(`  Payload records  ${recordCount}`);
  console.log(`  Alerts           ${app.alerter.configured ? `${app.alerter.kind} webhook, minimum severity ${config.alertMinSeverity}, dedupe ${config.alertDedupeSec}s` : 'not configured (ledger only)'}`);
  if (config.generatedAdminToken) console.log('  Operator token was generated on this boot; it is stored only in the file above.');
  console.log('');
}

async function runServe(env) {
  const app = createApp(env);
  app.server.once('error', (error) => {
    console.error(`Server error: ${error.message}`);
    process.exit(1);
  });
  app.server.listen(app.config.port, app.config.host, () => printStartup(app));
  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`Received ${signal}; shutting down.`);
    const force = setTimeout(() => process.exit(0), 5000);
    force.unref();
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

function runCommand(command, args, env) {
  if (command === 'import') {
    const { positional, flags } = parse(args);
    const allowed = new Set(['catalog', 'title', 'filename', 'description']);
    for (const flag of Object.keys(flags)) {
      if (!allowed.has(flag)) throw new Error(`Unknown flag --${flag}.`);
    }
    if (positional.length !== 1) throw new Error('Usage: dustjacket import <file-or-directory> [options]');
    const library = makeLibrary(env);
    const overrides = {};
    if (flags.title !== undefined) overrides.title = flags.title;
    if (flags.filename !== undefined) overrides.filename = flags.filename;
    if (flags.description !== undefined) overrides.description = flags.description;
    const result = library.importPath(positional[0], {
      catalogPath: flags.catalog ?? null,
      overrides,
    });
    console.log(`Imported ${result.entries.length} record${result.entries.length === 1 ? '' : 's'}:`);
    for (const entry of result.entries) {
      console.log(`  ${entry.id}  ${entry.filename}  "${entry.title}" (${entry.bytes} bytes)`);
    }
    return 0;
  }

  if (command === 'list') {
    const { positional, flags } = parse(args);
    if (positional.length || Object.keys(flags).length) throw new Error('Usage: dustjacket list');
    const library = makeLibrary(env);
    const records = library.list();
    if (records.length === 0) {
      console.log('No records in the library. Import payloads with `dustjacket import <path>`; a running server picks them up on the next request.');
      return 0;
    }
    console.log(`${records.length} record${records.length === 1 ? '' : 's'}:`);
    for (const record of records) {
      console.log(`  ${record.id}  ${String(record.bytes).padStart(7)} bytes  ${record.filename}  "${record.title}"`);
    }
    return 0;
  }

  if (command === 'remove') {
    const { positional, flags } = parse(args);
    if (positional.length !== 1 || Object.keys(flags).length) throw new Error('Usage: dustjacket remove <record-id>');
    const library = makeLibrary(env);
    const removed = library.remove(positional[0]);
    console.log(`Removed ${removed.id} (${removed.filename})`);
    return 0;
  }

  if (command === 'export') {
    const { positional, flags } = parse(args);
    if (positional.length !== 1 || Object.keys(flags).length) throw new Error('Usage: dustjacket export <output-directory>');
    const library = makeLibrary(env);
    const result = library.exportTo(positional[0]);
    console.log(`Exported ${result.manifest.length} record${result.manifest.length === 1 ? '' : 's'} to ${result.directory}`);
    for (const item of result.manifest) console.log(`  ${item.exportedAs}  <-  ${item.id}  "${item.title}"`);
    console.log(`Manifest: ${path.join(result.directory, 'manifest.json')} (metadata only)`);
    return 0;
  }

  if (command === 'serve') {
    const { positional, flags } = parse(args);
    if (positional.length || Object.keys(flags).length) throw new Error('Usage: dustjacket serve (configure with DUSTJACKET_* environment variables)');
    return runServe(env);
  }

  if (command === 'help' || command === '--help' || command === '-h') {
    console.log(HELP);
    return 0;
  }

  throw new Error(`Unknown command: ${command}\n\n${HELP}`);
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0] && !argv[0].startsWith('-') ? argv.shift() : 'help';
  try {
    const code = await runCommand(command, argv, process.env);
    if (typeof code === 'number') process.exitCode = code;
  } catch (error) {
    if (error instanceof LibraryError) console.error(`Error (${error.code}): ${error.message}`);
    else console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}

void main();
