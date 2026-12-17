// Shared compiler for opt-in Windows Flutter engine fixtures.
import { spawnSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

export function compileWindowsLab(sourceRoot, kernel, entry, check) {
  check(process.platform === 'win32' && (entry === 'windows_pair' || entry === 'windows_retirement'),
    'Unexpected Windows test entry');
  check(isAbsolute(process.env.FLUTTER_ROOT ?? ''), 'Local Flutter SDK required');
  const sdk = join(process.env.FLUTTER_ROOT, 'bin/cache');
  const engine = join(sdk, 'artifacts/engine');
  const win = join(engine, 'windows-x64');
  const result = spawnSync(join(sdk, 'dart-sdk/bin/dartaotruntime.exe'), [
    join(win, 'frontend_server_aot.dart.snapshot'),
    '--sdk-root', join(engine, 'common/flutter_patched_sdk') + '/',
    '--target=flutter', '--no-link-platform', '--packages', '.dart_tool/package_config.json',
    '--output-dill', kernel, 'integration_lab/' + entry + '.dart',
  ], { cwd: join(sourceRoot, 'clients/polyloquy'), windowsHide: true, timeout: 120000, stdio: 'ignore' });
  check(result.status === 0, 'Windows test kernel compilation failed');
  return join(win, 'flutter_tester.exe');
}
