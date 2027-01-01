import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'src', 'cli.mjs');
const SECRET_MARKER = 'CLI-SECRET-CONTENT-MARKER-93f1';

function runCli(args, env) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('CLI imports, lists, exports, and removes records without printing payloads', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dustjacket-cli-data-'));
  const inputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dustjacket-cli-in-'));
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dustjacket-cli-out-'));
  const env = { DUSTJACKET_DATA_DIR: dataDir, DUSTJACKET_ADMIN_TOKEN: 'cli-test-operator-token' };
  try {
    fs.writeFileSync(path.join(inputDir, 'bomb.txt'), `${SECRET_MARKER}\nBody line\n`);
    fs.writeFileSync(
      path.join(inputDir, 'bomb.json'),
      JSON.stringify({ title: 'Storage binder', filename: 'storage-binder.txt', description: 'Stored off-site' }),
    );
    fs.writeFileSync(path.join(inputDir, 'second.txt'), `${SECRET_MARKER}-two`);

    const imported = runCli(['import', inputDir], env);
    assert.equal(imported.status, 0, imported.stderr);
    assert.match(imported.stdout, /Imported 2 records?/);
    assert.match(imported.stdout, /Storage binder/);
    assert.equal(imported.stdout.includes(SECRET_MARKER), false, 'import output must not echo payload content');
    assert.equal(imported.stderr.includes(SECRET_MARKER), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'dj-admin-token.txt')), true);

    const listed = runCli(['list'], env);
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /2 records/);
    assert.match(listed.stdout, /storage-binder\.txt/);
    assert.equal(listed.stdout.includes(SECRET_MARKER), false);

    const idMatch = /(r-[a-f0-9]{8})/.exec(listed.stdout);
    assert.ok(idMatch);
    const recordId = idMatch[1];

    const exported = runCli(['export', outputDir], env);
    assert.equal(exported.status, 0, exported.stderr);
    assert.match(exported.stdout, /Exported 2 records/);
    assert.equal(exported.stdout.includes(SECRET_MARKER), false);
    const manifest = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.records.length, 2);
    assert.equal(JSON.stringify(manifest).includes(SECRET_MARKER), false);
    assert.equal(fs.readdirSync(outputDir).filter((name) => name !== 'manifest.json').length, 2);

    const removed = runCli(['remove', recordId], env);
    assert.equal(removed.status, 0, removed.stderr);
    assert.match(removed.stdout, new RegExp(`Removed ${recordId}`));
    const after = runCli(['list'], env);
    assert.match(after.stdout, /1 record:/);

    const single = runCli(['import', path.join(inputDir, 'second.txt'), '--title', 'Second override', '--filename', 'renamed.txt'], env);
    assert.equal(single.status, 0, single.stderr);
    assert.match(single.stdout, /Second override/);
    assert.equal(single.stdout.includes(SECRET_MARKER), false);

    const badFlag = runCli(['list', '--bogus', 'x'], env);
    assert.notEqual(badFlag.status, 0);
    assert.match(badFlag.stderr, /Usage: dustjacket list/);

    const unknown = runCli(['frobnicate'], env);
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /Unknown command/);

    const help = runCli(['help'], env);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /Dustjacket 1\.0\.0/);
    assert.match(help.stdout, /dustjacket import/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(inputDir, { recursive: true, force: true });
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
});

test('CLI reports missing files and directories with a non-zero exit', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dustjacket-cli-errors-'));
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dustjacket-cli-empty-'));
  const env = { DUSTJACKET_DATA_DIR: dataDir, DUSTJACKET_ADMIN_TOKEN: 'cli-test-operator-token' };
  try {
    const missing = runCli(['import', path.join(emptyDir, 'does-not-exist.txt')], env);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Import path does not exist/);
    const noFiles = runCli(['import', emptyDir], env);
    assert.notEqual(noFiles.status, 0);
    assert.match(noFiles.stderr, /No \.txt payload files/);
    const noRemove = runCli(['remove', 'r-deadbeef'], env);
    assert.notEqual(noRemove.status, 0);
    assert.match(noRemove.stderr, /No record with id r-deadbeef/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});
