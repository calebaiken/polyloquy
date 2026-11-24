import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve('.');
const VERIFY_SCRIPT = join(ROOT, 'packaging', 'linux', 'verify.py');
const REVISION = 'a'.repeat(40);

const REQUIRED_NON_JSON_FILES = [
  'packaging/linux/Containerfile',
  'packaging/linux/README.md',
  'packaging/linux/polyloquy.service',
  'docs/A2_SEARCH_AND_OBJECTIVES.md',
  'docs/ALPHA_SECURITY_DESIGN.md',
  'docs/C_PROJECT_BINDINGS.md',
  'docs/D_PROACTIVE_MONITORING.md',
  'docs/DEVICE_CLEANUP.md',
  'docs/E1_APPROVAL.md',
  'docs/E1_BOUNDARY.md',
  'docs/ENCRYPTED_AGENCY_BACKUP.md',
  'docs/NATIVE_AUTH.md',
  'scripts/check-private-https.mjs',
  'scripts/export-native-setup.mjs',
  'dist/server/main.js',
  'dist/server/operator.js',
  'dist/server/agency-backup.js',
  'dist/server/objectives.js',
  'dist/server/search.js',
  'dist/server/projects.js',
  'dist/server/monitors.js',
  'dist/shared/types.js',
  'dist/web/index.html',
  'dist/web/assets/index-test.js',
  'dist/web/fonts/eb-garamond-LICENSE.txt',
  'dist/web/fonts/eb-garamond-latin-400-normal.woff2',
  'dist/web/fonts/inter-LICENSE.txt',
  'dist/web/fonts/inter-latin-400-normal.woff2',
  'dist/web/fonts/inter-latin-500-normal.woff2',
  'dist/web/fonts/inter-latin-600-normal.woff2',
  'dist/web/fonts/jetbrains-mono-LICENSE.txt',
  'dist/web/fonts/jetbrains-mono-latin-400-normal.woff2',
];

interface ArchiveOptions {
  omit?: string[];
  extra?: Record<string, string>;
  mtime?: number;
  tamperManifestDigestFor?: string;
  corruptSidecar?: boolean;
}

function buildCanonicalArchive(outDir: string, options: ArchiveOptions = {}) {
  const pkg = readFileSync(join(ROOT, 'package.json'), 'utf8');
  const lock = readFileSync(join(ROOT, 'package-lock.json'), 'utf8');
  const files: Record<string, string> = {
    'package.json': pkg,
    'package-lock.json': lock,
  };
  for (const rel of REQUIRED_NON_JSON_FILES) {
    if (options.omit?.includes(rel)) continue;
    files[rel] = `// synthetic placeholder for ${rel}\n`;
  }
  if (options.extra) {
    for (const [k, v] of Object.entries(options.extra)) files[k] = v;
  }

  const archivePath = join(outDir, `polyloquy-linux-${REVISION}.tar.gz`);
  const specPath = join(outDir, 'spec.json');
  writeFileSync(
    specPath,
    JSON.stringify({
      archivePath,
      revision: REVISION,
      mtime: options.mtime ?? 0,
      tamperManifestDigestFor: options.tamperManifestDigestFor ?? null,
      corruptSidecar: Boolean(options.corruptSidecar),
      files,
    }),
  );

  const script = `
import gzip, hashlib, io, json, sys, tarfile
from pathlib import Path

spec = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
files = {k: v.encode("utf-8") for k, v in spec["files"].items()}
manifest = {
    "schema": 1,
    "revision": spec["revision"],
    "node": "v24.13.0",
    "npm": "11.0.0",
    "python": "3.12.0",
    "zlib": "1.3.1",
    "files": {
        k: {"sha256": hashlib.sha256(v).hexdigest(), "bytes": len(v)}
        for k, v in sorted(files.items())
    },
}
if spec["tamperManifestDigestFor"] and spec["tamperManifestDigestFor"] in manifest["files"]:
    manifest["files"][spec["tamperManifestDigestFor"]]["sha256"] = "0" * 64
files["release.json"] = (json.dumps(manifest, indent=2) + "\\n").encode("utf-8")

archive = Path(spec["archivePath"])
with archive.open("wb") as raw:
    with gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0, compresslevel=9) as gz:
        with tarfile.open(fileobj=gz, mode="w|", format=tarfile.USTAR_FORMAT) as tar:
            for name, data in sorted(files.items()):
                info = tarfile.TarInfo(name)
                info.mode = 0o644
                info.uid = 0
                info.gid = 0
                info.mtime = spec["mtime"]
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))

digest = hashlib.sha256(archive.read_bytes()).hexdigest()
if spec["corruptSidecar"]:
    digest = "f" * 64
Path(str(archive) + ".sha256").write_bytes(f"{digest}  {archive.name}\\n".encode("ascii"))
`;
  const pack = spawnSync('python', ['-c', script, specPath], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(pack.status, 0, pack.stderr || pack.stdout);
  return archivePath;
}

function runVerify(archivePath: string) {
  return spawnSync('python', [VERIFY_SCRIPT, archivePath], {
    encoding: 'utf8',
    windowsHide: true,
  });
}

test('packaging/linux/verify.py accepts valid schema v9 archives and rejects sidecar, missing, traversal, noncanonical, and digest tampering', () => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-linux-pkg-'));
  try {
    const mk = (name: string) => {
      const dir = join(root, name);
      mkdirSync(dir);
      return dir;
    };

    // 1. Valid canonical archive succeeds.
    const validArchive = buildCanonicalArchive(mk('ok'));
    const validRes = runVerify(validArchive);
    assert.equal(validRes.status, 0, validRes.stderr);
    const parsed = JSON.parse(validRes.stdout);
    assert.equal(parsed.revision, REVISION);
    assert.match(parsed.archiveSha256, /^[a-f0-9]{64}$/);
    assert.ok(parsed.payloadFiles >= REQUIRED_NON_JSON_FILES.length + 2);
    assert.ok(parsed.productionPackages > 0);

    // 2. Tampered .sha256 sidecar rejected.
    const sidecarArchive = buildCanonicalArchive(mk('bad-sidecar'), { corruptSidecar: true });
    const sidecarRes = runVerify(sidecarArchive);
    assert.equal(sidecarRes.status, 1);
    assert.match(sidecarRes.stderr, /sidecar/i);

    // 3. Missing dist/server/monitors.js rejected.
    const missingArchive = buildCanonicalArchive(mk('missing-monitors'), {
      omit: ['dist/server/monitors.js'],
    });
    const missingRes = runVerify(missingArchive);
    assert.equal(missingRes.status, 1);
    assert.match(missingRes.stderr, /missing/i);

    // 4. Path traversal / disallowed member rejected.
    const traversalArchive = buildCanonicalArchive(mk('traversal'), {
      extra: { '../escape.txt': 'evil' },
    });
    const traversalRes = runVerify(traversalArchive);
    assert.equal(traversalRes.status, 1);
    assert.match(traversalRes.stderr, /disallowed/i);

    // 5. Noncanonical mtime rejected.
    const noncanonicalArchive = buildCanonicalArchive(mk('noncanonical'), { mtime: 12345 });
    const noncanonicalRes = runVerify(noncanonicalArchive);
    assert.equal(noncanonicalRes.status, 1);
    assert.match(noncanonicalRes.stderr, /noncanonical/i);

    // 6. Manifest SHA-256 mismatch rejected.
    const mismatchArchive = buildCanonicalArchive(mk('mismatch'), {
      tamperManifestDigestFor: 'dist/server/monitors.js',
    });
    const mismatchRes = runVerify(mismatchArchive);
    assert.equal(mismatchRes.status, 1);
    assert.match(mismatchRes.stderr, /do not match the manifest/i);
  } finally {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  }
});
