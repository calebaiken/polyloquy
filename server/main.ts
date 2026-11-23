import { delimiter, resolve } from 'node:path';
import { once } from 'node:events';
import { createApp } from './app.js';

const port=Number(process.env.FORUM_PORT??4317);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('FORUM_PORT must be 1024-65535');
const mode=process.env.FORUM_AUTH_MODE??'local';if(!['local','oidc'].includes(mode))throw new Error('FORUM_AUTH_MODE must be local or oidc');
const oidc=mode==='oidc'?{issuer:process.env.FORUM_OIDC_ISSUER??'',audience:process.env.FORUM_OIDC_AUDIENCE??'',introspectionClientId:process.env.FORUM_OIDC_CLIENT_ID??'',introspectionSecret:process.env.FORUM_OIDC_CLIENT_SECRET??''}:undefined;
const dataDir = resolve(process.env.FORUM_DATA_DIR ?? 'data');
const approvedRoots = process.env.FORUM_APPROVED_PROJECT_ROOTS?.split(delimiter).map(s => s.trim()).filter(Boolean);
const allowedGitHubOwners = process.env.FORUM_ALLOWED_GITHUB_OWNERS?.split(',').map(s => s.trim()).filter(Boolean);
const projects = {
  ...(approvedRoots?.length ? { approvedRoots } : {}),
  ...(allowedGitHubOwners?.length ? { allowedGitHubOwners } : {}),
};
const shutdown = new AbortController();
const stopped = once(shutdown.signal, 'abort');
const stop = () => shutdown.abort();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
try {
  const { app, startRuntime } = await createApp({
    dbPath: resolve(dataDir, 'forum.sqlite'),
    workspaceRoot: resolve(dataDir, 'workspaces'),
    port, oidc, startScheduler: 'after-listen', projects,
  });
  try {
    if (!shutdown.signal.aborted) await app.listen({ host: '127.0.0.1', port });
    if (!shutdown.signal.aborted) {
      startRuntime();
      console.log(`Polyloquy: http://127.0.0.1:${port} (local only)`);
      await stopped;
    }
  } catch (error) {
    try {
      await app.close();
    } catch {
      console.error('Polyloquy startup cleanup was incomplete.');
    }
    throw error;
  }
  await app.close();
} finally {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
}
