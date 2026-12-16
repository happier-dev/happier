import { once } from 'node:events';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveStackEnvPath } from '../paths/paths.mjs';
import { readActiveStackRuntimeStateFile, recordStackRuntimeUpdate } from '../stack/runtime_state.mjs';

function controlUnavailable() {
  return Object.assign(new Error('[expo] this dev supervisor has no live Expo placement control'),
    { code: 'EEXPOCONTROLUNAVAILABLE' });
}

export async function publishExpoPlacementControl({ runtimeStatePath, apply }) {
  // mkdtemp makes the transport private to this local user without publishing
  // a credential. The short temporary path also fits Unix socket addresses.
  const directory = await mkdtemp(join(tmpdir(), 'hstack-expo-'));
  const socketPath = join(directory, 'control');
  const server = createServer(async (req, res) => {
    res.setHeader('connection', 'close');
    try {
      if (req.method !== 'POST') { res.writeHead(405).end(); return; }
      const params = new URL(req.url, 'http://localhost').searchParams;
      const result = await apply({
        action: params.get('action'), from: params.get('from'), revision: params.get('revision'),
      });
      res.end(JSON.stringify({ result }));
    } catch (error) {
      res.writeHead(409).end(JSON.stringify({ code: error.code, error: error.message }));
    }
  });
  const close = async () => {
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rmdir(directory);
  };
  try {
    server.listen(socketPath);
    await once(server, 'listening');
    await recordStackRuntimeUpdate(runtimeStatePath, { expoControlSocket: socketPath });
  } catch (error) {
    await close().catch(cleanup => console.error(cleanup.message));
    throw error;
  }
  return { close };
}

export async function requestExpoPlacement({ stackName, action, from, revision, env = process.env }) {
  const { baseDir } = resolveStackEnvPath(stackName, env);
  const state = await readActiveStackRuntimeStateFile(join(baseDir, 'stack.runtime.json'), { stackName });
  if (!state?.expoControlSocket || state.script !== 'dev.mjs') throw controlUnavailable();
  const query = new URLSearchParams({ action, from: from ?? '', revision: revision ?? '' });
  return await new Promise((resolve, reject) => {
    const req = request({ socketPath: state.expoControlSocket, method: 'POST', path: `/?${query}` }, async response => {
      try {
        let body = '';
        for await (const chunk of response) body += chunk;
        const result = JSON.parse(body);
        if (response.statusCode !== 200) throw Object.assign(new Error(result.error), { code: result.code });
        resolve(result.result);
      } catch (error) { reject(error); }
    });
    req.once('error', error => reject(['ENOENT', 'ECONNREFUSED', 'ECONNRESET'].includes(error.code) ? controlUnavailable() : error));
    req.end();
  });
}
