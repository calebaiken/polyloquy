import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { identityConfig } from '../server/identity-backup.js';
import { packWorkspace, unpackWorkspace, WorkspaceStage } from '../server/workspace-backup.js';

test('identity backup requires a fixed local database, key custody and correct operation', () => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-pg-config-'));
  try {
    const path = join(root, 'pg.json'), source = join(root, 'agency'), passfile = join(root, 'pgpass');
    mkdirSync(source);
    writeFileSync(passfile, 'only-a-fixture', { mode: 0o600 });
    const config = { version: 1, database: 'keycloak', user: 'identity', passfile, bin: resolve(root),
      action: 'capture', port: 5432, issuer: 'https://id.example/realms/private', subject: randomUUID() };
    writeFileSync(path, JSON.stringify(config));
    assert.deepEqual(identityConfig(path, 'capture', source), config);
    assert.throws(() => identityConfig(path, 'restore-to-empty', source));
    assert.throws(() => identityConfig(path, 'capture', root));
    const inside = join(source, 'pgpass');
    writeFileSync(inside, 'test', { mode: 0o600 });
    for (const diff of [
      { bin: '.' }, { passfile: inside }, { passfile: 'pgpass' }, { user: 'name,other' },
      { port: 0 }, { port: 65536 }, { host: 'db.example' }, { password: 'inline' }, { service: 'local' },
      { database: 'postgres' }, { database: 'template1' }, { database: 'host=remote' },
      { database: 'postgresql://127.0.0.1/keycloak' }, { subject: 'other' }, { issuer: 'https://id.example/realms/master' },
      { issuer: 'http://id.example/realms/private' }, { issuer: 'https://id.example/realms/x?query' },
      { issuer: 'https://user@id.example/realms/private' }, { issuer: 'https://id.example/realms/invalid%20name' },
    ]) {
      writeFileSync(path, JSON.stringify({ ...config, ...diff }));
      assert.throws(() => identityConfig(path, 'capture', source));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('identity dump is mandatory and separate from workspaces across format and chunk boundaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-pg-inventory-'));
  try {
    const snapshot = join(root, 'source.sqlite'), archive = join(root, 'archive'), old = join(root, 'old');
    const roomId = randomUUID(), room = join(root, 'workspaces', roomId);
    const db = new DatabaseSync(snapshot);
    try {
      db.exec('CREATE TABLE rooms(id TEXT PRIMARY KEY)');
      db.prepare('INSERT INTO rooms VALUES (?)').run(roomId);
    } finally { db.close(); }
    mkdirSync(room, { recursive: true });
    const dump = join(root, 'postgres.dump'), bytes = randomBytes(1024 * 1024 + 27);
    writeFileSync(dump, bytes);
    writeFileSync(join(room, 'keycloak.dump'), 'ordinary');
    const counts = packWorkspace(archive, snapshot, root, dump);
    assert.deepEqual(counts, { workspaceFiles: 1, workspaceBytes: 8, identityBytes: bytes.length });
    packWorkspace(old, snapshot, root);
    const pristine = readFileSync(archive);
    function extract(path: string, identity: boolean, ok = false) {
      const out = mkdtempSync(join(root, 'candidate-'));
      const privateFile = join(out, 'private'), data = join(out, 'candidate.sqlite');
      const stage = new WorkspaceStage(out);
      writeFileSync(data, '');
      if (identity) writeFileSync(privateFile, '');
      const run = () => unpackWorkspace(path, data, stage, () => {}, identity ? privateFile : undefined);
      if (ok) {
        assert.deepEqual(run(), counts);
        stage.finish();
        assert.deepEqual(readFileSync(privateFile), bytes);
        assert.equal(readFileSync(join(out, 'workspaces', roomId, 'keycloak.dump'), 'utf8'), 'ordinary');
        assert.deepEqual(readdirSync(out).sort(), ['candidate.sqlite', 'private', 'workspaces']);
      } else assert.throws(run, /Invalid workspace backup/);
      stage.clean();
      assert.equal(existsSync(join(out, 'workspaces')), false);
    }
    extract(archive, true, true);
    extract(old, true);
    extract(archive, false);
    for (const stmt of [
      'DELETE FROM entries WHERE seq=1',
      "UPDATE entries SET path='workspaces/other' WHERE seq=1",
      'UPDATE entries SET bytes=bytes-1 WHERE seq=1',
      'UPDATE chunks SET data=zeroblob(length(data)) WHERE entry=1 AND part=1',
      'DELETE FROM chunks WHERE entry=1 AND part=0',
      'INSERT INTO chunks VALUES (1,4,zeroblob(5))',
    ]) {
      writeFileSync(archive, pristine);
      const edited = new DatabaseSync(archive);
      try { assert.equal(edited.prepare(stmt).run().changes, 1); } finally { edited.close(); }
      extract(archive, true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
