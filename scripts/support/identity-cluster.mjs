// Disposable Windows lab only. Reuse the pinned programs, never a prior PGDATA.
// This launcher owns each Java child and supervises only this invocation's cluster.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { setDefaultCACertificates } from 'node:tls';
import { once } from 'node:events';
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, readdirSync,
  realpathSync, statfsSync, writeFileSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, join, resolve, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const source = 'polyloquy_identity_lab', target = 'polyloquy_recovered_lab';
const databaseUser = 'polyloquy_identity';
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const digest = value => createHash('sha256').update(value).digest('hex');
const generated = ['build-system.properties', 'generated-bytecode.jar', 'quarkus-application.dat', 'transformed-bytecode.jar']
  .map(n => 'identity/keycloak-26.8.2/lib/quarkus/' + n);

function verifyRuntime(root) {
  assert.ok(process.platform === 'win32' && realpathSync.native(root) === root &&
    dirname(root) === resolve('docs/local') && /^keycloak-postgres-runtime-[a-f0-9-]{36}$/.test(basename(root)));
  const previous = json(join(root, 'process.json'));
  assert.ok(previous.finishedAt && previous.postgresStopped && previous.transport === 'https');
  const manifest = readFileSync(join(root, 'verified-runtime.json'));
  assert.ok(digest(manifest) === process.env.POLYLOQUY_RUNTIME_SHA256, 'Detached lab receipt required');
  const files = new Map(Object.entries(JSON.parse(manifest).files)), updated = {};
  function visit(path) {
    const info = lstatSync(path);
    assert.ok(!info.isSymbolicLink() && realpathSync.native(path) === path);
    if (info.isDirectory()) { for (const name of readdirSync(path)) visit(join(path, name)); return; }
    const key = relative(root, path).split(sep).join('/');
    assert.ok(info.isFile() && info.nlink === 1 && files.has(key));
    const sum = digest(readFileSync(path));
    if (generated.includes(key)) updated[key] = sum;
    else assert.ok(sum === files.get(key), 'Pinned vendor file mismatch');
    files.delete(key);
  }
  for (const name of ['java', 'identity', 'database']) visit(join(root, name));
  assert.ok(!files.size && generated.every(k => updated[k]));
  return digest(JSON.stringify(generated.map(k => [k, updated[k]])));
}

if (import.meta.main) {
  assert.equal(process.argv[2], '--measure');
  console.log(verifyRuntime(resolve(process.argv[3])));
}

export function recoveryCluster(root, credentials, report, check) {
  const build = verifyRuntime(root);
  check(build === process.env.POLYLOQUY_KEYCLOAK_BUILD_SHA256, 'Retain the local optimized Keycloak build digest separately');
  const bin = join(root, 'database/pgsql/bin');
  const home = join(root, 'identity/keycloak-26.8.2');
  const log = report.recoveryCluster = { build, starts: [], javaStops: [] };
  const folder = mkdtempSync(join(root, 'dr-'));
  log.folder = basename(folder);
  const data = join(folder, 'cluster');
  const system = join(process.env.SystemRoot, 'System32');
  const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: folder, TMP: folder,
    PATH: system, ComSpec: join(system, 'cmd.exe') };
  const password = json(join(root, 'postgres-credential.json')).password;
  const pgAdmin = join(root, 'postgres-admin-password.txt');
  const secret = readFileSync(pgAdmin, 'utf8').trim();
  check([password, secret, credentials.password].every(p => /^[0-9a-f]{64}$/.test(p)) &&
    credentials.username === 'polyloquy-local-test', 'Only synthetic lab credentials are accepted');
  const passfile = join(folder, 'pgpass');
  const executable = name => join(bin, name + '.exe');
  let started = false, java, exit, current;

  function control(action) {
    const flags = action === 'start' ? ['-l', join(folder, 'postgres.log'), '-w', '-t', '30'] :
      action === 'stop' ? ['-m', 'fast', '-w', '-t', '30'] : [];
    return spawnSync(executable('pg_ctl'), ['-D', data, ...flags, action],
      { env, windowsHide: true, timeout: 40000, stdio: 'ignore' }).status;
  }
  function sql(database, input) {
    check(['postgres', source, target].includes(database), 'Unknown fixture database');
    const result = spawnSync(executable('psql'), ['-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', '15432',
      '-d', database, '-U', 'polyloquy_lab_admin'], { windowsHide: true, encoding: 'utf8', timeout: 20000,
      env: { ...env, PGPASSWORD: secret, PGSSLMODE: 'disable', PGCONNECT_TIMEOUT: '5' }, input });
    check(result.status === 0, 'Isolated SQL failed');
    return result.stdout.trim();
  }
  async function startIdentity(database) {
    check([source, target].includes(database) && !java && started, 'Identity process ownership mismatch');
    const file = openSync(join(folder, 'java-' + log.starts.length + '.log'), 'wx');
    try {
      java = spawn(join(root, 'java/jdk-25.0.5+8/bin/java.exe'), [
        '-Xms32m', '-Xmx192m', '-XX:MaxMetaspaceSize=160m', '-XX:ReservedCodeCacheSize=32m', '-XX:ActiveProcessorCount=1',
        '-XX:+UseSerialGC', '-XX:TieredStopAtLevel=1', '-Xss512k', '-Djava.awt.headless=true', '-Duser.language=en',
        '-Duser.country=US', '-Djava.util.concurrent.ForkJoinPool.common.threadFactory=io.quarkus.bootstrap.forkjoin.QuarkusForkJoinWorkerThreadFactory',
        ...['util','util.concurrent','security','lang'].map(n => '--add-opens=java.base/java.' + n + '=ALL-UNNAMED'),
        '--enable-native-access=ALL-UNNAMED', '-Dkc.home.dir=' + home.replaceAll('\\','/'),
        '-Djboss.server.config.dir=' + join(home, 'conf'), '-Dkeycloak.theme.dir=' + join(home, 'themes'),
        '-Djava.util.logging.manager=org.jboss.logmanager.LogManager', '-Dpicocli.disable.closures=true',
        '-cp', join(home, 'lib/quarkus-run.jar'), 'io.quarkus.bootstrap.runner.QuarkusEntryPoint',
        'start', '--optimized', '--http-enabled=false', '--http-host=' + host, '--https-port=18181',
        '--hostname=https://127.0.0.1:18181', '--https-certificate-file=' + join(folder,'issuer.crt'),
        '--https-certificate-key-file=' + join(folder,'issuer.key'), '--cache=local',
      ], { windowsHide: true, cwd: folder, stdio: ['ignore', file, file], env: {
        ...env, KC_DB: 'postgres', KC_DB_URL: 'jdbc:postgresql://127.0.0.1:15432/' + database +
          '?ApplicationName=polyloquy-keycloak-lab&sslmode=disable', KC_DB_USERNAME: databaseUser, KC_DB_PASSWORD: password,
        KC_DB_POOL_INITIAL_SIZE: '1', KC_DB_POOL_MIN_SIZE: '1', KC_DB_POOL_MAX_SIZE: '3',
        ...(database === source ? { KC_BOOTSTRAP_ADMIN_USERNAME: credentials.username,
          KC_BOOTSTRAP_ADMIN_PASSWORD: credentials.password } : {}),
      } });
      exit = once(java, 'exit');
      exit.catch(() => {});
    } finally { closeSync(file); }
    current = database;
    log.starts.push({ database, pid: java.pid, bootstrapProvided: database === source });
    for (let i = 0; i < 180; i++) {
      check(java.pid && java.exitCode === null && java.signalCode === null, 'Owned Java process exited during startup');
      try {
        const reply = await fetch('https://127.0.0.1:18181/realms/master/.well-known/openid-configuration',
          { redirect: 'error', signal: AbortSignal.timeout(2000) });
        if (reply.ok && (await reply.json()).issuer === 'https://127.0.0.1:18181/realms/master') return;
      } catch (error) { if (error.cause?.code !== 'ECONNREFUSED') throw error; }
      await delay(500);
    }
    check(false, 'Issuer readiness timed out');
  }
  async function stopIdentity() {
    if (!java) return;
    if (java.exitCode === null && java.signalCode === null) java.kill('SIGKILL');
    const [code, signal] = await exit;
    log.javaStops.push({ code, signal, intentional: true });
    java = undefined;
    for (let i = 0; i < 30; i++) {
      if (sql(current, "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid();") === '0') return;
      await delay(200);
    }
    check(false, 'Provider connections not drained');
  }
  async function start() {
    for (const port of [18181,15432]) {
      const probe = createServer().listen(port, host);
      await once(probe, 'listening');
      await new Promise(ok => probe.close(ok));
    }
    const disk = statfsSync(folder);
    check(disk.bavail * disk.bsize >= 420 * 1024 ** 2, 'Insufficient disk before fresh lab');
    // The stopped fixture's one-day issuer certificate may already have expired.
    // This CLI owns a new temporary issuer. Trust only its certificate before
    // the first HTTPS request, without changing the Windows root store.
    const cert = join(folder, 'issuer.crt'), key = join(folder, 'issuer.key');
    const openssl = join(process.env.ProgramFiles, 'Git', 'mingw64', 'bin', 'openssl.exe');
    check(!existsSync(cert) && !existsSync(key), 'Refusing to replace lab TLS material');
    const result = spawnSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
      '-subj', '/CN=Disposable identity lab', '-addext', 'subjectAltName=IP:127.0.0.1',
      '-out', cert, '-keyout', key], { windowsHide: true, cwd: folder, stdio: 'ignore', timeout: 30000 });
    check(result.status === 0, 'Disposable issuer certificate generation failed');
    const pem = readFileSync(cert, 'utf8'), issued = new X509Certificate(pem);
    check(issued.checkIP(host) === host && issued.validFromDate <= new Date() && issued.validToDate > new Date(),
      'Invalid loopback issuer certificate');
    setDefaultCACertificates([pem]);
    log.issuerCertificateSha256 = digest(issued.raw);
    const init = spawnSync(executable('initdb'), ['-D', data, '--username=polyloquy_lab_admin', '--pwfile=' + pgAdmin,
      '--auth=scram-sha-256', '--encoding=UTF8', '--locale=C'], { env, windowsHide: true, timeout: 90000, stdio:'ignore' });
    check(init.status === 0, 'Fresh recovery cluster initialization failed');
    appendFileSync(join(data, 'postgresql.conf'), "\nlisten_addresses='127.0.0.1'\nport=15432\nmax_connections=12\nshared_buffers='16MB'\n" +
      "max_parallel_workers=0\nmax_worker_processes=2\nmax_locks_per_transaction=256\nssl=off\nlog_min_error_statement=fatal\n");
    writeFileSync(join(data, 'pg_hba.conf'), 'host ' + source + ',' + target + ' ' + databaseUser +
      ' 127.0.0.1/32 scram-sha-256\nhost all polyloquy_lab_admin 127.0.0.1/32 scram-sha-256\nhost all all 0.0.0.0/0 reject\nhost all all ::0/0 reject\n');
    writeFileSync(passfile, [source,target].map(name => [host,15432,name,databaseUser,password].join(':')).join('\n')+'\n', {flag:'wx'});
    started = true;
    check(control('start') === 0, 'Fresh recovery cluster startup failed');
    const pid = Number(readFileSync(join(data, 'postmaster.pid'), 'utf8').split('\n')[0]);
    check(Number.isSafeInteger(pid) && pid > 0 && resolve(sql('postgres','SHOW data_directory;')) === data, 'Owned PostgreSQL binding mismatch');
    log.postmaster = pid;
    sql('postgres', "CREATE ROLE polyloquy_identity LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '" + password + "';");
    for (const name of [source, target]) {
      sql('postgres', 'CREATE DATABASE ' + name + ' TEMPLATE template0 OWNER polyloquy_identity;\nREVOKE CONNECT ON DATABASE ' + name + ' FROM PUBLIC;');
      sql(name,'REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE, CREATE ON SCHEMA public TO polyloquy_identity;');
    }
    await startIdentity(source);
  }
  async function close() {
    try { await stopIdentity(); } finally {
      if (started) {
        if (existsSync(join(data,'postmaster.pid'))) {
          const lines = readFileSync(join(data,'postmaster.pid'),'utf8').split(/\r?\n/);
          check(resolve(lines[1]) === data && (!log.postmaster || Number(lines[0]) === log.postmaster), 'Refuse unrelated PostgreSQL shutdown');
          log.fastStop = control('stop');
          check(log.fastStop === 0, 'PostgreSQL stop failed');
        }
        log.finalStatus = control('status');
        check(log.finalStatus === 3, 'PostgreSQL shutdown unconfirmed');
      }
    }
  }
  return { start, close, startIdentity, stopIdentity, folder, source, target, sql, get current() { return current; },
    get running() { return !!java; }, config: { version: 1, bin, port: 15432, user: databaseUser, passfile } };
}
