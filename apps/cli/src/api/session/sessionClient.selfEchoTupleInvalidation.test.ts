import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { ApiSessionClient } from './sessionClient';

const clients = new Set<ApiSessionClient>();
let closeServer: (() => Promise<void>) | null = null;

afterEach(async () => {
  await Promise.allSettled([...clients].map(client => client.close()));
  clients.clear();
  await closeServer?.();
  closeServer = null;
  vi.restoreAllMocks();
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('ApiSessionClient self-echo tuple invalidation', () => {
  it('suppresses snapshot refetch when update-session echoes our own in-flight tuple PATCH, but still refetches a newer third-party version', async () => {
    const sessionId = 'cmv3selfecho00000000000001';
    const credentials = { token: 'self-echo-token', encryption: null };
    const sessionSocket = createApiSessionSocketStub({ connected: true });
    const userSocket = createApiSessionSocketStub({ connected: true });

    let serverMetadataVersion = 1;
    let serverAgentStateVersion = 1;
    let snapshotGetCount = 0;
    const seenRequests: string[] = [];
    const patchGate1 = createDeferred<void>();
    const patchGate2 = createDeferred<void>();
    let patchCall = 0;

    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      seenRequests.push(`${req.method} ${url.pathname}${url.search} purpose=${String(req.headers['x-happier-request-purpose'] ?? '')}`);
      const reply = (status: number, body: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
      };
      if (req.method === 'GET' && url.pathname === '/v1/account/encryption/currentness') {
        return reply(200, { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      }
      if (req.method === 'GET' && url.pathname === `/v2/sessions/${sessionId}`) {
        if (req.headers['x-happier-request-purpose'] === 'session-detail:metadata-wait-catchup'
          && url.searchParams.get('projection') === 'runtime-snapshot') {
          snapshotGetCount++;
        }
        return reply(200, {
          session: createSessionRecordFixture({
            id: sessionId,
            share: null,
            encryptionMode: 'plain',
            metadataLayoutVersion: 1,
            metadataVersion: serverMetadataVersion,
            metadata: JSON.stringify({ v: 1, flavor: 'claude' }),
            ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/repo', machineId: 'm1' } } },
            agentStateVersion: serverAgentStateVersion,
            agentState: JSON.stringify({ controlledByUser: false }),
          }),
        });
      }
      if (req.method === 'PATCH' && url.pathname === `/v2/sessions/${sessionId}`) {
        // Drain request body before replying.
        for await (const _chunk of req) { /* noop */ }
        patchCall++;
        if (patchCall === 1) {
          await patchGate1.promise;
          serverMetadataVersion = 2;
          serverAgentStateVersion = 2;
          return reply(200, {
            success: true,
            metadataLayoutVersion: 1,
            sharedMetadata: { version: 2 },
            agentState: { version: 2 },
          });
        }
        await patchGate2.promise;
        serverMetadataVersion = 3;
        serverAgentStateVersion = 3;
        return reply(200, {
          success: true,
          metadataLayoutVersion: 1,
          sharedMetadata: { version: 3 },
          agentState: { version: 3 },
        });
      }
      if (req.method === 'GET' && url.pathname === '/v2/changes') {
        return reply(200, { changes: [], nextCursor: 1 });
      }
      if (req.method === 'GET' && url.pathname === '/v1/features') {
        return reply(200, FeaturesResponseSchema.parse({ features: {}, capabilities: {} }));
      }
      return reply(200, { ok: true });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    closeServer = async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    };
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const session = createPlainSessionFixture({
      id: sessionId,
      metadataLayoutVersion: 1,
      metadataVersion: 1,
      agentStateVersion: 1,
      metadata: { path: '/repo', host: 'h1', flavor: 'claude' } as any,
      ownerMetadata: { v: 1, workspace: { path: '/repo', machineId: 'm1' } } as any,
      agentState: { controlledByUser: false },
    });

    let attachedSocket = false;
    let notifyConnected: (() => void) | null = null;
    const client = new ApiSessionClient(credentials.token, session, {
      transport: {
        serverId: 'srv-self-echo',
        serverUrl: base,
        createSessionSocketTransport: () => {
          attachedSocket = true;
          return {
            socket: sessionSocket as any,
            transport: {
              connect: async () => { notifyConnected?.(); },
              disconnect: async () => {},
              destroy: async () => {},
              isConnected: () => true,
              onConnected: (cb: () => void) => { notifyConnected = cb; return () => { if (notifyConnected === cb) notifyConnected = null; }; },
              onDisconnected: () => () => {},
              onError: () => () => {},
            },
          };
        },
        createAccountUpdatesSocket: () => userSocket as any,
      } as any,
      metadataAuthority: { kind: 'owner', credentials },
      getServerFeaturesSnapshot: () => ({
        status: 'ready',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
      }),
    });
    clients.add(client);

    await vi.waitFor(() => expect(attachedSocket).toBe(true));
    expect(sessionSocket.getHandlers('update').length).toBeGreaterThan(0);
    await new Promise(resolve => setTimeout(resolve, 30));
    snapshotGetCount = 0;
    seenRequests.length = 0;

    // 1) Self-echo arriving on Socket.IO BEFORE PATCH #1 returns (version 2 === our own commit),
    // including the real server layout-1 shape where unchanged agentState is omitted alongside ownerMetadata.
    const update1 = client.updateMetadata(m => ({ ...m, summary: { text: 'v2', updatedAt: 2 } }));
    await vi.waitFor(() => expect(patchCall).toBe(1));
    sessionSocket.trigger('update', {
      id: 'u-echo-2',
      seq: 2,
      createdAt: 2,
      body: {
        t: 'update-session',
        id: sessionId,
        metadata: { version: 2, value: JSON.stringify({ v: 1 }) },
        ownerMetadata: { t: 'plain', v: { v: 1 } },
      },
    });
    patchGate1.resolve();
    await update1;
    // Also verify a post-PATCH self-echo with equal metadata version + ownerMetadata (no agentState) does not refetch.
    sessionSocket.trigger('update', {
      id: 'u-echo-2-late',
      seq: 3,
      createdAt: 3,
      body: {
        t: 'update-session',
        id: sessionId,
        metadata: { version: 2, value: JSON.stringify({ v: 1 }) },
        ownerMetadata: { t: 'plain', v: { v: 1 } },
      },
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(snapshotGetCount, `seenRequests=${JSON.stringify(seenRequests)}`).toBe(0);

    // 2) Third-party update (version 4 > our own commit 3) arriving while PATCH #2 is in flight
    const update2 = client.updateMetadata(m => ({ ...m, summary: { text: 'v3', updatedAt: 3 } }));
    await vi.waitFor(() => expect(patchCall).toBe(2));
    sessionSocket.trigger('update', {
      id: 'u-other-4',
      seq: 4,
      createdAt: 4,
      body: {
        t: 'update-session',
        id: sessionId,
        metadata: { version: 4, value: JSON.stringify({ v: 1 }) },
        agentState: { version: 4, value: JSON.stringify({}) },
      },
    });
    serverMetadataVersion = 4;
    serverAgentStateVersion = 4;
    patchGate2.resolve();
    await update2;
    await vi.waitFor(() => expect(snapshotGetCount, `seenRequests=${JSON.stringify(seenRequests)}`).toBe(1));
  });
});
