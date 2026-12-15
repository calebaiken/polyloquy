// Run from a built checkout. Measures Engine.recover(), excluding startup, I/O
// and calls to providers. Uses the same in-memory history for each sample.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { Engine } from '../dist/server/orchestration.js';
import { Registry } from '../dist/server/registry.js';
import { Store } from '../dist/server/storage.js';
import { ToolBroker } from '../dist/server/tools.js';

const count = 2500;
const store = new Store(':memory:');
try {
  const engine = new Engine(store, new Registry(store), new ToolBroker(store, tmpdir()));
  store.tx(() => {
    for (let index = 0; index < count; index++) {
      const id = 'r' + index;
      const state = ['blocked', 'cancelled', 'failed'][index % 3];
      store.put('runs', { id, state, context: 'x'.repeat(1280) });
      store.put('jobs', {
        id: 'j' + index, runId: id, state: 'cancelled', attempts: 0, instruction: 'x'.repeat(240),
      });
      store.put('approvals', { id: 'a' + index, runId: id, state: 'denied', result: 'No action' });
    }
  });
  const prepare = store.db.prepare.bind(store.db);
  let preparedStatements = 0;
  store.db.prepare = sql => {
    preparedStatements++;
    return prepare(sql);
  };
  function measure() {
    preparedStatements = 0;
    const start = performance.now();
    engine.recover();
    const ms = performance.now() - start;
    const result = { ms: Number(ms.toFixed(2)), preparedStatements };
    assert.equal(store.cursor(), 0, 'Settled history should produce no events');
    return result;
  }
  const warmup = measure();
  const samples = Array.from({ length: 5 }, measure);
  const medianMs = samples.map(sample => sample.ms).sort((a, b) => a - b)[2];
  console.log(JSON.stringify({ node: process.version, count, medianMs, warmup, samples }));
} finally {
  store.close();
}
