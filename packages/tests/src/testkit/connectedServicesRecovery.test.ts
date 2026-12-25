import { createServer } from 'node:http';
import { connect, type Socket } from 'node:net';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { withTimeoutMs } from './timing/withTimeout';
import {
  isRuntimeAuthRecoveryAwaitingProviderOutcomeProof,
  startConnectedServiceRecoveryProxy,
} from './connectedServicesRecovery';

function listen(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
}

function closeServer(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

describe('startConnectedServiceRecoveryProxy', () => {
  it('forwards a compressed answer as one well-formed response', async () => {
    const body = JSON.stringify({ groups: 'x'.repeat(4_000) });
    const target = createServer((_req, res) => {
      const bytes = gzipSync(body);
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': bytes.length });
      res.end(bytes);
    });
    await listen(target);
    const address = target.address();
    if (!address || typeof address !== 'object') throw new Error('target server did not bind');
    const proxy = await startConnectedServiceRecoveryProxy({
      targetBaseUrl: `http://127.0.0.1:${address.port}`, serviceId: 'openai-codex', groupId: 'group',
    });
    try {
      const response = await fetch(`${proxy.baseUrl}/v2/account/settings`);
      expect(await response.text()).toBe(body);
    } finally {
      await proxy.stop();
      await closeServer(target);
    }
  });

  it('stops and closes both sides of upgraded proxy sockets', async () => {
    const targetSockets = new Set<Socket>();
    const target = createServer((_req, res) => {
      res.end('ok');
    });
    target.on('connection', (socket) => {
      targetSockets.add(socket);
      socket.once('close', () => targetSockets.delete(socket));
    });
    target.on('upgrade', (_req, socket) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
      socket.resume();
      const ping = setInterval(() => {
        if (!socket.destroyed) socket.write('ping');
      }, 25);
      socket.once('close', () => clearInterval(ping));
      socket.once('error', () => clearInterval(ping));
    });
    await listen(target);
    const targetAddress = target.address();
    if (!targetAddress || typeof targetAddress !== 'object') throw new Error('target server did not bind');

    const proxy = await startConnectedServiceRecoveryProxy({
      targetBaseUrl: `http://127.0.0.1:${targetAddress.port}`,
      serviceId: 'openai-codex',
      groupId: 'group',
    });
    const proxyUrl = new URL(proxy.baseUrl);
    const socket = connect(Number(proxyUrl.port), proxyUrl.hostname);
    let stopPromise: Promise<void> | null = null;

    try {
      await once(socket, 'connect');
      socket.write(
        [
          'GET /socket HTTP/1.1',
          `Host: ${proxyUrl.host}`,
          'Connection: Upgrade',
          'Upgrade: websocket',
          '',
          '',
        ].join('\r\n'),
      );
      await once(socket, 'data');
      expect(targetSockets.size).toBeGreaterThan(0);

      stopPromise = proxy.stop();
      await expect(withTimeoutMs({
        promise: stopPromise,
        timeoutMs: 1_000,
        label: 'connected service recovery proxy stop',
      })).resolves.toBeUndefined();
      await expect(withTimeoutMs({
        promise: new Promise<void>((resolve) => {
          const check = () => {
            if (targetSockets.size === 0) {
              resolve();
              return;
            }
            setTimeout(check, 25);
          };
          check();
        }),
        timeoutMs: 1_000,
        label: 'connected service recovery upstream sockets to close',
      })).resolves.toBeUndefined();
    } finally {
      socket.destroy();
      for (const targetSocket of targetSockets) targetSocket.destroy();
      await stopPromise?.catch(() => {});
      await closeServer(target);
    }
  });
});

describe('connected-services recovery proof-wait matchers', () => {
  it('recognizes runtime-auth intents pending on provider-outcome proof', () => {
    expect(isRuntimeAuthRecoveryAwaitingProviderOutcomeProof({
      status: 'resumed_awaiting_proof',
      lastError: 'recovery_unproven_awaiting_provider_outcome',
    })).toBe(true);
    expect(isRuntimeAuthRecoveryAwaitingProviderOutcomeProof({
      status: 'waiting',
      lastError: 'recovery_unproven_awaiting_provider_outcome',
    })).toBe(false);
  });
});
