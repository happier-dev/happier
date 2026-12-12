import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';

import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';

import { createDirectHttpAgents, getHttpsProxyAgent } from './agents';

describe('direct HTTP agent idle lifetime', () => {
  it('retires a free socket before the server idle close and succeeds on a fresh connection', async () => {
    const serverKeepAliveTimeoutMs = 1_000;
    const retireBufferMs = 250;
    let connections = 0;
    let serverIdleExpirations = 0;
    const server = createServer((_request, response) => {
      // Exercise the client-owned bound even if an intermediary omits the
      // server's Keep-Alive timeout hint.
      response.setHeader('Keep-Alive', 'max=1000');
      response.end('ok');
    });
    server.keepAliveTimeout = serverKeepAliveTimeoutMs;
    server.on('connection', (socket) => {
      connections += 1;
      socket.on('timeout', () => { serverIdleExpirations += 1; });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Expected an IP test server address');

    const agents = createDirectHttpAgents({ serverKeepAliveTimeoutMs, retireBufferMs });
    let freeSocket: Socket | undefined;
    agents.httpAgent.once('free', (socket: Socket) => { freeSocket = socket; });
    const url = `http://127.0.0.1:${address.port}/idle-race`;
    try {
      await expect(axios.get(url, { proxy: false, httpAgent: agents.httpAgent, adapter: 'http' }))
        .resolves.toMatchObject({ status: 200 });
      await expect(axios.get(url, { proxy: false, httpAgent: agents.httpAgent, adapter: 'http' }))
        .resolves.toMatchObject({ status: 200 });
      expect(connections).toBe(1);
      if (!freeSocket) throw new Error('Expected a reusable client socket');
      let clientIdleExpired = false;
      freeSocket.once('timeout', () => { clientIdleExpired = true; });
      await once(freeSocket, 'close');
      expect(clientIdleExpired).toBe(true);
      expect(serverIdleExpirations).toBe(0);
      await expect(axios.get(url, { proxy: false, httpAgent: agents.httpAgent, adapter: 'http' }))
        .resolves.toMatchObject({ status: 200 });
      expect(connections).toBe(2);
    } finally {
      agents.httpAgent.destroy();
      agents.httpsAgent.destroy();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});

it('keeps proxy credentials out of the agent construction diagnostics', () => {
  const require = createRequire(import.meta.url);
  const requireFromAgent = createRequire(require.resolve('https-proxy-agent'));
  const debug: { enable(namespaces: string): void; disable(): string } = requireFromAgent('debug');
  const previousNamespaces = debug.disable();
  debug.enable('https-proxy-agent');
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

  try {
    getHttpsProxyAgent('http://:test-proxy-password@proxy.local:3128');
    const output = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');

    expect(output).toContain('proxy.local:3128');
    expect(output).not.toContain('test-proxy-password');
  } finally {
    stderr.mockRestore();
    debug.enable(previousNamespaces);
  }
});
