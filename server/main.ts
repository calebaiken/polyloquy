import { resolve } from 'node:path';
import { createApp } from './app.js';

const port=Number(process.env.FORUM_PORT??4317);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('FORUM_PORT must be 1024-65535');
const mode=process.env.FORUM_AUTH_MODE??'local';if(!['local','oidc'].includes(mode))throw new Error('FORUM_AUTH_MODE must be local or oidc');
const oidc=mode==='oidc'?{issuer:process.env.FORUM_OIDC_ISSUER??'',audience:process.env.FORUM_OIDC_AUDIENCE??'',introspectionClientId:process.env.FORUM_OIDC_CLIENT_ID??'',introspectionSecret:process.env.FORUM_OIDC_CLIENT_SECRET??''}:undefined;
const {app}=await createApp({dbPath:resolve(process.env.FORUM_DATA_DIR??'data','forum.sqlite'),workspaceRoot:resolve(process.env.FORUM_DATA_DIR??'data','workspaces'),port,oidc});
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{void app.close();});
await app.listen({host:'127.0.0.1',port});
console.log(`Polyloquy: http://127.0.0.1:${port} (local only)`);
