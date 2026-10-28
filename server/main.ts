import { resolve } from 'node:path';
import { createApp } from './app.js';

const port=Number(process.env.FORUM_PORT??4317);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('FORUM_PORT must be 1024-65535');
const {app}=await createApp({dbPath:resolve(process.env.FORUM_DATA_DIR??'data','forum.sqlite'),workspaceRoot:resolve(process.env.FORUM_DATA_DIR??'data','workspaces'),port});
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{void app.close();});
await app.listen({host:'127.0.0.1',port});
console.log(`Forum harness: http://127.0.0.1:${port} (local only)`);
