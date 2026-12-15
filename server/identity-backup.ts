// Local, stopped-service recovery only. Never invoked by an HTTP request.
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { AgencyIdentity } from './security.js';

const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const schema = z.strictObject({
  version: z.literal(1), action: z.enum(['capture', 'restore-to-empty']),
  bin: z.string(), port: z.number().int().min(1).max(65535),
  database: identifier, user: identifier, passfile: z.string(),
  issuer: z.string().max(1024), subject: z.uuid(),
});
type Config = z.infer<typeof schema>;
const refused = () => Error('Identity database precondition or PostgreSQL operation failed');

function local(path: string, directory = false) {
  if (!isAbsolute(path) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(path)) ||
      relative(resolve(path), realpathSync.native(path)) !== '') throw refused();
  const stat = lstatSync(path);
  if (directory ? !stat.isDirectory() : !stat.isFile()) throw refused();
  return stat;
}

export function identityConfig(path: string, action: Config['action'], agencyDirectory: string) {
  if (local(path).size > 16384) throw refused();
  const config = schema.parse(JSON.parse(readFileSync(path, 'utf8')));
  const url = new URL(config.issuer);
  if (config.action !== action || url.protocol !== 'https:' || url.username || url.password ||
      config.issuer !== url.origin + url.pathname || !/^\/realms\/[a-zA-Z0-9_-]{1,80}$/.test(url.pathname) ||
      url.pathname.toLowerCase() === '/realms/master' || ['postgres', 'template0', 'template1'].includes(config.database)) throw refused();
  local(config.bin, true);
  const file = local(config.passfile);
  if (!file.size || file.nlink !== 1 || file.size > 65536 ||
      (process.platform !== 'win32' && (file.mode & 0o077) !== 0)) throw refused();
  for (const value of [path, config.bin, config.passfile]) {
    const part = relative(agencyDirectory, value);
    if (!isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)) throw refused();
  }
  return config;
}

// Explicit absolute executables, no shell, no connection strings, no inherited
// service/role overrides. A private libpq password file stays outside the archive.
function run(c: Config, program: 'psql' | 'pg_dump' | 'pg_restore', args: string[], predicate?: string) {
  const executable = join(c.bin, program + (process.platform === 'win32' ? '.exe' : ''));
  local(executable);
  const env: NodeJS.ProcessEnv = { PGHOST: '127.0.0.1', PGPORT: String(c.port), PGUSER: c.user,
    PGDATABASE: c.database, PGPASSFILE: c.passfile, PGCONNECT_TIMEOUT: '5', PGAPPNAME: 'polyloquy-identity-backup',
    PGGSSENCMODE: 'disable', PGSSLMODE: 'disable', PGCLIENTENCODING: 'UTF8',
    PGOPTIONS: '-c search_path=pg_catalog -c lock_timeout=10000' };
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[key]) env[key] = process.env[key];
  const query = program === 'psql';
  const result = spawnSync(executable, ['--no-password', ...args], {
    windowsHide: true, env, stdio: [query ? 'pipe' : 'ignore', query ? 'pipe' : 'ignore', 'ignore'],
    input: query ? 'SELECT (' + predicate + ');\n' : undefined,
    timeout: query ? 30000 : 1800000, maxBuffer: 16384, encoding: 'utf8',
  });
  if (result.error || result.status !== 0) throw refused();
  return query ? result.stdout.trim() : '';
}

function requireTrue(c: Config, predicate: string) {
  if (run(c, 'psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1'], predicate) !== 't') throw refused();
}

function offline(c: Config, binding: AgencyIdentity, empty: boolean) {
  if (c.issuer !== binding.issuer || c.subject !== binding.subject) throw refused();
  // Identifiers, UUID and realm are restricted to literal-safe alphabets by identityConfig.
  requireTrue(c, `current_database()='${c.database}' AND current_user='${c.user}' AND session_user=current_user
    AND inet_server_addr()='127.0.0.1'::inet AND inet_server_port()=${c.port}
    AND current_setting('server_version_num')::int BETWEEN 180000 AND 189999
    AND EXISTS (SELECT 1 FROM pg_roles r JOIN pg_database d ON r.oid=d.datdba
      WHERE r.rolname=current_user AND d.datname=current_database()
      AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid))
    AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid())
    AND NOT EXISTS (SELECT FROM pg_prepared_xacts WHERE database=current_database())`);
  if (empty) {
    requireTrue(c, `NOT EXISTS (SELECT FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname !~ '^pg_')
      AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
      AND NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace)
      AND NOT EXISTS (SELECT FROM pg_type WHERE typnamespace='public'::regnamespace)
      AND NOT EXISTS (SELECT FROM pg_extension WHERE extname<>'plpgsql')
      AND NOT EXISTS (SELECT FROM pg_largeobject_metadata)`);
  } else {
    requireTrue(c, `EXISTS (SELECT FROM public.realm r JOIN public.user_entity u ON u.realm_id=r.id
      WHERE r.name='${new URL(c.issuer).pathname.slice(8)}' AND r.enabled AND u.id='${c.subject}' AND u.enabled
      AND EXISTS (SELECT FROM public.credential k WHERE k.user_id=u.id AND k.type='otp')
      AND EXISTS (SELECT FROM public.client a WHERE a.realm_id=r.id AND a.client_id='polyloquy-api' AND a.enabled))`);
  }
}

export function captureIdentity(c: Config, binding: AgencyIdentity, path: string) {
  if (c.action !== 'capture') throw refused();
  offline(c, binding, false);
  run(c, 'pg_dump', ['--format=custom', '--no-privileges', '--no-tablespaces', '--no-subscriptions',
    '--no-publications', '--no-security-labels', '--file', path]);
  if (!lstatSync(path).size) throw refused();
  offline(c, binding, false);
}

export function restoreIdentity(c: Config, binding: AgencyIdentity, path: string) {
  if (c.action !== 'restore-to-empty') throw refused();
  offline(c, binding, true);
  run(c, 'pg_restore', ['--dbname', c.database, '--format=custom', '--exit-on-error', '--single-transaction',
    '--no-owner', '--no-privileges', '--no-tablespaces', '--no-subscriptions', '--no-publications', '--no-security-labels', path]);
  offline(c, binding, false);
}
