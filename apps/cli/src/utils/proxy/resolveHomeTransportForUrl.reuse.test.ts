import { once } from 'node:events';
import { createServer, Server, type IncomingMessage } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { expect, it } from 'vitest';

import { createHomeCarrierOrigin } from '@/daemon/peer/iroh/homeCarrierOrigin';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import {
  closeIdleHomeConnections, fetchHomeConnectionObservation, fetchWithConfiguredHomeTransport, resolveHomeTransportForUrl,
} from './resolveHomeTransportForUrl';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function createConnectProxy() {
  const server = createServer((_request, response) => response.writeHead(502).end());
  const sockets = new Set<Socket>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('connect', (request, downstream, head) => {
    const destination = new URL(`http://${request.url}`);
    if (destination.hostname !== '127.0.0.1') { downstream.destroy(); return; }
    const upstream = connect(Number(destination.port), destination.hostname);
    downstream.on('error', () => upstream.destroy());
    downstream.on('close', () => upstream.destroy());
    upstream.on('error', () => downstream.destroy());
    upstream.on('close', () => downstream.destroy());
    upstream.once('connect', () => {
      downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(downstream).pipe(upstream);
    });
  });
  return {
    server,
    async close() {
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}

async function expectHome(origin: string, marker: string, fetcher = fetchWithConfiguredHomeTransport) {
  const response = await fetcher(origin);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(marker);
}

it.each(['plain', 'NO_PROXY', 'CONNECT', 'carrier'] as const)('pools sequential %s requests and keeps explicit observations fresh', async route => {
  const env = createEnvKeyScope(['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'ALL_PROXY', 'all_proxy']);
  const proxy = createConnectProxy();
  const replacementProxy = route === 'CONNECT' ? createConnectProxy() : undefined;
  const counts = new Map<number, number>();
  const count = (origin: string) => counts.get(Number(new URL(origin).port)) ?? 0;
  // The carrier owns its listener. Observe its actual accepted sockets at the HTTP server boundary.
  const emit = Server.prototype.emit;
  Server.prototype.emit = function(event: string, ...args: unknown[]) {
    if (event === 'connection') {
      const { localPort } = args[0] as Socket;
      if (localPort !== undefined) counts.set(localPort, (counts.get(localPort) ?? 0) + 1);
    }
    return Reflect.apply(emit, this, [event, ...args]);
  };
  const home = createServer((_request, response) => response.end('first'));
  const replacement = createServer((_request: IncomingMessage, response) => response.end('replacement'));
  let carrier: Awaited<ReturnType<typeof createHomeCarrierOrigin>> | undefined;
  try {
    env.patch({ HTTP_PROXY: undefined, http_proxy: undefined, HTTPS_PROXY: undefined, https_proxy: undefined,
      NO_PROXY: undefined, no_proxy: undefined, ALL_PROXY: undefined, all_proxy: undefined });
    const [homeOrigin, proxyOrigin] = await Promise.all([listen(home), listen(proxy.server)]);
    if (route === 'carrier') carrier = await createHomeCarrierOrigin(homeOrigin);
    const origin = carrier?.origin ?? homeOrigin;
    if (route !== 'plain') env.patch({ HTTP_PROXY: proxyOrigin });
    if (route === 'NO_PROXY') env.patch({ NO_PROXY: new URL(homeOrigin).host });

    for (let i = 0; i < 2; i++) await expectHome(origin, 'first');
    const afterTwo = count(origin);
    for (let i = 2; i < 20; i++) await expectHome(origin, 'first');
    expect(afterTwo).toBeGreaterThan(0);
    expect(count(origin)).toBe(afterTwo);
    expect(count(proxyOrigin)).toBe(route === 'CONNECT' ? afterTwo : 0);

    await expectHome(origin, 'first', fetchHomeConnectionObservation);
    expect(count(origin)).toBe(afterTwo + 1);

    if (route === 'NO_PROXY' || route === 'CONNECT') {
      closeIdleHomeConnections(origin);
      const response = await fetchWithConfiguredHomeTransport(origin, { method: 'POST', body: 'after wake' });
      expect(await response.text()).toBe('first');
      expect(count(origin)).toBe(afterTwo + 2);
    }

    if (carrier) {
      carrier.setVerifiedUpstream(await listen(replacement));
      await expectHome(origin, 'replacement');
      expect(count(origin)).toBe(afterTwo + 2);
    }
    if (replacementProxy) {
      const newProxyOrigin = await listen(replacementProxy.server);
      env.patch({ HTTP_PROXY: newProxyOrigin });
      await expectHome(origin, 'first');
      expect(count(newProxyOrigin)).toBe(1);

      env.patch({ HTTP_PROXY: proxyOrigin });
      const previous = count(proxyOrigin);
      await expectHome(origin, 'first');
      expect(count(proxyOrigin)).toBe(previous + 1);
    }
  } finally {
    Server.prototype.emit = emit;
    env.restore();
    await carrier?.release();
    await Promise.all([proxy.close(), replacementProxy?.close(), ...[home, replacement]
      .filter(server => server.listening)
      .map(server => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }))]);
  }
});

it('finishes the first POST when its route retires while the dispatcher is starting', async () => {
  const bodies: string[] = [];
  const home = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    bodies.push(Buffer.concat(chunks).toString());
    response.end('accepted');
  });
  const origin = await listen(home);
  const transport = resolveHomeTransportForUrl({ targetUrl: origin, env: {}, resolution: { mode: 'bypass' } });
  try {
    const response = transport.fetch(origin, { method: 'POST', body: 'first request' }).then(result => result.text());
    // Retirement and the first request are both waiting for the real dispatcher.
    const [answer] = await Promise.all([response, transport.close()]);
    expect(answer).toBe('accepted');
    expect(bodies).toEqual(['first request']);
  } finally {
    await new Promise<void>(resolve => { home.close(() => resolve()); home.closeAllConnections(); });
  }
});
