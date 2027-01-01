import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Library,
  LibraryError,
  sanitizeInline,
  sanitizeFilename,
  humanizeStem,
  RECORD_ID_PATTERN,
} from '../src/library.mjs';
import { sha256Hex } from '../src/crypto.mjs';

function tempDir(prefix = 'dustjacket-lib-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePayload(dir, name, content) {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

test('metadata sanitizers remove unsafe characters and path tricks', () => {
  assert.equal(sanitizeInline('  Hello\n\tworld\u0000\u202e  ', 80), 'Hello world');
  assert.equal(sanitizeFilename('../../etc/passwd', 'fallback.txt'), 'passwd');
  assert.equal(sanitizeFilename('C:\\Users\\staff\\notes.txt'), 'notes.txt');
  assert.equal(sanitizeFilename('a<b>c:d"e|f?g*.txt'), 'a-b-c-d-e-f-g-.txt');
  assert.equal(sanitizeFilename('...', 'fallback.txt'), 'fallback.txt');
  assert.equal(sanitizeFilename('', 'fallback.txt'), 'fallback.txt');
  assert.equal(sanitizeFilename('x'.repeat(200) + '.txt').length <= 120, true);
  assert.equal(humanizeStem('offsite-transfer__draft-notes'), 'Offsite Transfer Draft Notes');
  assert.equal(humanizeStem('---'), 'Retained record');
});

test('importing a file stores exact content with sidecar and override precedence', () => {
  const dataDir = tempDir();
  const input = tempDir('dustjacket-input-');
  try {
    const payload = 'Line one\nLine two — ünïcode ✓\n';
    const file = writePayload(input, 'transfer-note.txt', payload);
    fs.writeFileSync(
      path.join(input, 'transfer-note.json'),
      JSON.stringify({ title: 'Sidecar Title', filename: 'sidecar-name.txt', description: 'Sidecar description' }),
    );
    const library = new Library({ dataDir });

    const fromSidecar = library.importFile(file, {});
    assert.match(fromSidecar.id, RECORD_ID_PATTERN);
    assert.equal(fromSidecar.title, 'Sidecar Title');
    assert.equal(fromSidecar.filename, 'sidecar-name.txt');
    assert.equal(fromSidecar.description, 'Sidecar description');
    assert.equal(fromSidecar.bytes, Buffer.byteLength(payload));
    assert.equal(fromSidecar.sha256, sha256Hex(payload));
    assert.equal(library.getRecord(fromSidecar.id).content, payload, 'content must be byte-exact');

    const overridden = library.importFile(file, {
      overrides: { title: '  Flag Title\n', filename: '../../flag-name.txt', description: 'Flag description' },
      catalogEntry: { title: 'Catalog Title', filename: 'catalog.txt', description: 'Catalog description' },
    });
    assert.equal(overridden.title, 'Flag Title');
    assert.equal(overridden.filename, 'flag-name.txt');
    assert.equal(overridden.description, 'Flag description');

    const fromCatalog = library.importFile(file, {
      overrides: { description: 'Only this override applies' },
      catalogEntry: { title: 'Catalog Title', filename: 'catalog.txt', description: 'Catalog description' },
    });
    assert.equal(fromCatalog.title, 'Catalog Title');
    assert.equal(fromCatalog.filename, 'catalog.txt');
    assert.equal(fromCatalog.description, 'Only this override applies');

    const byDefaults = library.importFile(writePayload(input, 'plain_record-name.txt', 'Third payload\n'), {});
    assert.equal(byDefaults.title, 'Plain Record Name');
    assert.equal(byDefaults.filename, 'plain_record-name.txt');
    assert.equal(byDefaults.description, 'Retained record from the closed-file transfer.');

    assert.equal(library.list().length, 4);
    assert.equal(JSON.stringify(library.list()).includes('Line one'), false, 'list must not return content');
    assert.equal(fs.readdirSync(path.join(dataDir, 'dj-records')).length, 4);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(input, { recursive: true, force: true });
  }
});

test('directory import uses .txt files, skips hidden entries, and applies catalog metadata', () => {
  const dataDir = tempDir();
  const input = tempDir('dustjacket-tree-');
  try {
    writePayload(input, 'alpha.txt', 'Alpha content');
    writePayload(input, 'nested/beta.txt', 'Beta content');
    fs.writeFileSync(path.join(input, 'notes.md'), 'Should not be imported');
    fs.writeFileSync(path.join(input, '.hidden.txt'), 'Hidden file');
    fs.writeFileSync(path.join(input, 'alpha.json'), JSON.stringify({ title: 'Alpha Sidecar', description: 'From sidecar' }));
    const catalogPath = path.join(input, 'catalog.json');
    fs.writeFileSync(
      catalogPath,
      JSON.stringify({
        'alpha.txt': { title: 'Alpha Catalog Title', filename: 'alpha-filed.txt' },
        'nested/beta.txt': { title: 'Beta Filed', description: 'Second box, rear shelf' },
      }),
    );

    const library = new Library({ dataDir });
    const result = library.importPath(input, { catalogPath });
    assert.equal(result.entries.length, 2);
    const alpha = result.entries.find((entry) => entry.sha256 === (library.list().find((r) => r.title === 'Alpha Catalog Title') || {}).sha256);
    assert.ok(alpha);
    const records = library.list();
    const alphaRecord = records.find((record) => record.title === 'Alpha Catalog Title');
    assert.equal(alphaRecord.filename, 'alpha-filed.txt');
    assert.equal(alphaRecord.description, 'From sidecar', 'catalog does not override unspecified fields from sidecar');
    const betaRecord = records.find((record) => record.title === 'Beta Filed');
    assert.equal(betaRecord.description, 'Second box, rear shelf');
    assert.equal(betaRecord.filename, 'beta.txt');
    assert.deepEqual(
      library.list().map((record) => library.getRecord(record.id).content).sort(),
      ['Alpha content', 'Beta content'],
    );

    assert.throws(() => library.importPath(input, { catalogPath, overrides: { title: 'All' } }), (error) => {
      assert.equal(error instanceof LibraryError, true);
      assert.equal(error.code, 'invalid_arguments');
      return true;
    });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(input, { recursive: true, force: true });
  }
});

test('imports enforce size, encoding, count, and catalog validation', () => {
  const dataDir = tempDir();
  const input = tempDir('dustjacket-limits-');
  try {
    const library = new Library({ dataDir, maxContentBytes: 64, maxRecords: 2 });
    const tooBig = writePayload(input, 'big.txt', 'x'.repeat(80));
    assert.throws(() => library.importFile(tooBig), (error) => error.code === 'content_too_large');
    const empty = writePayload(input, 'empty.txt', '   \n');
    assert.throws(() => library.importFile(empty), (error) => error.code === 'content_empty');
    const binary = path.join(input, 'binary.txt');
    fs.writeFileSync(binary, Buffer.from([0xff, 0xfe, 0xfd, 0x00, 0x80]));
    assert.throws(() => library.importFile(binary), (error) => error.code === 'invalid_encoding');
    assert.throws(() => library.importFile(path.join(input, 'missing.txt')), (error) => error.code === 'not_found');

    const badSidecar = writePayload(input, 'bad-sidecar.txt', 'ok');
    fs.writeFileSync(path.join(input, 'bad-sidecar.json'), '{bad');
    assert.throws(() => library.importFile(badSidecar), (error) => error.code === 'invalid_sidecar');

    const badCatalog = path.join(input, 'catalog.json');
    fs.writeFileSync(badCatalog, '[]');
    assert.throws(() => library.importPath(input, { catalogPath: badCatalog }), (error) => error.code === 'invalid_catalog');

    const emptyDir = tempDir('dustjacket-empty-');
    try {
      assert.throws(() => library.importPath(emptyDir), (error) => error.code === 'no_files');
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }

    library.importFile(writePayload(input, 'one.txt', 'one'));
    library.importFile(writePayload(input, 'two.txt', 'two'));
    assert.throws(() => library.importFile(writePayload(input, 'three.txt', 'three')), (error) => error.code === 'too_many_records');
    assert.equal(library.list().length, 2);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(input, { recursive: true, force: true });
  }
});

test('remove, external library reload, and export behave safely', async () => {
  const dataDir = tempDir();
  const input = tempDir('dustjacket-export-in-');
  const output = tempDir('dustjacket-export-out-');
  try {
    const library = new Library({ dataDir });
    const first = library.importFile(writePayload(input, 'first.txt', 'FIRST PAYLOAD SECRET'), {
      overrides: { title: 'First', filename: 'same-name.txt' },
    });
    const second = library.importFile(writePayload(input, 'second.txt', 'SECOND PAYLOAD SECRET'), {
      overrides: { title: 'Second', filename: 'same-name.txt' },
    });
    const third = library.importFile(writePayload(input, 'third.txt', 'THIRD PAYLOAD SECRET'), {
      overrides: { title: 'Third', filename: '../unsafe/third.txt' },
    });
    assert.equal(third.filename, 'third.txt');

    const exported = library.exportTo(output);
    assert.equal(exported.manifest.length, 3);
    const names = exported.manifest.map((item) => item.exportedAs);
    assert.equal(new Set(names).size, 3, 'exported names must be unique');
    assert.ok(names.includes('same-name.txt'));
    assert.ok(names.some((name) => name.startsWith('same-name-')));
    for (const item of exported.manifest) {
      const content = fs.readFileSync(path.join(output, item.exportedAs), 'utf8');
      assert.ok(['FIRST PAYLOAD SECRET', 'SECOND PAYLOAD SECRET', 'THIRD PAYLOAD SECRET'].includes(content));
      assert.equal(fs.statSync(path.join(output, item.exportedAs)).mode & 0o777, 0o600);
    }
    const manifestRaw = fs.readFileSync(path.join(output, 'manifest.json'), 'utf8');
    assert.equal(manifestRaw.includes('PAYLOAD SECRET'), false, 'manifest must not contain payload content');
    const manifest = JSON.parse(manifestRaw);
    assert.equal(manifest.records.length, 3);
    assert.ok(manifest.records.every((item) => item.sha256 && item.id && item.exportedAs));

    // A second process/instance can update the library; the first sees the change.
    const other = new Library({ dataDir });
    const fourth = other.importFile(writePayload(input, 'fourth.txt', 'FOURTH PAYLOAD'), { overrides: { title: 'Fourth' } });
    assert.equal(library.list().length, 4);
    assert.equal(library.list().at(-1).id, fourth.id);

    const removed = library.remove(first.id);
    assert.equal(removed.id, first.id);
    assert.equal(library.getRecord(first.id), null);
    assert.equal(fs.existsSync(path.join(dataDir, 'dj-records', `${first.id}.txt`)), false);
    assert.throws(() => library.remove(first.id), (error) => error.code === 'not_found');
    assert.equal(library.list().length, 3);
    assert.ok(second.id && library.getRecord(second.id));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(input, { recursive: true, force: true });
    fs.rmSync(output, { recursive: true, force: true });
  }
});

test('missing payload files surface as an explicit library error', () => {
  const dataDir = tempDir();
  const input = tempDir('dustjacket-missing-');
  try {
    const library = new Library({ dataDir });
    const entry = library.importFile(writePayload(input, 'doomed.txt', 'gone soon'), {});
    fs.rmSync(path.join(dataDir, 'dj-records', `${entry.id}.txt`));
    assert.throws(() => library.getRecord(entry.id), (error) => {
      assert.equal(error instanceof LibraryError, true);
      assert.equal(error.code, 'content_missing');
      return true;
    });
    assert.throws(() => library.exportTo(path.join(dataDir, 'nope')), (error) => error.code === 'content_missing');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(input, { recursive: true, force: true });
  }
});
