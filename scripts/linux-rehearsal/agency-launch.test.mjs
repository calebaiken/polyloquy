// Run from the compiled checkout. Make only the fixture's server executable unavailable.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { withTestAgency } from '../support/oidc-agency.mjs';

test('a failed agency launch keeps the original error and cleans up', async () => {
  let directory, absent;
  await assert.rejects(withTestAgency(async ({ root, source, start }) => {
    directory = root;
    absent = join(root, 'no-such-node.exe');
    assert.ok(!existsSync(absent));
    const original = process.execPath;
    try {
      process.execPath = absent;
      await start(source);
    } finally {
      process.execPath = original;
    }
  }), error => error.code === 'ENOENT' && error.path === absent);
  assert.ok(directory && !existsSync(directory));
});
