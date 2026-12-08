import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createSocketIoManagerStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

const socketState = vi.hoisted(() => ({
  ioCalls: [] as unknown[][],
  createdSockets: [] as Array<{
    io: ReturnType<typeof createSocketIoManagerStub>;
    connected: boolean;
    connect: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
    removeAllListeners: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    emit: ReturnType<typeof vi.fn>;
    emitWithAck: ReturnType<typeof vi.fn>;
    emitServerEvent: (event: string, ...args: unknown[]) => void;
  }>,
  rpcHandler: null as null | ((payload: { method: string; params: string }) => unknown),
}));

vi.mock('socket.io-client', () => ({
  io: vi.fn((...args: unknown[]) => {
    socketState.ioCalls.push(args);
    const listeners = new Map<string, Set<(...a: unknown[]) => void>>();
    const sock = {
      io: createSocketIoManagerStub(),
      connected: false,
      connect: vi.fn(() => {
        sock.connected = true;
        for (const h of [...(listeners.get('connect') ?? [])]) h();
      }),
      on: vi.fn((event: string, handler: (...a: unknown[]) => void) => {
        const set = listeners.get(event) ?? new Set<(...a: unknown[]) => void>();
        set.add(handler);
        listeners.set(event, set);
      }),
      off: vi.fn((event: string, handler?: (...a: unknown[]) => void) => {
        const set = listeners.get(event);
        if (handler) set?.delete(handler);
        else set?.clear();
      }),
      removeAllListeners: vi.fn(() => { listeners.clear(); }),
      disconnect: vi.fn(() => { sock.connected = false; }),
      close: vi.fn(() => { sock.connected = false; }),
      emit: vi.fn(),
      emitWithAck: vi.fn(async (_event: string, payload: { method: string; params: string }) => {
        if (!socketState.rpcHandler) throw new Error(`Unexpected RPC ${payload.method}`);
        return { ok: true, result: await socketState.rpcHandler(payload) };
      }),
      emitServerEvent: (event: string, ...eventArgs: unknown[]) => {
        if (event === 'disconnect') sock.connected = false;
        for (const h of [...(listeners.get(event) ?? [])]) h(...eventArgs);
      },
    };
    socketState.createdSockets.push(sock);
    return sock;
  }),
}));

import { createSpawnedSession } from './createSpawnedSession';
import { resolveSessionTransportContext } from './resolveSessionTransportContext';
import { withSharedUserScopedSocket, withUserScopedRpcSocket } from '@/session/transport/rpc/withUserScopedRpcSocket';

describe('C2 + C4 createSpawnedSession birth reuse and shared socket cost contracts', () => {
  let closeServer: (() => Promise<void>) | null = null;

  afterEach(async () => {
    await closeServer?.();
    closeServer = null;
    socketState.ioCalls.length = 0;
    socketState.createdSockets.length = 0;
    socketState.rpcHandler = null;
  });

  async function startMockHome(sessionId: string) {
    const counts = {
      sessionGet: 0,
      currentnessGet: 0,
      machineGet: 0,
      pendingPost: 0,
    };
    const rawSession = createSessionRecordFixture({
      id: sessionId,
      active: true,
      encryptionMode: 'plain',
      metadata: JSON.stringify({ path: '/tmp/work', host: 'test', machineId: 'machine-1' }),
      dataEncryptionKey: null,
    });
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const send = (status: number, body: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
      };
      if (url.pathname === '/v1/account/encryption/currentness') {
        counts.currentnessGet += 1;
        return send(200, {
          mode: 'plain',
          version: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
        });
      }
      if (url.pathname === '/v1/account/encryption') {
        return send(200, { mode: 'plain', updatedAt: 1 });
      }
      if (url.pathname === '/v1/machines/machine-1') {
        counts.machineGet += 1;
        return send(200, {
          machine: {
            id: 'machine-1',
            kind: 'persistent',
            revokedAt: null,
            replacedByMachineId: null,
            storageMode: 'plain',
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          },
        });
      }
      if (url.pathname === `/v2/sessions/${sessionId}` && req.method === 'GET') {
        counts.sessionGet += 1;
        return send(200, { session: rawSession });
      }
      if (url.pathname === `/v2/sessions/${sessionId}/pending` && req.method === 'POST') {
        counts.pendingPost += 1;
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as { localId?: string };
          send(200, {
            didWrite: true,
            pendingVersion: 1,
            pendingCount: 1,
            item: { localId: parsed.localId ?? 'loc-1', status: 'queued' },
          });
        });
        return;
      }
      return send(404, { error: 'not_found', path: url.pathname });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    closeServer = async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    };
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { baseUrl, counts, rawSession };
  }

  it('C2: skips duplicate GET /v2/sessions/:id and currentness re-fetch during submitSpawnInitialInput on fresh created spawn', async () => {
    const accountId = 'acct-c2';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1 })).toString('base64url')}.sig`;
    const { baseUrl, counts } = await startMockHome('sess-c2-fresh');

    await runWithServerHttpBaseUrl(baseUrl, async () => {
      const result = await createSpawnedSession({
        credentials: { token, encryption: null },
        machineId: 'machine-1',
        directory: '/tmp/work',
        serverIdentityId: 'home-c2',
        accountEncryptionCurrentness: {
          mode: 'plain',
          version: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
        },
        initialInput: { text: 'hello world' },
        buildInitialInputHandoff: () => ({
          inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli'),
        }),
        machineAdmissionTransport: async (req) => ({
          status: 'accepted',
          localId: req.localId,
        }),
        machineActionTransport: async () => ({
          type: 'success',
          sessionId: 'sess-c2-fresh',
          sessionCreationOutcome: {
            disposition: 'created',
            organizationPlacement: { folderId: null, tagIds: [] },
          },
        }),
      });

      expect(result.sessionId).toBe('sess-c2-fresh');
      expect(result.disposition).toBe('created');
      expect(result.initialInput.status).toBe('accepted');
      // Only 1 GET /v2/sessions/:id (visibility fetch); submitSpawnInitialInput -> sendSessionMessage MUST reuse it!
      expect(counts.sessionGet).toBe(1);
      // Supplied host-admitted currentness reused without an extra currentness GET.
      expect(counts.currentnessGet).toBe(0);

      // Post-call resolveSessionTransportContext MUST still fetch fresh (seed is strictly scoped & one-shot).
      const after = await resolveSessionTransportContext({
        reason: 'session-control',
        credentials: { token, encryption: null },
        idOrPrefix: 'sess-c2-fresh',
      });
      expect(after.ok).toBe(true);
      expect(counts.sessionGet).toBe(2);
    });
  });

  it('C4: reuses ONE shared user-scoped socket and ONE machine lookup across spawn RPC + reattachOnReconnect nonce poll', async () => {
    const accountId = 'acct-c4';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1 })).toString('base64url')}.sig`;
    const { baseUrl, counts } = await startMockHome('sess-c4-pooled');

    let noncePolls = 0;
    socketState.rpcHandler = (payload) => {
      if (payload.method === `machine-1:${RPC_METHODS.SPAWN_HAPPY_SESSION}`) {
        return { success: true, status: 'pending', sessionIdStatus: 'pending' };
      }
      if (payload.method === `machine-1:${RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE}`) {
        noncePolls += 1;
        return {
          status: 'success',
          sessionId: 'sess-c4-pooled',
          sessionCreationOutcome: {
            disposition: 'created',
            organizationPlacement: { folderId: null, tagIds: [] },
          },
        };
      }
      throw new Error(`Unexpected RPC method: ${payload.method}`);
    };

    await runWithServerHttpBaseUrl(baseUrl, async () => {
      const result = await createSpawnedSession({
        credentials: { token, encryption: null },
        machineId: 'machine-1',
        directory: '/tmp/work',
        serverIdentityId: 'home-c4',
        accountEncryptionCurrentness: {
          mode: 'plain',
          version: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
        },
        admittedAccount: {
          credentials: { token, encryption: null },
          serverHttpBaseUrl: baseUrl,
          isCurrent: async () => true,
        },
      });

      expect(result.sessionId).toBe('sess-c4-pooled');
      expect(noncePolls).toBe(1);
      // Both spawn RPC AND reattachOnReconnect nonce poll MUST share 1 single Socket.IO connection!
      expect(socketState.ioCalls).toHaveLength(1);
    });

    // Pooled socket must be deterministically closed when createSpawnedSession exits.
    expect(socketState.createdSockets[0]!.close).toHaveBeenCalled();
  });

  it('C4 fallback: hands off reattachOnReconnect from a disconnected shared socket to supervised reconnection', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'acct-c4-fb', tokenEpoch: 1 })).toString('base64url')}.sig`;
    let attempts = 0;

    const value = await withSharedUserScopedSocket(async () => {
      return await withUserScopedRpcSocket(
        {
          token,
          serverUrl: 'https://home.test',
          connectTimeoutMs: 5_000,
          reattachOnReconnect: true,
        },
        async (_socket, connect, signal) => {
          attempts += 1;
          await connect();
          if (attempts === 1) {
            // Simulate shared socket dropping mid-observation.
            return await new Promise<string>((_resolve, reject) => {
              signal?.addEventListener('abort', () => reject(new Error('aborted_on_disconnect')), { once: true });
              queueMicrotask(() => {
                socketState.createdSockets[0]!.emitServerEvent('disconnect', 'transport close');
              });
            });
          }
          return 'recovered-on-supervisor';
        },
      );
    });

    expect(value).toBe('recovered-on-supervisor');
    expect(attempts).toBe(2);
    expect(socketState.createdSockets.length).toBeGreaterThanOrEqual(2);
  });
});
