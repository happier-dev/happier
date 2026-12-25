import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { setTimeout as pause } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SESSION_SERVER_START_DAEMON_RPC_METHOD_V1 } from '@happier-dev/protocol/sessions/creation/sessionServerStartV1';
import { configuration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createDeferred } from '@/testkit/async/deferred';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { ApiMachineClient } from './apiMachine';
import type { RpcHandlerManager } from './rpc/RpcHandlerManager';

const os = vi.hoisted(() => ({
  identity: null as import('@happier-dev/protocol').MachineInstallationIdentityV1 | null,
  credentials: null as StoredCredentials | null,
}));
const io = vi.hoisted(() => vi.fn());

vi.mock('socket.io-client', () => ({ io }));
vi.mock('@/persistence', async (original) => ({
  ...await original<typeof import('@/persistence')>(),
  readStoredCredentials: async () => os.credentials,
  readStoredCredentialsForServerId: async () => os.credentials,
}));
vi.mock('@/daemon/identity/store', async (original) => ({
  ...await original<typeof import('@/daemon/identity/store')>(),
  readInstallationIdentityIfExistsSync: () => os.identity,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetActiveAccountSettingsSnapshotForTests();
  io.mockReset();
  os.identity = null;
  os.credentials = null;
});

function installControlRegistrations(client: ApiMachineClient): void {
  const manager = Reflect.get(client, 'rpcHandlerManager') as RpcHandlerManager;
  for (const method of [
    RPC_METHODS.SPAWN_HAPPY_SESSION,
    RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE,
    RPC_METHODS.SESSION_SPAWN_NEW,
    RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE,
    RPC_METHODS.STOP_SESSION,
    SESSION_SERVER_START_DAEMON_RPC_METHOD_V1,
    RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V2_GET,
  ]) {
    manager.registerHandler(method, async () => {
      throw new Error('Unexpected native control invocation');
    });
  }
}

function acknowledgeRegistration(
  event: string,
  args: unknown[],
  socket: ReturnType<typeof createApiSessionSocketStub>,
): void {
  const raw = args[0];
  if (event === SOCKET_RPC_EVENTS.REGISTER && raw && typeof raw === 'object' && 'method' in raw) {
    queueMicrotask(() => socket.trigger(SOCKET_RPC_EVENTS.REGISTERED, { method: raw.method }));
  }
}

function createFakeRequesterRuntime(params: Readonly<{
  sessionId: string;
  accountId: string;
  token: string;
  machineId: string;
  installationId: string;
}>): RequesterSessionRuntimeContext {
  return {
    bootstrap: {
      getBoundSessionId: () => params.sessionId,
      attribution: {
        serverId: configuration.activeServerId,
        accountId: params.accountId,
        machineId: params.machineId,
        installationId: params.installationId,
      },
      serverHttpBaseUrl: resolveServerHttpBaseUrl(),
      credentials: { token: params.token, encryption: null },
    },
    isCurrent: async () => true,
    readAccountSettingsSnapshot: () => ({ source: 'none' as const }),
  } as unknown as RequesterSessionRuntimeContext;
}

describe('#67b: ApiMachineClient concurrent per-scope reply recovery', () => {
  it('runs independent requester scopes concurrently so a slow scope cannot starve sibling scopes, while preserving per-scope serial ordering and error isolation', async () => {
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', 'false');
    const pair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(67));
    const installationId = '11111111-1111-4111-8111-111111111167';
    const machineId = 'target-machine-p67b';
    os.identity = {
      version: 1,
      installationId,
      createdAt: 1,
      publicKey: Buffer.from(pair.publicKey).toString('base64url'),
      privateKey: Buffer.from(pair.secretKey).toString('base64url'),
    };
    os.credentials = { token: 'owner-token', encryption: null };

    const slowEntered = createDeferred<void>();
    const slowRelease = createDeferred<void>();
    const sameFirstEntered = createDeferred<void>();
    const sameFirstRelease = createDeferred<void>();

    let ownerInventoryReads = 0;
    let sameInFlight = 0;
    let sameMaxInFlight = 0;
    let sameTotalReads = 0;
    const completedFastTokens: string[] = [];

    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const auth = String((config?.headers as Record<string, unknown> | undefined)?.Authorization ?? '');
      if (url.includes('/session-message-replies/pending')) {
        if (auth === 'Bearer owner-token') {
          ownerInventoryReads += 1;
          return { status: 200, data: { v: 1, entries: [], nextAfter: null } };
        }
        if (auth === 'Bearer slow-token') {
          slowEntered.resolve();
          await slowRelease.promise;
          return { status: 200, data: { v: 1, entries: [], nextAfter: null } };
        }
        if (auth === 'Bearer failing-token') {
          throw new Error('simulated_requester_inventory_failure');
        }
        if (auth === 'Bearer same-token') {
          sameInFlight += 1;
          sameMaxInFlight = Math.max(sameMaxInFlight, sameInFlight);
          sameTotalReads += 1;
          try {
            if (sameTotalReads === 1) {
              sameFirstEntered.resolve();
              await sameFirstRelease.promise;
            }
          } finally {
            sameInFlight -= 1;
          }
          return { status: 200, data: { v: 1, entries: [], nextAfter: null } };
        }
        completedFastTokens.push(auth);
        return { status: 200, data: { v: 1, entries: [], nextAfter: null } };
      }
      if (url.includes('/currentness')) {
        return {
          status: 200,
          data: {
            mode: 'plain',
            version: 1,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
            updatedAt: 1,
          },
        };
      }
      return { status: 200, data: { id: 'owner', settings: null, settingsVersion: 0 } };
    });

    const runtimes = new Map<string, RequesterSessionRuntimeContext>([
      ['req-slow', createFakeRequesterRuntime({ sessionId: 'req-slow', accountId: 'acc-slow', token: 'slow-token', machineId, installationId })],
      ['req-fast-1', createFakeRequesterRuntime({ sessionId: 'req-fast-1', accountId: 'acc-fast-1', token: 'fast-token-1', machineId, installationId })],
      ['req-fast-2', createFakeRequesterRuntime({ sessionId: 'req-fast-2', accountId: 'acc-fast-2', token: 'fast-token-2', machineId, installationId })],
      ['req-failing', createFakeRequesterRuntime({ sessionId: 'req-failing', accountId: 'acc-fail', token: 'failing-token', machineId, installationId })],
      ['req-same', createFakeRequesterRuntime({ sessionId: 'req-same', accountId: 'acc-same', token: 'same-token', machineId, installationId })],
    ]);
    const releasedSessionIds: (string | null)[] = [];

    const socket = createApiSessionSocketStub({
      emit: acknowledgeRegistration,
      emitWithAck: (event, raw) => {
        if (event === MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1) {
          return { v: 1, result: 'success', revision: 1 };
        }
        return {
          result: 'success',
          version: 1,
          daemonState: raw && typeof raw === 'object' && 'daemonState' in raw ? raw.daemonState : null,
        };
      },
    });
    bindApiSessionSocketMock(io, socket);

    const client = new ApiMachineClient(
      os.credentials.token,
      {
        id: machineId,
        encryptionMode: 'plain',
        metadata: null,
        metadataVersion: 0,
        daemonState: null,
        daemonStateVersion: 0,
      },
      undefined,
      {
        requesterSessionRuntime: {
          serverId: configuration.activeServerId,
          resolve: async (sessionId) => runtimes.get(sessionId) ?? null,
          release: async (context) => {
            releasedSessionIds.push(context.bootstrap.getBoundSessionId());
          },
        },
      },
    );
    installControlRegistrations(client);

    try {
      client.connect();
      await vi.waitFor(() => expect(ownerInventoryReads).toBeGreaterThan(0));
      await Reflect.get(client, 'sessionMessageReplyRecovery')?.promise;

      // Start slow scope first, then fire independent fast + failing scopes while slow is blocked.
      const slowPromise = client.requestSessionMessageReplyRecoveryForSession('req-slow');
      await slowEntered.promise;

      let slowReleased = false;
      let fast1SettledWhileSlowBlocked = false;
      let fast2SettledWhileSlowBlocked = false;
      let failingSettledWhileSlowBlocked = false;
      const fast1Promise = client.requestSessionMessageReplyRecoveryForSession('req-fast-1').then(() => {
        if (!slowReleased) fast1SettledWhileSlowBlocked = true;
      });
      const fast2Promise = client.requestSessionMessageReplyRecoveryForSession('req-fast-2').then(() => {
        if (!slowReleased) fast2SettledWhileSlowBlocked = true;
      });
      const failingPromise = client.requestSessionMessageReplyRecoveryForSession('req-failing').then(() => {
        if (!slowReleased) failingSettledWhileSlowBlocked = true;
      });

      // Give concurrent scopes bounded time to complete while slow-token stays blocked.
      const raced = await Promise.race([
        Promise.all([fast1Promise, fast2Promise, failingPromise]).then(() => 'completed' as const),
        pause(200).then(() => 'stalled' as const),
      ]);

      // Release slow scope before asserting so a RED failure never leaks a hanging promise.
      slowReleased = true;
      slowRelease.resolve();
      await Promise.all([slowPromise, fast1Promise, fast2Promise, failingPromise]);

      expect(raced).toBe('completed');
      expect(fast1SettledWhileSlowBlocked).toBe(true);
      expect(fast2SettledWhileSlowBlocked).toBe(true);
      expect(failingSettledWhileSlowBlocked).toBe(true);
      expect(completedFastTokens.sort()).toEqual(['Bearer fast-token-1', 'Bearer fast-token-2']);
      expect(releasedSessionIds.filter((id) => id === 'req-failing')).toHaveLength(1);

      // Per-scope coalescing: overlapping requests for the same scope must stay strictly serial.
      const same1 = client.requestSessionMessageReplyRecoveryForSession('req-same');
      await sameFirstEntered.promise;
      const same2 = client.requestSessionMessageReplyRecoveryForSession('req-same');
      const same3 = client.requestSessionMessageReplyRecoveryForSession('req-same');
      sameFirstRelease.resolve();
      await Promise.all([same1, same2, same3]);

      expect(sameMaxInFlight).toBe(1);
      expect(sameTotalReads).toBe(2);
    } finally {
      slowRelease.resolve();
      sameFirstRelease.resolve();
      await client.shutdown();
    }
  });
});
