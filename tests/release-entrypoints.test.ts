import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const commands = [
  ['server/agency-backup.ts', /Usage: agency-backup/],
  ['server/inspect-enrollments.ts', /Enrollment inspection refused/],
  ['scripts/export-native-setup.mjs', /Setup export failed/],
  ['scripts/check-private-https.mjs', /"status":"FAIL","stage":"environment"/],
  ['scripts/support/identity-cluster.mjs', /--measure/],
] as const;

test('commands invoked through the current release link reject missing arguments', async t => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-entry-'));
  t.after(() => rmdirSync(root));
  const current = join(root, 'current');
  symlinkSync(resolve('.'), current, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    for (const [file, message] of commands) {
      await t.test(file, () => {
        const loader = file.endsWith('.ts') ? ['--import', 'tsx'] : [];
        const child = spawnSync(process.execPath, ['--max-old-space-size=128', ...loader, join(current, file)],
          { encoding: 'utf8', timeout: 30_000, windowsHide: true });
        assert.ifError(child.error);
        assert.equal(child.status, 1, child.stderr);
        assert.match(child.stdout + child.stderr, message);
      });
    }
  } finally {
    unlinkSync(current);
  }
});
