import { createServer } from 'node:http';
import { createConnection, createServer as createTcpServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';

import { startInterruptibleTcpProxy } from './interruptibleTcpProxy';

it('interrupts the viewer endpoint while the publisher remains reachable, then resumes forwarding', async () => {
  const upstream = createServer((_request, response) => response.end('real upstream'));
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Upstream did not bind');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const proxy = await startInterruptibleTcpProxy(baseUrl);
  try {
    expect(await (await fetch(proxy.baseUrl)).text()).toBe('real upstream');
    proxy.interrupt();
    await expect(fetch(proxy.baseUrl)).rejects.toThrow();
    expect(await (await fetch(baseUrl)).text()).toBe('real upstream');
    proxy.resume();
    expect(await (await fetch(proxy.baseUrl)).text()).toBe('real upstream');
  } finally {
    await proxy.close();
    upstream.closeAllConnections();
    await new Promise<void>((resolve, reject) => upstream.close((error) => error ? reject(error) : resolve()));
  }
});

async function withTcpUpstream(
  options: { latencyMs?: number },
  run: (proxy: Awaited<ReturnType<typeof startInterruptibleTcpProxy>>, upstream: URL, accepted: Socket[]) => Promise<void>,
) {
  const accepted: Socket[] = [];
  const server = createTcpServer(socket => {
    accepted.push(socket);
    socket.pipe(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Upstream did not bind');
  const upstream = new URL(`http://127.0.0.1:${address.port}`);
  const proxy = await startInterruptibleTcpProxy(upstream.href, options);
  try {
    await run(proxy, upstream, accepted);
  } finally {
    await proxy.close();
    for (const socket of accepted) socket.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

async function dial(endpoint: string) {
  const socket = createConnection(Number(new URL(endpoint).port), '127.0.0.1');
  await once(socket, 'connect');
  return socket;
}

async function echo(socket: Socket, text: string) {
  const chunks: Buffer[] = [];
  let length = 0;
  const reply = new Promise<string>(resolve => {
    function receive(chunk: Buffer) {
      chunks.push(chunk);
      length += chunk.length;
      if (length < Buffer.byteLength(text)) return;
      socket.off('data', receive);
      resolve(Buffer.concat(chunks).toString());
    }
    socket.on('data', receive);
  });
  socket.write(text);
  return await reply;
}

it('keeps a warm incumbent silently half-open and allows a replacement on the same endpoint', async () => {
  await withTcpUpstream({}, async (proxy, upstream, accepted) => {
    const incumbent = await dial(proxy.baseUrl);
    expect(await echo(incumbent, 'before background')).toBe('before background');

    let activity = 0;
    for (const event of ['end', 'close', 'data', 'error']) incumbent.on(event, () => activity++);
    const upstreamClosed = once(accepted[0], 'close');
    expect(proxy.blackhole()).toBe(1);
    expect(proxy.blackhole()).toBe(0);
    await upstreamClosed;
    const publisher = await dial(upstream.href);
    expect(await echo(publisher, 'while backgrounded')).toBe('while backgrounded');
    publisher.destroy();

    incumbent.write('foreground probe');
    const replacement = await dial(proxy.baseUrl);
    expect(await echo(replacement, 'after foreground')).toBe('after foreground');
    await delay(30);
    expect(activity).toBe(0);
    expect(incumbent.destroyed).toBe(false);
    incumbent.destroy();
    replacement.destroy();
  });
});

it('delays both directions and forwards bytes in order before FIN', async () => {
  const latencyMs = 35;
  await withTcpUpstream({ latencyMs }, async proxy => {
    const client = await dial(proxy.baseUrl);
    const started = performance.now();
    const chunks: Buffer[] = [];
    client.on('data', chunk => chunks.push(chunk));
    const ended = once(client, 'end');
    client.write('first');
    await delay(5);
    expect(chunks).toHaveLength(0);
    client.end('second');
    await ended;
    expect(Buffer.concat(chunks).toString()).toBe('firstsecond');
    expect(performance.now() - started).toBeGreaterThanOrEqual(2 * latencyMs - 3);
  });
});
