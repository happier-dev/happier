import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server as SocketServer } from 'socket.io';
import { expect, it } from 'vitest';

import { saveHttpHomeIdentityId } from '@/persistence';
import { startDaemonAwayFromSavedHttpHome } from '@/daemon/testkit/savedHttpHomeDaemon.composed.testkit';

it('keeps local control working and sends no sign-in while another Home answers at the saved address', async () => {
  const token = [{ alg: 'none' }, { sub: 'made-up', session: 'made-up' }]
    .map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.') + `.${randomUUID()}`;
  const paths = new Set<string>();
  let credentials = 0;
  const record = (value: unknown) => { if (JSON.stringify(value).includes(token)) credentials += 1; };
  // The other Home accepts everything, so a request that carried the sign-in would continue to the next one.
  const other = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(request.url?.startsWith('/v1/features')
      ? JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_other' } } }) : '{}');
  });
  const io = new SocketServer(other, { path: '/v1/updates' });
  io.use((socket, next) => { record([socket.handshake.auth, socket.handshake.query, socket.handshake.headers]); next(); });
  const observe = (request: IncomingMessage) => {
    paths.add(request.url?.split('?')[0] ?? '');
    record([request.url, request.headers]);
    if (request.url?.startsWith('/v1/updates')) return;
    let body = '';
    request.on('data', chunk => { body += String(chunk); }).on('end', () => record(body));
  };
  other.prependListener('request', observe);
  other.prependListener('upgrade', observe);
  await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve));
  const serverUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  let daemon: Awaited<ReturnType<typeof startDaemonAwayFromSavedHttpHome>> | undefined;
  try {
    daemon = await startDaemonAwayFromSavedHttpHome({ serverUrl, token,
      saveHome: serverId => saveHttpHomeIdentityId({ serverId, serverUrl, homeServerIdentityId: 'srv_saved' }) });
    expect(await daemon.list()).toMatchObject({ children: [] });
    const started = await daemon.startSession();
    // A new Session is created by its Home, so this one is refused locally.
    expect(started).not.toMatchObject({ success: true });
    expect(started.errorCode).not.toBe('INVALID_REQUEST');
    expect((await daemon.readState())?.homeRoute).toEqual({ carrier: null, waitingReason: 'home_identity_mismatch' });
    expect(credentials).toBe(0);
    expect([...paths]).toEqual(['/v1/features']);
  } finally {
    await daemon?.stop();
    io.disconnectSockets(true);
    await new Promise<void>(resolve => { other.close(() => resolve()); other.closeAllConnections(); });
  }
}, 300_000);
