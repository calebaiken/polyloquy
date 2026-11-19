// The Dart regression controls private stdin/stdout pipes. The signed bearer
// and one-use invitation are test inputs and never appear in diagnostics.
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {enrollmentHttpFixture} from '../../../../tests/enrollment-http.fixture.ts';
import {readEnrollment} from '../../../../server/enrollment-state.ts';
import {exportNativeSetup} from '../../../../scripts/export-native-setup.mjs';

async function run() {
  if (process.stdin.isTTY || process.stdout.isTTY) throw Error('Pipes required');
  const input = createInterface({input: process.stdin, terminal: false});
  const commands = input[Symbol.asyncIterator]();
  let fixture;
  async function command(expected) {
    const item = await commands.next();
    if (item.done || item.value !== expected) throw Error('Unexpected fixture command');
  }
  try {
    await command('prepare');
    fixture = await enrollmentHttpFixture();
    const {api, dbPath} = fixture;
    const routes = [];
    api.app.addHook('onResponse', (request, reply, done) => {
      routes.push([request.method, request.routeOptions.url, reply.statusCode]);
      done();
    });
    const origin = await api.app.listen({host: '127.0.0.1', port: 0});
    const owner = await fixture.token();
    async function post(path, body) {
      const response = await fetch(new URL(path, origin), {
        method: 'POST',
        redirect: 'error',
        headers: {...fixture.headers(owner), 'content-type': 'application/json'},
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      if (response.status !== 200) throw Error('Owner request failed');
      return response.json();
    }
    const ready = await post('/api/enrollments', {
      requestKey: randomUUID(), label: 'Dart enrollment fixture',
      platform: 'windows', redirectUri: 'http://127.0.0.1:49199/callback',
    });
    if (ready.state !== 'ready') throw Error('Enrollment was not ready');
    const setup = exportNativeSetup(dbPath, {origin, enrollmentId: ready.id}, {testLoopback: true});
    const invitation = await post('/api/enrollments/' + ready.id + '/delivery', {});
    const access = await fixture.token({azp: setup.clientId});
    const db = api.store.db;
    const grants = () => Number(db.prepare('SELECT COUNT(*) AS n FROM security_devices').get().n);
    const before = grants();
    process.stdout.write(JSON.stringify({setup, access, enrollmentId: invitation.enrollmentId, ticket: invitation.ticket}) + '\n');

    await command('inspect');
    const record = readEnrollment(api.store, ready.id);
    const grant = db.prepare('SELECT id, data FROM security_devices WHERE client_id=?').get(setup.clientId);
    const events = db.prepare('SELECT type, data FROM events').all();
    const serialized = JSON.stringify(events);
    const consumed = events.filter(row => row.type === 'security.enrollment_consumed' &&
      JSON.parse(row.data).enrollmentId === ready.id);
    const observed = {
      state: record.state, claimAttempts: record.claimAttempts, consumedEvents: consumed.length,
      initialGrants: before, addedGrants: grants() - before,
      activeDeviceMatches: grant?.id === record.deviceId && JSON.parse(grant.data).state === 'active',
      ticketHashRemoved: !Object.hasOwn(record, 'secretHash'),
      auditRedacted: [owner, access, invitation.ticket].every(secret => !serialized.includes(secret)),
      profileCreates: fixture.creates, profileReads: fixture.reads, routes,
    };
    process.stdout.write(JSON.stringify(observed) + '\n');
  } finally {
    input.close();
    process.stdin.destroy();
    await fixture?.close();
  }
}

try {
  await run();
} catch {
  process.stderr.write('The synthetic enrollment fixture did not complete.\n');
  process.exitCode = 1;
}
