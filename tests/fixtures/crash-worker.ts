import { randomUUID } from 'node:crypto';
import { writeSync } from 'node:fs';
import { Store } from '../../server/storage.js';
import { Registry } from '../../server/registry.js';
import { Engine } from '../../server/orchestration.js';
import { ToolBroker } from '../../server/tools.js';
import type { Room, Thread } from '../../shared/types.js';

const [dbPath,toolRoot]=process.argv.slice(2);if(!dbPath||!toolRoot)throw new Error('Fixture paths required');
const store=new Store(dbPath);const registry=new Registry(store);
const model=registry.get('mock-alpha');model.pricing={inputPerMillion:1,outputPerMillion:1};registry.save(model);
const room:Room={id:randomUUID(),name:'Owned crash fixture',context:'Immutable crash context',createdAt:new Date().toISOString()};store.put('rooms',room);
const thread:Thread={id:randomUUID(),roomId:room.id,title:'Crash recovery',createdAt:room.createdAt};store.put('threads',thread);
const duringTools = process.argv[4] === 'first-approval';
const broker = new ToolBroker(store, toolRoot);
const engine = new Engine(store, registry, broker, () => ({
  id: 'mock',
  async invoke(request) {
    request.onDelta('Durable partial output before forced fixture exit.');
    if (!duringTools) return new Promise<never>(() => {});
    return {
      text: 'Durable partial output before forced fixture exit. Finished planning two actions.',
      usage: { inputTokens: 100, outputTokens: 20 },
      toolCalls: ['first', 'second'].map(id => ({
        id, name: 'artifact.create', arguments: { name: id, content: 'Test only' },
      })),
    };
  },
}));
engine.start();
const run = engine.create(thread.id, {
  prompt: 'Exercise real process crash recovery without remote inference.', mode: 'manual',
  participants: [{ modelId: model.id, label: 'Crash worker', role: 'bounded test worker' }],
  limits: { budgetUsd: 10 }, requestKey: randomUUID(),
}, false);
function ready() {
  writeSync(1, JSON.stringify({runId:run.id,roomId:room.id,threadId:thread.id}) + '\n');
}
if (duringTools) {
  const request = broker.request.bind(broker);
  broker.request = (...args) => {
    const approval = request(...args);
    // Suspend inside result publication, before the job can record its mapping.
    ready();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15000);
    throw new Error('Parent did not stop the owned fixture at ' + approval.id);
  };
}
engine.tick();
if (!duringTools) ready();
// Only the test parent owns and terminates this fixture. Do not install graceful-stop hooks.
setInterval(()=>{},1000);
