// No Keycloak, agency or model provider. Exercise only a new synthetic test slot.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmdirSync, statfsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileWindowsLab } from './support/windows-kernel.mjs';

function check(ok, message) {
  if (!ok) throw new Error(message);
}

const rounds = Number(process.argv[2] ?? 20);
check(process.platform === 'win32' && process.argv.length <= 3 &&
  Number.isInteger(rounds) && rounds >= 1 && rounds <= 80, 'Use Windows and 1 to 80 rounds');
const source = fileURLToPath(new URL('../', import.meta.url));
const id = randomBytes(16).toString('hex');
const scratch = realpathSync(tmpdir());
const cwd = join(scratch, 'pq-' + id);
const cache = join(cwd, 'Polyloquy.test.' + id + '-owner.offline-cache-v1');
const kernel = join(cwd, 'test.dill');
const { bsize, bavail } = statfsSync(scratch);
check(bsize * bavail >= 265 * 1024 ** 2, 'Insufficient temporary space');
check(join(cache, 'discussions.v1.gcm.tmp').length < 260, 'Shorter temporary path required');
check(!process.env.NODE_OPTIONS, 'Use a clean Node environment');
mkdirSync(cwd);
const { SystemRoot, WINDIR, PATH, PATHEXT } = process.env;
let ownsSlot = false;
let slotChecked = false;
let failures = 0;
let launches = 0;
try {
  const executable = compileWindowsLab(source, kernel, 'windows_retirement', check);
  const hash = createHash('sha256').update(readFileSync(kernel)).digest('hex');
  function launch(phase) {
    check(realpathSync.native(cwd) === cwd, 'Unexpected test directory');
    const run = spawnSync(executable, [
      '--disable-vm-service', '--disable-vm-service-publication', '--enable-software-rendering', kernel,
    ], {
      cwd, windowsHide: true, timeout: 30000, encoding: 'utf8', input: id + ':' + phase + '\n',
      env: { SystemRoot, WINDIR, PATH, PATHEXT, TEMP: cwd, TMP: cwd },
    });
    launches++;
    // Accept exactly one success response. Do not log any engine output.
    return run.status === 0 && run.stdout.trim() === 'passed';
  }

  check(launch('confirm'), 'Could not establish a vacant isolated slot');
  slotChecked = true;
  try {
    for (let n = 1; n <= rounds; n++) {
      ownsSlot = true;
      check(launch('seed'), 'Fresh sign-in failed');
      check(launch('restore'), 'Cold renewal failed');
      if (!launch('logout')) {
        failures++;
        check(launch('clear'), 'Fallback cleanup failed');
      }
      check(launch('confirm'), 'Fresh process could not confirm sign-out');
      ownsSlot = false;
    }
  } finally {
    if (ownsSlot) check(launch('clear') && launch('confirm'), 'Isolated slot cleanup unconfirmed');
  }
  // Remove only test-owned files. Unexpected directory contents fail the run.
  rmdirSync(cache);
  unlinkSync(join(cwd, 'owner.lock'));
  console.log(JSON.stringify({ rounds, launches, failedSignouts: failures, kernelSha256: hash }));
  check(failures === 0, 'A fallback cleanup cannot turn a failed sign-out into a pass');
} finally {
  check(realpathSync.native(cwd) === cwd, 'Unexpected test directory');
  if (existsSync(kernel)) unlinkSync(kernel);
  if (slotChecked && !ownsSlot) rmdirSync(cwd);
}
