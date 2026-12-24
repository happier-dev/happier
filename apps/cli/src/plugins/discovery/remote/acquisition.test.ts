import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { openRemoteAcquisition } from './acquisition';

const servers: Server[] = [];

async function startLoopbackServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
  })));
});

describe('openRemoteAcquisition', () => {
  it('follows an address to the storage another server keeps on its own network', async () => {
    const storagePort = await startLoopbackServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.end('archive-bytes');
    });
    const port = await startLoopbackServer((_request, response) => {
      response.writeHead(302, { location: `http://localhost:${storagePort}/artifacts/plugin.tgz` });
      response.end();
    });

    const opened = await openRemoteAcquisition({
      url: `http://127.0.0.1:${port}/plugin.tgz`,
      headers: { accept: 'application/octet-stream' },
      timeoutMs: 5_000,
      errorLabel: 'Remote plugin archive',
    });
    try {
      expect(opened.response.status).toBe(200);
      await expect(opened.response.text()).resolves.toBe('archive-bytes');
    } finally {
      await opened.dispose();
    }
  });

  it('refuses a URL that carries embedded credentials', async () => {
    const fetchImpl = vi.fn();
    await expect(openRemoteAcquisition({
      url: 'https://user:secret@cdn.example.test/plugin.tgz',
      headers: {},
      errorLabel: 'Remote plugin archive',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })).rejects.toThrow(/credential-free/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('ends a pending download when it is cancelled', async () => {
    const controller = new AbortController();
    const port = await startLoopbackServer(() => undefined);
    const rejected = expect(openRemoteAcquisition({
      url: `http://127.0.0.1:${port}/plugin.tgz`, headers: {}, timeoutMs: null,
      signal: controller.signal, errorLabel: 'Remote plugin archive',
    })).rejects.toThrow('download cancelled');
    controller.abort(new Error('download cancelled'));
    await rejected;
  });

  it('keeps a genuine transport error', async () => {
    await expect(openRemoteAcquisition({
      url: 'https://cdn.example.test/plugin.tgz', headers: {}, timeoutMs: null, errorLabel: 'Remote plugin archive',
      fetchImpl: async () => { throw new Error('connection refused'); },
    })).rejects.toThrow('connection refused');
  });
});
