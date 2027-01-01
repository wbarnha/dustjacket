import fs from 'node:fs';
import path from 'node:path';
import { randomHex, sha256Hex } from './crypto.mjs';

export const RECORD_ID_PATTERN = /^r-[a-f0-9]{8}$/;

export class LibraryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LibraryError';
    this.code = code;
  }
}

const DEFAULT_DESCRIPTION = 'Retained record from the closed-file transfer.';
const CONTROL_CHARS = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g;

/** Collapse metadata to a safe single line. Payload content is never passed here. */
export function sanitizeInline(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();
}

/** Produce a safe download/export filename with no directory components. */
export function sanitizeFilename(value, fallback = 'record.txt') {
  let base = String(value || '').replaceAll('\\', '/').split('/').pop() || '';
  base = base
    .replace(CONTROL_CHARS, '')
    .replace(/[<>:"|?*]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '');
  if (!base) base = fallback;
  if (base.length > 120) {
    const extension = path.extname(base).slice(0, 16);
    base = `${base.slice(0, Math.max(1, 120 - extension.length))}${extension}`;
  }
  if (base === '.' || base === '..') base = fallback;
  return base;
}

export function humanizeStem(stem) {
  const cleaned = stem
    .replace(/\.(txt|text|md)$/i, '')
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Retained record';
  return cleaned.replace(/\b\w/g, (letter) => letter.toUpperCase()).slice(0, 120);
}

function publicMeta(entry) {
  return {
    id: entry.id,
    title: entry.title,
    filename: entry.filename,
    description: entry.description,
    bytes: entry.bytes,
    sha256: entry.sha256,
    createdAt: entry.createdAt,
  };
}

function isSafeContentFile(name) {
  return typeof name === 'string' && /^[a-zA-Z0-9._-]+$/.test(name) && !name.startsWith('.');
}

function validEntry(entry) {
  return Boolean(
    entry &&
      typeof entry.id === 'string' &&
      RECORD_ID_PATTERN.test(entry.id) &&
      typeof entry.title === 'string' &&
      typeof entry.description === 'string' &&
      typeof entry.filename === 'string' &&
      isSafeContentFile(entry.contentFile),
  );
}

function writePrivateFileAtomic(filePath, content) {
  const temp = `${filePath}.tmp-${process.pid}-${randomHex(4)}`;
  fs.writeFileSync(temp, content, { mode: 0o600 });
  try {
    fs.chmodSync(temp, 0o600);
  } catch {
    // Ignore filesystems without POSIX permissions.
  }
  fs.renameSync(temp, filePath);
}

function readCatalog(catalogPath) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  } catch (error) {
    throw new LibraryError('invalid_catalog', `Could not read catalog ${catalogPath}: ${error.message}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new LibraryError('invalid_catalog', 'Catalog must be a JSON object mapping file names to metadata.');
  }
  return raw;
}

function catalogValue(catalog, key) {
  if (!catalog || !Object.prototype.hasOwnProperty.call(catalog, key)) return null;
  const value = catalog[key];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value;
}

/**
 * Persistent payload library. Metadata lives in dj-library.json and payload
 * bytes live in dj-records/<id>.txt. Both are private to the operator's data
 * directory; payload content never appears in telemetry.
 */
export class Library {
  constructor({ dataDir, maxContentBytes = 262144, maxRecords = 500 }) {
    this.dataDir = dataDir;
    this.libraryPath = path.join(dataDir, 'dj-library.json');
    this.recordsDir = path.join(dataDir, 'dj-records');
    this.maxContentBytes = maxContentBytes;
    this.maxRecords = maxRecords;
    this.records = [];
    this.signature = null;
    fs.mkdirSync(this.recordsDir, { recursive: true, mode: 0o700 });
    this.refresh(true);
  }

  #signature() {
    try {
      const stat = fs.statSync(this.libraryPath);
      return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
    } catch (error) {
      if (error.code === 'ENOENT') return 'missing';
      throw error;
    }
  }

  refresh(force = false) {
    const signature = this.#signature();
    if (!force && signature === this.signature) return;
    if (signature === 'missing') {
      this.records = [];
      this.signature = signature;
      return;
    }
    let document;
    try {
      document = JSON.parse(fs.readFileSync(this.libraryPath, 'utf8'));
    } catch (error) {
      throw new LibraryError('library_corrupt', `Could not read ${this.libraryPath}: ${error.message}`);
    }
    if (!document || !Array.isArray(document.records)) {
      throw new LibraryError('library_corrupt', 'dj-library.json does not contain a records array.');
    }
    this.records = document.records.filter(validEntry).map((entry) => ({
      id: entry.id,
      title: entry.title,
      filename: entry.filename,
      description: entry.description,
      bytes: Number(entry.bytes) || 0,
      sha256: typeof entry.sha256 === 'string' ? entry.sha256 : '',
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : new Date().toISOString(),
      contentFile: entry.contentFile,
    }));
    this.signature = signature;
  }

  #save(records) {
    const document = { version: 1, updatedAt: new Date().toISOString(), records };
    writePrivateFileAtomic(this.libraryPath, `${JSON.stringify(document, null, 2)}\n`);
    this.records = records;
    this.signature = this.#signature();
  }

  #newId() {
    const existing = new Set(this.records.map((entry) => entry.id));
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const id = `r-${randomHex(4)}`;
      if (!existing.has(id)) return id;
    }
    throw new LibraryError('id_exhausted', 'Could not allocate a unique record id');
  }

  #sidecarMetadata(filePath) {
    const candidates = [`${filePath}.json`];
    if (filePath.toLowerCase().endsWith('.txt')) candidates.push(`${filePath.slice(0, -4)}.json`);
    for (const candidate of new Set(candidates)) {
      if (!fs.existsSync(candidate)) continue;
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      } catch (error) {
        throw new LibraryError('invalid_sidecar', `Could not parse sidecar ${candidate}: ${error.message}`);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new LibraryError('invalid_sidecar', `Sidecar ${candidate} must be a JSON object.`);
      }
      return { title: parsed.title, filename: parsed.filename, description: parsed.description };
    }
    return {};
  }

  #readPayload(filePath) {
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch (error) {
      throw new LibraryError('not_found', `Could not read ${filePath}: ${error.message}`);
    }
    if (!stat.isFile()) throw new LibraryError('not_a_file', `${filePath} is not a file.`);
    if (stat.size > this.maxContentBytes) {
      throw new LibraryError('content_too_large', `${path.basename(filePath)} is ${stat.size} bytes; the limit is ${this.maxContentBytes}.`);
    }
    if (stat.size === 0) throw new LibraryError('content_empty', `${path.basename(filePath)} is empty.`);
    const buffer = fs.readFileSync(filePath);
    let content;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      throw new LibraryError('invalid_encoding', `${path.basename(filePath)} is not valid UTF-8 text.`);
    }
    if (content.startsWith('\uFEFF')) content = content.slice(1);
    if (!content.trim()) throw new LibraryError('content_empty', `${path.basename(filePath)} contains only whitespace.`);
    return content;
  }

  /** Import one text payload file with optional metadata from sidecar/catalog/overrides. */
  importFile(filePath, { catalogEntry = null, overrides = {} } = {}) {
    this.refresh();
    if (this.records.length >= this.maxRecords) {
      throw new LibraryError('too_many_records', `The library is full (${this.maxRecords} records). Remove a record first.`);
    }
    const absolute = path.resolve(filePath);
    const content = this.#readPayload(absolute);
    const sidecar = this.#sidecarMetadata(absolute);
    const sources = [overrides || {}, catalogEntry || {}, sidecar];
    const pick = (key) => {
      for (const source of sources) {
        if (source && typeof source[key] === 'string' && source[key].trim()) return source[key];
      }
      return null;
    };

    const baseName = path.basename(absolute);
    const stem = baseName.replace(/\.[^.]+$/, '');
    const title = sanitizeInline(pick('title') || humanizeStem(stem), 140) || 'Retained record';
    const filename = sanitizeFilename(pick('filename') || baseName, `${sanitizeFilename(stem, 'record')}.txt`);
    const description = sanitizeInline(pick('description') || DEFAULT_DESCRIPTION, 500) || DEFAULT_DESCRIPTION;

    const id = this.#newId();
    const contentFile = `${id}.txt`;
    const destination = path.join(this.recordsDir, contentFile);
    writePrivateFileAtomic(destination, content);

    const entry = {
      id,
      title,
      filename,
      description,
      bytes: Buffer.byteLength(content, 'utf8'),
      sha256: sha256Hex(content),
      createdAt: new Date().toISOString(),
      contentFile,
    };

    try {
      this.#save([...this.records, entry]);
    } catch (error) {
      try {
        fs.unlinkSync(destination);
      } catch {
        // Best effort cleanup only.
      }
      throw error;
    }
    return publicMeta(entry);
  }

  #collectFiles(directory, root = directory) {
    const found = [];
    const names = fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of names) {
      if (dirent.name.startsWith('.')) continue;
      const absolute = path.join(directory, dirent.name);
      if (dirent.isDirectory()) found.push(...this.#collectFiles(absolute, root));
      else if (dirent.isFile() && dirent.name.toLowerCase().endsWith('.txt')) found.push(absolute);
    }
    return found;
  }

  /** Import a single file or every .txt file under a directory. */
  importPath(inputPath, { catalogPath = null, overrides = {} } = {}) {
    const absolute = path.resolve(inputPath);
    let stat;
    try {
      stat = fs.statSync(absolute);
    } catch (error) {
      throw new LibraryError('not_found', `Import path does not exist: ${inputPath}`);
    }
    const catalog = catalogPath ? readCatalog(path.resolve(catalogPath)) : null;
    const hasOverrides = Object.values(overrides || {}).some((value) => typeof value === 'string' && value.trim());

    if (stat.isFile()) {
      const catalogEntry = catalog ? catalogValue(catalog, path.basename(absolute)) : null;
      const entry = this.importFile(absolute, { catalogEntry, overrides });
      return { entries: [entry], skipped: [] };
    }
    if (!stat.isDirectory()) throw new LibraryError('not_a_file', `Import path is neither a file nor a directory: ${inputPath}`);
    if (hasOverrides) {
      throw new LibraryError('invalid_arguments', '--title, --filename, and --description can only be used when importing a single file.');
    }

    const files = this.#collectFiles(absolute);
    if (files.length === 0) throw new LibraryError('no_files', 'No .txt payload files were found in that directory.');
    const entries = [];
    for (const file of files) {
      const relative = path.relative(absolute, file).split(path.sep).join('/');
      const byPath = catalog ? catalogValue(catalog, relative) : null;
      const byName = catalog ? catalogValue(catalog, path.basename(file)) : null;
      try {
        entries.push(this.importFile(file, { catalogEntry: byPath || byName, overrides: {} }));
      } catch (error) {
        if (error instanceof LibraryError) throw new LibraryError(error.code, `${relative}: ${error.message}`);
        throw error;
      }
    }
    return { entries, skipped: [] };
  }

  list() {
    this.refresh();
    return this.records.map(publicMeta);
  }

  getRecord(id) {
    this.refresh();
    const entry = this.records.find((record) => record.id === id);
    if (!entry) return null;
    const contentPath = path.join(this.recordsDir, entry.contentFile);
    let content;
    try {
      content = fs.readFileSync(contentPath, 'utf8');
    } catch (error) {
      throw new LibraryError('content_missing', `Payload file for ${id} is missing or unreadable: ${error.message}`);
    }
    return { record: publicMeta(entry), content };
  }

  remove(id) {
    this.refresh();
    const entry = this.records.find((record) => record.id === id);
    if (!entry) throw new LibraryError('not_found', `No record with id ${id}.`);
    const remaining = this.records.filter((record) => record.id !== id);
    this.#save(remaining);
    try {
      fs.unlinkSync(path.join(this.recordsDir, entry.contentFile));
    } catch {
      // Metadata is already gone; a leftover private file is harmless.
    }
    return publicMeta(entry);
  }

  /** Write decoy files plus a metadata-only manifest for planting elsewhere. */
  exportTo(outputDirectory) {
    this.refresh();
    const directory = path.resolve(outputDirectory);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const used = new Set();
    const manifest = [];

    for (const entry of this.records) {
      const contentPath = path.join(this.recordsDir, entry.contentFile);
      let content;
      try {
        content = fs.readFileSync(contentPath);
      } catch (error) {
        throw new LibraryError('content_missing', `Payload file for ${entry.id} is missing or unreadable: ${error.message}`);
      }

      let exported = sanitizeFilename(entry.filename, `${entry.id}.txt`);
      if (used.has(exported.toLowerCase())) {
        const extension = path.extname(exported);
        const stem = exported.slice(0, exported.length - extension.length);
        exported = sanitizeFilename(`${stem}-${entry.id}${extension}`, `${entry.id}.txt`);
      }
      let counter = 2;
      while (used.has(exported.toLowerCase())) {
        const extension = path.extname(exported);
        exported = sanitizeFilename(`${entry.id}-${counter}${extension}`, `${entry.id}-${counter}.txt`);
        counter += 1;
      }
      used.add(exported.toLowerCase());
      writePrivateFileAtomic(path.join(directory, exported), content);
      manifest.push({
        id: entry.id,
        title: entry.title,
        filename: entry.filename,
        exportedAs: exported,
        description: entry.description,
        bytes: entry.bytes,
        sha256: entry.sha256,
        createdAt: entry.createdAt,
      });
    }

    writePrivateFileAtomic(
      path.join(directory, 'manifest.json'),
      `${JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), records: manifest }, null, 2)}\n`,
    );
    return { directory, manifest };
  }
}
