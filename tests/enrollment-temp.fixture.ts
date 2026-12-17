import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

// A fresh checkout has no ignored lab directories. Keep the existing
// project-local custody boundary and refuse redirected fixture parents.
export function enrollmentTemp(prefix: string): string {
  if (!/^[a-z-]+-$/.test(prefix)) throw Error('Invalid enrollment test prefix');
  let parent = realpathSync.native(process.cwd());
  for (const segment of ['docs', 'local']) {
    parent = join(parent, segment);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (realpathSync.native(parent) !== parent) throw Error('Unexpected fixture directory alias');
  }
  return mkdtempSync(join(parent, prefix));
}
