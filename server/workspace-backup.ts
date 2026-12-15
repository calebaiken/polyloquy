import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, opendirSync, readSync,
  realpathSync, rmdirSync, unlinkSync, writeSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

const chunkBytes = 1024 * 1024;
const maxEntries = 100_000;
const databaseName = 'forum.sqlite';
const identityName = 'keycloak.dump';
const workspace = 'workspaces';
const uuid = z.uuid();
const invalid = () => Error('Invalid workspace backup entry or changed source');
type Kind = 'directory' | 'file';
type Entry = { path: string; kind: Kind; stamp: string };
export interface WorkspaceCounts { workspaceFiles: number; workspaceBytes: number; identityBytes?: number }

// The sealed SQLite container has its own format. It cannot be mistaken for
// a standalone agency database by a database-only restore.
const schema = [
  'CREATE TABLE entries (seq INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, bytes INTEGER NOT NULL, digest TEXT NOT NULL) STRICT',
  'CREATE TABLE chunks (entry INTEGER NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (entry, part)) STRICT, WITHOUT ROWID',
];
const format = 0x50515731; // PQW1
const withIdentity = 0x50515732; // PQW2, mandatory private PostgreSQL member

function validateComponent(name: string) {
  // The same archive must not acquire a different meaning after a change of OS.
  if (!name || name.length > 255 || /[<>:"/\\|?*\x00-\x1f\uFFFD]|[. ]$/u.test(name) ||
      /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name)) throw invalid();
}

function validator(agency: DatabaseSync) {
  const room = agency.prepare('SELECT id FROM rooms WHERE id=?');
  const names = new Set<string>();
  const directories = new Set<string>();
  return (path: string, kind: Kind) => {
    const parts = path.split('/');
    const alias = path.normalize('NFC').toUpperCase();
    if (names.size >= maxEntries || names.has(alias) || parts[0] !== workspace ||
        (parts.length <= 2 && kind !== 'directory') || parts.slice(2).join('/').length > 240) throw invalid();
    for (const part of parts) validateComponent(part);
    if (parts.length > 1 && !directories.has(parts.slice(0, -1).join('/'))) throw invalid();
    if (parts.length === 2 && (!uuid.safeParse(parts[1]).success || !room.get(parts[1]!))) throw invalid();
    names.add(alias);
    if (kind === 'directory') directories.add(path);
  };
}

function stamp(s: ReturnType<typeof fileInfo>) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/');
}
function fileIdentity(s: ReturnType<typeof fileInfo>) {
  return s.dev + '/' + s.ino;
}
function fileInfo(path: string) {
  const s = lstatSync(path, { bigint: true });
  if (s.isSymbolicLink() || (!s.isDirectory() && !(s.isFile() && s.nlink === 1n)) ||
      relative(path, realpathSync.native(path)) !== '') throw invalid();
  return s;
}
function inventory(root: string, agency: DatabaseSync) {
  const validate = validator(agency);
  const entries: Entry[] = [];
  function visit(path: string) {
    const full = join(root, path);
    const stat = fileInfo(full);
    const kind = stat.isDirectory() ? 'directory' : 'file';
    validate(path, kind);
    entries.push({ path, kind, stamp: stamp(stat) });
    if (kind !== 'directory') return;
    const dir = opendirSync(full);
    const children: string[] = [];
    try {
      for (let item = dir.readSync(); item; item = dir.readSync()) {
        validateComponent(item.name);
        if (children.length >= maxEntries) throw invalid();
        children.push(item.name);
      }
    } finally { dir.closeSync(); }
    for (const child of children.sort()) visit(path + '/' + child);
  }
  visit(workspace);
  return entries;
}

function count(total: WorkspaceCounts, bytes: number) {
  total.workspaceFiles++;
  total.workspaceBytes += bytes;
  if (!Number.isSafeInteger(total.workspaceBytes)) throw invalid();
}

export function packWorkspace(container: string, snapshot: string, source: string, identity?: string): WorkspaceCounts {
  const db = new DatabaseSync(container);
  try {
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA application_id=' + (identity ? withIdentity : format));
    db.exec('BEGIN IMMEDIATE');
    for (const statement of schema) db.exec(statement);
    const addEntry = db.prepare('INSERT INTO entries VALUES (?,?,?,?,?)');
    const addChunk = db.prepare('INSERT INTO chunks VALUES (?,?,?)');
    const buffer = Buffer.allocUnsafe(chunkBytes);
    const total: WorkspaceCounts = { workspaceFiles: 0, workspaceBytes: 0 };
    let seq = 0;
    function append(file: string, path: string, expected: string) {
      const digest = createHash('sha256');
      let size = 0, part = 0;
      const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
      try {
        const before = fstatSync(fd, { bigint: true });
        if (!before.isFile() || before.nlink !== 1n || stamp(before) !== expected) throw invalid();
        while (BigInt(size) < before.size) {
          const n = readSync(fd, buffer, 0, Math.min(Number(before.size) - size, chunkBytes), null);
          if (!n) throw invalid();
          const chunk = buffer.subarray(0, n);
          digest.update(chunk);
          addChunk.run(seq, part++, chunk);
          size += n;
        }
        if (stamp(fstatSync(fd, { bigint: true })) !== expected || stamp(fileInfo(file)) !== expected) throw invalid();
      } finally { closeSync(fd); }
      addEntry.run(seq++, path, 'file', size, digest.digest('hex'));
      if (path === identityName) {
        if (!size) throw invalid();
        total.identityBytes = size;
      } else if (path !== databaseName) count(total, size);
    }
    const agency = new DatabaseSync(snapshot, { readOnly: true });
    try {
      const entries = inventory(source, agency);
      append(snapshot, databaseName, stamp(fileInfo(snapshot)));
      if (identity) append(identity, identityName, stamp(fileInfo(identity)));
      for (const item of entries) {
        if (item.kind === 'directory') addEntry.run(seq++, item.path, item.kind, 0, '');
        else append(join(source, item.path), item.path, item.stamp);
      }
      const after = inventory(source, agency);
      if (after.length !== entries.length || after.some((e, i) =>
        entries[i]!.path !== e.path || entries[i]!.kind !== e.kind || entries[i]!.stamp !== e.stamp)) throw invalid();
    } finally { agency.close(); }
    db.exec('COMMIT');
    return total;
  } finally { db.close(); }
}

// Only paths exclusively created by this restore can be cleaned on failure.
// Never walk the destination to decide what to remove.
export class WorkspaceStage {
  private readonly created = new Map<string, { kind: Kind; identity: string; stamp?: string }>();
  constructor(readonly root: string) {}
  add(path: string, write?: (fd: number) => void) {
    const full = join(this.root, path);
    const parent = dirname(full);
    if ((!path.startsWith(workspace + '/') && path !== workspace) ||
        relative(parent, realpathSync.native(parent)) !== '' ||
        relative(this.root, full) !== path.split('/').join(sep)) throw invalid();
    if (!write) {
      mkdirSync(full, { mode: 0o700 });
      this.created.set(full, { kind: 'directory', identity: fileIdentity(fileInfo(full)) });
    } else {
      const fd = openSync(full, 'wx', 0o600);
      try {
        const item = { kind: 'file' as const, identity: fileIdentity(fstatSync(fd, { bigint: true })), stamp: '' };
        this.created.set(full, item);
        write(fd);
        item.stamp = stamp(fstatSync(fd, { bigint: true }));
      } finally { closeSync(fd); }
    }
  }
  finish() {
    if (!this.created.has(join(this.root, workspace))) throw invalid();
    for (const [path, item] of [...this.created].reverse()) {
      const info = fileInfo(path);
      if (fileIdentity(info) !== item.identity) throw invalid();
      if (item.kind === 'file') {
        if (stamp(info) !== item.stamp) throw invalid();
        continue;
      }
      const dir = opendirSync(path);
      try {
        for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
          if (!this.created.has(join(path, entry.name))) throw invalid();
        }
      } finally { dir.closeSync(); }
      if (process.platform !== 'win32') {
        const fd = openSync(path, 'r');
        try { fsyncSync(fd); } finally { closeSync(fd); }
      }
    }
  }
  clean() {
    const failures = [];
    for (const [path, item] of [...this.created].reverse()) {
      try {
        if (fileIdentity(fileInfo(path)) !== item.identity) throw invalid();
        if (item.kind === 'file') unlinkSync(path);
        else rmdirSync(path);
      } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Workspace staging cleanup incomplete');
  }
}

export function unpackWorkspace(container: string, snapshot: string, stage: WorkspaceStage,
  inspect: (db: DatabaseSync) => void, identity?: string): WorkspaceCounts {
  const db = new DatabaseSync(container, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    const objects = db.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid LIMIT 3").all();
    if (db.prepare('PRAGMA application_id').get()?.application_id !== (identity ? withIdentity : format) ||
        objects.length !== schema.length || objects.some((r, i) => r.sql !== schema[i]) ||
        db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok') throw invalid();
    const chunks = db.prepare('SELECT part, length(data) AS n, substr(data,1,?) AS data FROM chunks WHERE entry=? ORDER BY part');
    let consumed = 0;
    const total: WorkspaceCounts = { workspaceFiles: 0, workspaceBytes: 0 };
    function extract(seq: number, fd: number, bytes: number, expected: string) {
      const hash = createHash('sha256');
      let size = 0, part = 0;
      for (const row of chunks.iterate(chunkBytes, seq)) {
        const data = row.data;
        if (!(data instanceof Uint8Array) || row.part !== part++ || row.n !== data.length ||
            data.length === 0 || size + data.length > bytes) throw invalid();
        hash.update(data);
        for (let offset = 0; offset < data.length;) {
          const n = writeSync(fd, data, offset, data.length - offset);
          if (!n) throw invalid();
          offset += n;
        }
        consumed++;
        size += data.length;
      }
      if (size !== bytes || hash.digest('hex') !== expected || fstatSync(fd).size !== bytes) throw invalid();
      fsyncSync(fd);
    }
    // Check byte lengths before decoding. Avoid accepting a truncated name
    // when a database string contains a NUL or malformed encoding.
    const oversized = db.prepare(`SELECT 1 FROM entries WHERE
      length(CAST(path AS BLOB)) > 1200 OR instr(path, char(0)) > 0 OR
      length(CAST(kind AS BLOB)) > 9 OR instr(kind, char(0)) > 0 OR
      length(CAST(digest AS BLOB)) > 64 OR instr(digest, char(0)) > 0 LIMIT 1`).get();
    if (oversized) throw invalid();
    const primary = db.prepare('SELECT * FROM entries WHERE seq=0').get();
    if (primary?.path !== databaseName || primary.kind !== 'file' || typeof primary.bytes !== 'number' ||
        typeof primary.digest !== 'string') throw invalid();
    const fd = openSync(snapshot, 'r+');
    try { extract(0, fd, primary.bytes, primary.digest); } finally { closeSync(fd); }
    const agency = new DatabaseSync(snapshot, { readOnly: true });
    try {
      agency.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
      inspect(agency);
      const validate = validator(agency);
      let seq = 1;
      for (const row of db.prepare('SELECT * FROM entries WHERE seq<>0 ORDER BY seq').iterate()) {
        const { path, kind, bytes, digest } = row;
        if (row.seq !== seq || typeof path !== 'string' || (kind !== 'file' && kind !== 'directory') ||
            typeof bytes !== 'number' || bytes < 0 || typeof digest !== 'string') throw invalid();
        if (identity && seq === 1) {
          if (path !== identityName || kind !== 'file' || !bytes) throw invalid();
          const output = openSync(identity, 'r+');
          try { extract(seq, output, bytes, digest); } finally { closeSync(output); }
          total.identityBytes = bytes;
          seq++;
          continue;
        }
        validate(path, kind);
        if (kind === 'file') {
          stage.add(path, fd => extract(seq, fd, bytes, digest));
          count(total, bytes);
        } else {
          if (bytes !== 0 || digest !== '') throw invalid();
          stage.add(path);
        }
        seq++;
      }
      if (seq < (identity ? 3 : 2) || db.prepare('SELECT count(*) AS n FROM chunks').get()?.n !== consumed) throw invalid();
    } finally { agency.close(); }
    return total;
  } finally { db.close(); }
}
