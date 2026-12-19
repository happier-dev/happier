import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createSessionProviderInputConsumer } from '@/agent/runtime/sessionInput/SessionProviderInputConsumer';
import { createClaudeRemoteUnifiedProviderInputOutcomeGeneration } from '@/backends/claude/remote/claudeRemoteProviderInputOutcome';
import { createClaudeUnifiedInputArbiter } from '@/backends/claude/unifiedTerminal/createClaudeUnifiedInputArbiter';
import { createClaudeUnifiedPendingQueuePump } from '@/backends/claude/unifiedTerminal/createClaudeUnifiedPendingQueuePump';
import { createDeferred } from '@/testkit/async/deferred';
import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import {
  type ApiSessionSocketStub,
  createApiSessionSocketStub,
  resolveApiSessionSocketDefaultAck,
} from '@/testkit/backends/apiSessionSocketHarness';
import { encodeBase64, encrypt } from '../encryption';
import { accountSettingsParse, type AcceptedPendingSettlementResponseV1 } from '@happier-dev/protocol';
import {
  getActiveAccountSettingsSnapshot,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SessionMutationOutbox } from './mutations/createSessionMutationOutbox';
import { logger } from '@/ui/logger';
import {
  PendingQueueAcceptedSettlementError,
  PendingQueueMaterializationTransportAmbiguousError,
} from './pendingQueueV2Transport';
const providerInputOutcomeObservers = new WeakMap<object, (outcome: Readonly<{ kind: 'accepted'; localId: string }>) => void>();

function providerInputOutcomeObserver(client: any) {
  let observe = providerInputOutcomeObservers.get(client);
  if (!observe) {
    observe = client.bindProviderInputOutcomeProducer({
      providerId: 'codex',
      mode: 'unifiedTerminal',
      matchesCurrentSession: () => true,
    });
    providerInputOutcomeObservers.set(client, observe!);
  }
  return observe!;
}

function confirmProviderInputAccepted(
  client: any,
  localId: string,
): void {
  if (localId.trim().length === 0) return;
  providerInputOutcomeObserver(client)({ kind: 'accepted', localId });
}

function hasProviderInputAcceptance(client: any, localId: string): boolean {
  return client.hasPendingProviderInputAcceptance(localId) === true;
}

let sessionSocketStub: ApiSessionSocketStub | null = null;
let userSocketStub: ApiSessionSocketStub | null = null;
const accountSettingsCredentialsSecret = new Uint8Array(32).fill(7);
const readCredentialsMock = vi.hoisted(() => vi.fn());
const cacheWritingSettingsRefreshMock = vi.hoisted(() => vi.fn());

vi.mock('@/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/persistence')>();
  return {
    ...actual,
    readCredentials: (...args: unknown[]) => readCredentialsMock(...args),
  };
});

vi.mock('@/settings/accountSettings/refreshAccountSettingsForMinimumVersion', () => ({
  refreshAccountSettingsForMinimumVersion: (...args: unknown[]) => cacheWritingSettingsRefreshMock(...args),
}));

vi.mock('./sockets', () => ({
  createUserScopedSocket: () => {
    if (!userSocketStub) throw new Error('Missing user socket stub');
    return userSocketStub as any;
  },
}));

vi.mock('./connection/createSessionSocketTransport', () => ({
  createSessionSocketTransport: () => {
    if (!sessionSocketStub) throw new Error('Missing session socket stub');
    return {
      socket: sessionSocketStub as any,
      transport: {
        connect: async () => {},
        disconnect: async () => {},
        destroy: async () => {},
        isConnected: () => sessionSocketStub?.connected === true,
        onConnected: () => () => {},
        onDisconnected: () => () => {},
        onError: () => () => {},
      },
    };
  },
}));

const enqueueSessionTurnMock = vi.fn(async (_mutation: unknown) => {});
const enqueueTranscriptMessageMock = vi.fn(async (_mutation: unknown) => ({ persisted: true, delivered: true }));
const setServerContractMock = vi.fn(async (_result: unknown) => {});
const testOutboxes = new Set<SessionMutationOutbox>();
let testServerDir: string;

vi.mock('./mutations/sessionMutationPersistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./mutations/sessionMutationPersistence')>();
  return {
    ...actual,
    resolveSessionMutationJournalPaths: (input: Parameters<typeof actual.resolveSessionMutationJournalPaths>[0]) => (
      actual.resolveSessionMutationJournalPaths({ ...input, activeServerDir: testServerDir })
    ),
  };
});

vi.mock('./mutations/createSessionMutationOutbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./mutations/createSessionMutationOutbox')>();
  return { ...actual, createSessionMutationOutbox: (params: Parameters<typeof actual.createSessionMutationOutbox>[0]): SessionMutationOutbox => {
    const outbox = actual.createSessionMutationOutbox(params);
    testOutboxes.add(outbox);
    return {
      ...outbox,
      enqueueSessionTurn: async (mutation) => {
        await enqueueSessionTurnMock(mutation);
        await outbox.enqueueSessionTurn(mutation);
      },
      enqueueTranscriptMessage: async (mutation, options) => {
        await enqueueTranscriptMessageMock(mutation);
        return await outbox.enqueueTranscriptMessage(mutation, options);
      },
      setSessionSyncPendingInputServerContract: async (result) => {
        await setServerContractMock(result);
        await outbox.setSessionSyncPendingInputServerContract(result);
      },
      readRuntimeActivitySnapshotTail: () => ({
      sequence: 1,
      custody: null,
      settlement: {
        identity: { mutationKey: 'runtime-activity-snapshot:s1', admissionOrder: 1 },
        desiredValue: { state: 'idle', activeCount: 0 },
        result: 'applied',
        committedProjection: { state: 'idle', activeCount: 0, observedAt: 1, revision: 1 },
        committedRevision: 1,
      },
      }),
      waitForRuntimeActivitySnapshotTailChange: async () => false,
    };
  } };
});

let supervisorPhase = 'online';
let supervisorOnConnected: (() => Promise<void> | void) | null = null;
let supervisorConnectedPromise: Promise<void> | null = null;
const supervisorReportProbeResultMock = vi.fn();

vi.mock('@happier-dev/connection-supervisor', () => ({
  DEFAULT_MANAGED_CONNECTION_POLICY: {},
  createManagedConnectionSupervisor: (params: { createTransport: () => unknown; onConnected?: () => Promise<void> | void }) => ({
    start: async () => {
      params.createTransport();
      supervisorOnConnected = params.onConnected ?? null;
      supervisorConnectedPromise = Promise.resolve(params.onConnected?.());
      await supervisorConnectedPromise;
    },
    stop: async () => {},
    getState: () => ({ phase: supervisorPhase }),
    reportProbeResult: supervisorReportProbeResultMock,
  }),
}));

const catchUpMock = vi.fn(async (_opts?: unknown) => {});

vi.mock('./sessionMessageCatchUp', () => ({
  catchUpSessionMessagesAfterSeq: (opts: unknown) => catchUpMock(opts),
}));

const fetchSnapshotMock = vi.fn();
const materializeNextMock = vi.fn();
const resolveAcceptedPendingDeliveryMock = vi.fn();
const blockPendingDeliveryMock = vi.fn();
const listProviderDeliveryLocalIdsMock = vi.fn();
const listDeliveryStatusesMock = vi.fn();
let sessionClientModulePromise: Promise<typeof import('./sessionClient')> | null = null;

vi.mock('./pendingQueueV2Transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./pendingQueueV2Transport')>();
  return {
    ...actual,
    materializeNextPendingQueueV2Message: (...args: unknown[]) => materializeNextMock(...args),
    resolveAcceptedPendingQueueV2Delivery: (...args: unknown[]) => resolveAcceptedPendingDeliveryMock(...args),
    blockPendingQueueV2Delivery: (...args: unknown[]) => blockPendingDeliveryMock(...args),
    listPendingQueueV2ProviderDeliveryLocalIdsFromServer: (...args: unknown[]) => listProviderDeliveryLocalIdsMock(...args),
    listPendingQueueV2DeliveryStatusesFromServer: (...args: unknown[]) => listDeliveryStatusesMock(...args),
  };
});

vi.mock('./snapshotSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./snapshotSync')>();
  return {
    ...actual,
    fetchSessionSnapshotUpdateFromServer: (...args: unknown[]) => fetchSnapshotMock(...args),
  };
});

async function createClient(
  sessionOverrides: Record<string, unknown>,
  options: Readonly<{
    sessionSocketEmitWithAck?: NonNullable<Parameters<typeof createApiSessionSocketStub>[0]>['emitWithAck'];
    serverContractMode?: 'current' | 'released';
  }> = {},
) {
  const customEmitWithAck = options.sessionSocketEmitWithAck;
  sessionSocketStub = createApiSessionSocketStub({
    id: 'session-socket',
    connected: true,
    emitWithAck: (event, payload, socket) => {
      if (event === 'ping') {
        if (options.serverContractMode === 'released') return {};
        return { v: 1 };
      }
      const customAck = customEmitWithAck?.(event, payload, socket);
      if (customAck !== undefined) return customAck;
      return resolveApiSessionSocketDefaultAck(event, payload);
    },
  });
  userSocketStub = createApiSessionSocketStub({ id: 'user-socket', connected: false });
  sessionClientModulePromise ??= import('./sessionClient');
  const { ApiSessionClient } = await sessionClientModulePromise;
  const fixture = createPlainSessionFixture({ id: 's1' });
  const client = new ApiSessionClient('tok', {
    ...fixture,
    ...sessionOverrides,
    metadata: {
      ...fixture.metadata,
      machineId: 'machine-1',
      ...(sessionOverrides.metadata && typeof sessionOverrides.metadata === 'object'
        ? sessionOverrides.metadata
        : {}),
    },
  } as any);
  (client as unknown as { accountIdPromise: Promise<string> }).accountIdPromise = Promise.resolve('account-1');
  await Promise.all([...testOutboxes].map(outbox => outbox.awaitReady()));
  await supervisorConnectedPromise;
  return client;
}

function triggerCommittedUserMessage(params: Readonly<{
  seq: number;
  localId: string;
  text?: string;
}>): void {
  if (!userSocketStub) throw new Error('Missing user socket stub');
  userSocketStub.trigger('update', {
    id: `update-${params.seq}`,
    createdAt: Date.now(),
    body: {
      t: 'new-message',
      sid: 's1',
      message: {
        id: `m${params.seq}`,
        seq: params.seq,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: params.text ?? `prompt ${params.seq}` },
            localId: params.localId,
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        localId: params.localId,
        messageRole: 'user',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    },
  });
}

async function waitUntil(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('Timed out waiting for predicate');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function waitForCurrentPendingInputContract(client: Awaited<ReturnType<typeof createClient>>): Promise<void> {
  await waitUntil(() => (
    (client as any).sessionSyncPendingInputServerContract?.mode === 'session_sync_v2_pending_input_v1'
  ));
}

type MaterializeOptionsWithDeliveryTiming =
  NonNullable<Parameters<Awaited<ReturnType<typeof createClient>>['materializeNextPendingMessageSafely']>[0]> & {
    pendingQueueDeliveryTiming?: 'after_foreground_ready' | 'after_runtime_idle';
  };

function runtimeIdleMaterializeOptions(
  opts: MaterializeOptionsWithDeliveryTiming = {},
): MaterializeOptionsWithDeliveryTiming {
  return {
    reconcileWhenEmpty: 'force',
    pendingQueueDeliveryTiming: 'after_runtime_idle',
    ...opts,
  };
}

function createPendingDeliveryHttpError(
  status: number,
  error: string,
  opts: Readonly<{
    retryAfterMs?: number;
    correlationId?: string;
    retryAfterHeader?: string;
  }> = {},
): Error & {
  isAxiosError: true;
  response: {
    status: number;
    data: { error: string; retryAfterMs?: number; correlationId?: string };
    headers: Record<string, string>;
  };
} {
  const err = new Error(`Request failed with status code ${status}`) as Error & {
    isAxiosError: true;
    response: {
      status: number;
      data: { error: string; retryAfterMs?: number; correlationId?: string };
      headers: Record<string, string>;
    };
  };
  err.name = 'AxiosError';
  err.isAxiosError = true;
  err.response = {
    status,
    data: {
      error,
      ...(opts.retryAfterMs !== undefined ? { retryAfterMs: opts.retryAfterMs } : {}),
      ...(opts.correlationId ? { correlationId: opts.correlationId } : {}),
    },
    headers: opts.retryAfterHeader ? { 'retry-after': opts.retryAfterHeader } : {},
  };
  return err;
}

function createProviderDeliveryMaterializeResult(localId: string, pendingVersion = 2) {
  return {
    didMaterialize: true,
    localId,
    didWrite: false,
    pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion },
    message: {
      id: null,
      seq: null,
      localId,
      messageRole: 'user',
      deliveryState: { mode: 'provider' as const, unresolved: true },
      content: {
        t: 'plain',
        v: {
          role: 'user',
          content: { type: 'text', text: `prompt ${localId}` },
          localId,
          meta: { source: 'ui', sentFrom: 'web' },
        },
      },
      createdAt: 1000,
      updatedAt: 1000,
    },
  };
}

describe('ApiSessionClient pending-queue turn-end drain', () => {
  beforeAll(async () => {
    sessionClientModulePromise ??= import('./sessionClient');
    await sessionClientModulePromise;
  }, 120_000);

  beforeEach(async () => {
    testServerDir = await mkdtemp(join(tmpdir(), 'happier-pending-turn-drain-'));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      features: {
        sharing: {
          pendingQueueV2: { enabled: true },
          pendingDeliveryState: { enabled: true },
        },
      },
      capabilities: {
        session: {
          runtimeActivity: { protocolVersion: 2 },
          pendingInput: { protocolVersion: 1 },
        },
      },
    }), { status: 200 })));
    supervisorOnConnected = null;
    supervisorConnectedPromise = null;
    supervisorReportProbeResultMock.mockReset();
    catchUpMock.mockReset();
    catchUpMock.mockResolvedValue(undefined);
    fetchSnapshotMock.mockReset();
    fetchSnapshotMock.mockResolvedValue({});
    materializeNextMock.mockReset();
    materializeNextMock.mockRejectedValue(new Error('not stubbed'));
    resolveAcceptedPendingDeliveryMock.mockReset();
    resolveAcceptedPendingDeliveryMock.mockResolvedValue({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 2 },
    });
    blockPendingDeliveryMock.mockReset();
    blockPendingDeliveryMock.mockResolvedValue({});
    listProviderDeliveryLocalIdsMock.mockReset();
    listProviderDeliveryLocalIdsMock.mockResolvedValue([]);
    listDeliveryStatusesMock.mockReset();
    listDeliveryStatusesMock.mockResolvedValue([]);
    enqueueSessionTurnMock.mockClear();
    enqueueTranscriptMessageMock.mockClear();
    setServerContractMock.mockClear();
    readCredentialsMock.mockReset();
    readCredentialsMock.mockResolvedValue({
      token: 'tok',
      encryption: { type: 'legacy', secret: accountSettingsCredentialsSecret },
    });
    cacheWritingSettingsRefreshMock.mockReset();
    cacheWritingSettingsRefreshMock.mockResolvedValue({
      source: 'network',
      settings: accountSettingsParse({}),
      settingsVersion: 0,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      whenRefreshed: null,
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await Promise.all([...testOutboxes].map(outbox => outbox.close()));
    testOutboxes.clear();
    await rm(testServerDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('blocks a contract-invalid provider action before invoking provider input', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingBlockedCount: 0,
      pendingVersion: 1,
    });
    await waitForCurrentPendingInputContract(client);
    const delivered: unknown[] = [];
    client.onUserMessage((message, info) => delivered.push({ message, info }));
    materializeNextMock.mockResolvedValueOnce({
      didMaterialize: true,
      localId: 'invalid-provider-action-local',
      didWrite: false,
      message: null,
      providerDeliveryContractInvalid: true,
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 2 },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
      .resolves.toEqual({ type: 'no_pending' });

    expect(delivered).toEqual([]);
    expect(blockPendingDeliveryMock).toHaveBeenCalledWith({
      token: 'tok',
      sessionId: 's1',
      localId: 'invalid-provider-action-local',
      reason: 'unsupported_action',
    });
  });

  it('uses one exact current contract result object for Runtime and Pending consumers', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingBlockedCount: 0,
      pendingVersion: 1,
    });
    await waitUntil(() => (client as any).sessionSyncPendingInputServerContract !== null);
    const contract = (client as any).sessionSyncPendingInputServerContract;
    expect(contract).toEqual({
      mode: 'session_sync_v2_pending_input_v1',
      runtimeActivity: 'v2',
      pendingInput: 'v1',
      sessionConnectionEpoch: 1,
      socket: sessionSocketStub,
    });
    expect(setServerContractMock).toHaveBeenCalledWith(contract);
    expect(setServerContractMock.mock.calls[0]?.[0]).toBe(contract);
    materializeNextMock.mockResolvedValueOnce({ didMaterialize: false, localId: null, didWrite: false });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
      .resolves.toEqual({ type: 'no_pending' });
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
  });

  it('performs zero provider input when the current result object is replaced during materialization', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingBlockedCount: 0,
      pendingVersion: 1,
    });
    await waitUntil(() => (client as any).sessionSyncPendingInputServerContract !== null);
    const delivered: unknown[] = [];
    client.onUserMessage((message) => delivered.push(message));
    materializeNextMock.mockImplementationOnce(async () => {
      const current = (client as any).sessionSyncPendingInputServerContract;
      (client as any).sessionSyncPendingInputServerContract = { ...current };
      return {
        didMaterialize: true,
        localId: 'stale-current-local',
        didWrite: true,
        message: {
          id: 'stale-current-message',
          seq: 9,
          localId: 'stale-current-local',
          messageRole: 'user',
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'do not deliver' } } },
          createdAt: 100,
          updatedAt: 101,
        },
      };
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
      .resolves.toEqual({ type: 'retryable_transport' });
    expect(delivered).toEqual([]);
  });

  it('does not report stale authentication after the current result object is replaced', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingBlockedCount: 0,
      pendingVersion: 1,
    });
    await waitUntil(() => (client as any).sessionSyncPendingInputServerContract !== null);
    materializeNextMock.mockImplementationOnce(async () => {
      const current = (client as any).sessionSyncPendingInputServerContract;
      (client as any).sessionSyncPendingInputServerContract = { ...current };
      throw createPendingDeliveryHttpError(401, 'unauthorized');
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
      .resolves.toEqual({ type: 'retryable_transport' });
  });

  it('selects only the released adapter from the identical old-server contract result', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      features: { sharing: { pendingQueueV2: { enabled: true } } },
      capabilities: {},
    }), { status: 200 })));
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (!String(url).includes('/messages/by-local-id/released-local-1')) {
        throw new Error(`Unexpected HTTP GET in released adapter test: ${String(url)}`);
      }
      sessionSocketStub!.trigger('update', {
        id: 'released-materialization-pending-hint', seq: 1, createdAt: 1,
        body: { t: 'pending-changed', sid: 's1', pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 2 },
      });
      return {
        status: 200,
        data: {
          message: {
            id: 'released-message-1',
            seq: 8,
            localId: 'released-local-1',
            sidechainId: null,
            createdAt: 100,
            updatedAt: 101,
            content: {
              t: 'plain',
              v: { role: 'user', content: { type: 'text', text: 'released prompt' } },
            },
          },
        },
      };
    });
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 2,
      pendingBlockedCount: 0,
      pendingVersion: 1,
    }, {
      serverContractMode: 'released',
      sessionSocketEmitWithAck: (event) => event === 'pending-materialize-next'
        ? {
          ok: true,
          didMaterialize: true,
          didWrite: true,
          message: { id: 'released-message-1', seq: 8, localId: 'released-local-1' },
        }
        : { ok: false },
    });
    await waitUntil(() => (client as any).sessionSyncPendingInputServerContract !== null);
    const contract = (client as any).sessionSyncPendingInputServerContract;
    expect(contract.mode).toBe('released_server_v0_2_1');
    expect(setServerContractMock.mock.calls[0]?.[0]).toBe(contract);
    const delivered: unknown[] = [];
    client.onUserMessage((message) => delivered.push(message));

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
      .resolves.toMatchObject({
        type: 'materialized',
        localId: 'released-local-1',
        seq: 8,
      });
    expect(materializeNextMock).not.toHaveBeenCalled();
    expect(delivered).toHaveLength(1);
    expect(client.shouldAttemptPendingMaterialization()).toBe(true);
  });

  it.each([
    ['indeterminate', new Response(JSON.stringify({ invalid: true }), { status: 200 }), { type: 'retryable_transport' }],
    ['auth_failed', new Response('', { status: 401 }), { type: 'auth_failure', statusCode: 401 }],
  ] as const)('performs zero provider input for %s contract evidence', async (_name, featureResponse, expected) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(featureResponse));
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingBlockedCount: 0,
      pendingVersion: 1,
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
      .resolves.toEqual(expected);
    expect(materializeNextMock).not.toHaveBeenCalled();
  });

  it('does not attempt materialization when every queued pending row is blocked', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingBlockedCount: 1,
      pendingVersion: 1,
    });

    expect(client.shouldAttemptPendingMaterialization()).toBe(false);
    await expect(client.materializeNextPendingMessageSafely({
      reconcileWhenEmpty: 'skip',
    })).resolves.toEqual({ type: 'no_pending' });
    expect(materializeNextMock).not.toHaveBeenCalled();
  });


  it('reports an active foreground turn as steerable when the caller owns in-flight steer', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
    });
    await client.sessionTurnLifecycle.beginTurn({ provider: 'claude' });
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'live-steer-local',
      didWrite: true,
      message: {
        id: 'm-live-steer',
        seq: 42,
        localId: 'live-steer-local',
        messageRole: 'user',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'steer now' } } },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    const result = await client.materializeNextPendingMessageSafely({
      reconcileWhenEmpty: 'force',
      activeTurnSteerability: 'steerable',
    });

    expect(materializeNextMock).toHaveBeenCalled();
    expect(result).toEqual({
      type: 'materialized',
      localId: 'live-steer-local',
      seq: 42,
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'steer now' } } },
      createdAt: 1000,
      updatedAt: 1000,
    });
  });

  it('keeps default foreground-ready queued materialization eligible while runtime activity is active', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      runtimeActivityActiveCount: 1,
      runtimeActivityObservedAt: Date.now(),
    });
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'foreground-ready-local',
      didWrite: true,
      message: {
        id: 'm-foreground-ready',
        seq: 43,
        localId: 'foreground-ready-local',
        messageRole: 'user',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'queued prompt' } } },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    expect(client.shouldAttemptPendingMaterialization()).toBe(true);
    await expect(client.materializeNextPendingMessageSafely({
      reconcileWhenEmpty: 'force',
      pendingQueueDeliveryTiming: 'after_foreground_ready',
    } satisfies MaterializeOptionsWithDeliveryTiming)).resolves.toMatchObject({
      type: 'materialized',
      localId: 'foreground-ready-local',
    });
    expect(materializeNextMock).toHaveBeenCalled();
  });

  it('wakes runtime-idle delivery from the durable explicit idle revision exactly once', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      runtimeActivityState: 'active',
      runtimeActivityActiveCount: 1,
      runtimeActivityObservedAt: 9_000,
      runtimeActivityRevision: 4,
    });
    materializeNextMock.mockResolvedValueOnce({
      didMaterialize: false,
      deferredReason: 'waiting_for_runtime_activity',
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1 },
    });

    await expect(client.materializeNextPendingMessageSafely(runtimeIdleMaterializeOptions())).resolves.toEqual({
      type: 'deferred',
      reason: 'waiting_for_runtime_activity',
    });

    const wake = client.waitForMetadataUpdate();
    if (!userSocketStub) throw new Error('missing user socket');
    userSocketStub.trigger('update', {
      id: 'runtime-activity-snapshot-idle',
      createdAt: Date.now(),
      body: {
        t: 'update-session',
        sid: 's1',
        runtimeActivityState: 'idle',
        runtimeActivityActiveCount: 0,
        runtimeActivityObservedAt: 10_000,
        runtimeActivityRevision: 5,
      },
    });

    await expect(wake).resolves.toBe(true);
    expect(client.shouldAttemptPendingMaterialization(runtimeIdleMaterializeOptions())).toBe(true);

    const duplicateWaitAbort = new AbortController();
    let duplicateWake: boolean | null = null;
    const duplicateWait = client.waitForMetadataUpdate(duplicateWaitAbort.signal).then((result) => {
      duplicateWake = result;
    });
    userSocketStub.trigger('update', {
      id: 'runtime-activity-snapshot-idle-duplicate',
      createdAt: Date.now(),
      body: {
        t: 'update-session',
        sid: 's1',
        runtimeActivityState: 'idle',
        runtimeActivityActiveCount: 0,
        runtimeActivityObservedAt: 10_000,
        runtimeActivityRevision: 5,
      },
    });
    await Promise.resolve();
    expect(duplicateWake).toBeNull();
    duplicateWaitAbort.abort();
    await duplicateWait;
    expect(duplicateWake).toBe(false);
  });

  it('wakes after a locally applied timing change broadens ordinary eligibility', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    const snapshot = (timing: 'after_runtime_idle' | 'after_foreground_ready', version: number) => ({
      source: 'network' as const,
      settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: timing }),
      settingsVersion: version,
      loadedAtMs: version,
      settingsSecretsReadKeys: [],
    });
    setActiveAccountSettingsSnapshot(snapshot('after_runtime_idle', 20));
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
    });
    const wake = client.waitForMetadataUpdate();

    setActiveAccountSettingsSnapshot(snapshot('after_foreground_ready', 21));

    await expect(wake).resolves.toBe(true);

    const reverseAbort = new AbortController();
    const reverseWake = client.waitForMetadataUpdate(reverseAbort.signal);
    setActiveAccountSettingsSnapshot(snapshot('after_runtime_idle', 22));
    await Promise.resolve();
    reverseAbort.abort();
    await expect(reverseWake).resolves.toBe(false);
    if (previous) setActiveAccountSettingsSnapshot(previous);
  });

  it('applies a user-scoped account settings update before publishing a following pending wake', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({
        latestTurnStatus: 'completed',
        pendingCount: 0,
        pendingVersion: 0,
      });
      if (!userSocketStub || !sessionSocketStub) throw new Error('missing socket stub');
      userSocketStub.connect();
      const wake = client.waitForMetadataUpdate();

      userSocketStub.trigger('update', {
        id: 'account-settings-v1',
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: {
            content: {
              t: 'encrypted',
              c: encodeBase64(encrypt(accountSettingsCredentialsSecret, 'legacy', {
                sessionPendingQueueDeliveryTiming: 'after_runtime_idle',
              })),
            },
            version: 1,
          },
        },
      });
      sessionSocketStub.trigger('update', {
        id: 'pending-after-settings-v1',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'pending-changed',
          sid: 's1',
          pendingVersion: 1,
          pendingCount: 1,
        },
      });

      await expect(wake).resolves.toBe(true);
      expect(getActiveAccountSettingsSnapshot()).toMatchObject({
        settingsVersion: 1,
        settings: expect.objectContaining({
          sessionPendingQueueDeliveryTiming: 'after_runtime_idle',
        }),
      });
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('force-reconciles stale pending state before publishing an explicit materialization wake', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 0,
      pendingVersion: 0,
    });
    const snapshot = createDeferred<Record<string, unknown>>();
    fetchSnapshotMock.mockClear();
    fetchSnapshotMock.mockReturnValueOnce(snapshot.promise);
    const onWake = vi.fn();
    client.on('pending-eligibility-updated', onWake);

    client.wakePendingMaterialization();

    await vi.waitFor(() => expect(fetchSnapshotMock).toHaveBeenCalledTimes(1));
    expect(onWake).not.toHaveBeenCalled();

    snapshot.resolve({
      latestTurnStatus: 'completed',
      pendingQueueState: {
        known: true,
        pendingCount: 1,
        pendingBlockedCount: 0,
        pendingVersion: 1,
      },
    });

    await vi.waitFor(() => expect(onWake).toHaveBeenCalled());
    expect(client.shouldAttemptPendingMaterialization()).toBe(true);
  });

  it('still publishes an explicit materialization wake when forced reconciliation fails', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 0,
      pendingVersion: 0,
    });
    fetchSnapshotMock.mockClear();
    fetchSnapshotMock.mockRejectedValueOnce(new Error('snapshot unavailable'));
    const onWake = vi.fn();
    client.on('pending-eligibility-updated', onWake);

    client.wakePendingMaterialization();

    await vi.waitFor(() => expect(fetchSnapshotMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(onWake).toHaveBeenCalled());
  });

  it('uses a strict request-only settings refresh for reconnect convergence without the cache-writing bootstrap owner', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      const client = await createClient({
        latestTurnStatus: 'completed',
        pendingCount: 0,
        pendingVersion: 0,
      });
      const get = vi.spyOn(axios, 'get').mockResolvedValueOnce({
        status: 200,
        data: {
          content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
          version: 5,
        },
      } as never);

      await (client as unknown as {
        refreshAccountSettingsFromChangesHint: (version: number | null) => Promise<void>;
      }).refreshAccountSettingsFromChangesHint(5);

      expect(cacheWritingSettingsRefreshMock).not.toHaveBeenCalled();
      expect(get).toHaveBeenCalledWith(
        expect.stringMatching(/\/v2\/account\/settings$/),
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer tok' }),
        }),
      );
      expect(getActiveAccountSettingsSnapshot()).toMatchObject({ settingsVersion: 5 });
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('converges settings on the real user-socket connect before resolving Pending eligibility', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      const response = createDeferred<{
        status: number;
        data: {
          content: { t: 'plain'; v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } };
          version: number;
        };
      }>();
      const get = vi.spyOn(axios, 'get').mockImplementationOnce(() => response.promise as never);
      let wakeResult: boolean | null = null;

      const wake = client.waitForPendingEligibilityUpdate();
      void wake.then((value) => {
        wakeResult = value;
      });
      await waitUntil(() => get.mock.calls.length === 1);

      expect(get).toHaveBeenCalledWith(
        expect.stringMatching(/\/v2\/account\/settings$/),
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer tok' }),
        }),
      );
      expect(wakeResult).toBeNull();

      response.resolve({
        status: 200,
        data: {
          content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
          version: 5,
        },
      });
      await expect(wake).resolves.toBe(true);
      expect(getActiveAccountSettingsSnapshot()).toMatchObject({
        settingsVersion: 5,
        settings: expect.objectContaining({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }),
      });
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('shares one settings convergence when the user and session sockets reconnect together', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      if (!userSocketStub || !sessionSocketStub || !supervisorOnConnected) {
        throw new Error('missing reconnect harness');
      }

      const settingsResponse = createDeferred<{
        status: number;
        data: {
          content: { t: 'plain'; v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } };
          version: number;
        };
      }>();
      const get = vi.spyOn(axios, 'get').mockImplementation((url) => {
        const path = String(url);
        if (path.endsWith('/v2/changes')) {
          return Promise.resolve({
            status: 200,
            data: { changes: [], nextCursor: 1 },
          }) as never;
        }
        if (path.endsWith('/v2/account/settings')) {
          return settingsResponse.promise as never;
        }
        throw new Error(`Unexpected reconnect GET: ${path}`);
      });

      userSocketStub.connected = false;
      userSocketStub.connect.mockImplementation(() => userSocketStub as never);
      const wake = client.waitForPendingEligibilityUpdate();
      let wakeResult: boolean | null = null;
      void wake.then((value) => {
        wakeResult = value;
      });

      const reconnect = Promise.resolve(supervisorOnConnected());
      await waitUntil(() => get.mock.calls.some(([url]) => String(url).endsWith('/v2/account/settings')));
      userSocketStub.connected = true;
      userSocketStub.trigger('connect');
      await Promise.resolve();

      expect(wakeResult).toBeNull();
      settingsResponse.resolve({
        status: 200,
        data: {
          content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
          version: 5,
        },
      });

      await reconnect;
      await expect(wake).resolves.toBe(true);
      expect(get.mock.calls.filter(([url]) => String(url).endsWith('/v2/account/settings'))).toHaveLength(1);
      expect(getActiveAccountSettingsSnapshot()).toMatchObject({
        settingsVersion: 5,
        settings: expect.objectContaining({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }),
      });
      expect((client as unknown as {
        userSocketSettingsConnectionEpoch: number;
        userSocketSettingsConvergedEpoch: number;
      }).userSocketSettingsConvergedEpoch).toBe(
        (client as unknown as { userSocketSettingsConnectionEpoch: number }).userSocketSettingsConnectionEpoch,
      );
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it.each([
    {
      name: 'credential token differs from the session token',
      prepare: () => readCredentialsMock.mockResolvedValueOnce({
        token: 'different-token',
        encryption: { type: 'legacy', secret: accountSettingsCredentialsSecret },
      }),
      accountId: 'account-1',
    },
    {
      name: 'payload account differs from the authenticated account',
      prepare: () => {},
      accountId: 'different-account',
    },
  ])('fails closed when live settings binding is invalid: $name', async ({ prepare, accountId }) => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      (client as unknown as { accountIdPromise: Promise<string> }).accountIdPromise = Promise.resolve('account-1');
      if (!userSocketStub) throw new Error('missing user socket stub');
      userSocketStub.connect();
      prepare();

      userSocketStub.trigger('update', {
        id: `binding-${accountId}`,
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: accountId,
          settingsV2: {
            content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
            version: 1,
          },
        },
      });

      await waitUntil(() => (client as unknown as { accountSettingsSyncBarrier: Promise<boolean> | null })
        .accountSettingsSyncBarrier !== null);
      await (client as unknown as { accountSettingsSyncBarrier: Promise<boolean> }).accountSettingsSyncBarrier;
      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(0);
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('invalidates an older in-flight live apply when a malformed successor arrives', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      (client as unknown as { accountIdPromise: Promise<string> }).accountIdPromise = Promise.resolve('account-1');
      if (!userSocketStub) throw new Error('missing user socket stub');
      userSocketStub.connect();
      const credentials = createDeferred<{
        token: string;
        encryption: { type: 'legacy'; secret: Uint8Array };
      }>();
      readCredentialsMock.mockImplementationOnce(() => credentials.promise);

      userSocketStub.trigger('update', {
        id: 'settings-valid-v1',
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: {
            content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
            version: 1,
          },
        },
      });
      await waitUntil(() => readCredentialsMock.mock.calls.length > 0);
      userSocketStub.trigger('update', {
        id: 'settings-malformed-v2',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: { content: { t: 'encrypted', c: '' }, version: 2 },
        },
      });
      credentials.resolve({
        token: 'tok',
        encryption: { type: 'legacy', secret: accountSettingsCredentialsSecret },
      });

      await Promise.resolve();
      await waitUntil(() => readCredentialsMock.mock.results[0]?.type === 'return');
      await new Promise((resolve) => setImmediate(resolve));
      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(0);
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('does not let an older live settings version invalidate a newer in-flight apply', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      if (!userSocketStub) throw new Error('missing user socket stub');
      userSocketStub.connect();
      const newerCredentials = createDeferred<{
        token: string;
        encryption: { type: 'legacy'; secret: Uint8Array };
      }>();
      readCredentialsMock.mockImplementationOnce(() => newerCredentials.promise);

      userSocketStub.trigger('update', {
        id: 'settings-newer-v5',
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: {
            content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
            version: 5,
          },
        },
      });
      await waitUntil(() => readCredentialsMock.mock.calls.length > 0);
      userSocketStub.trigger('update', {
        id: 'settings-older-v4',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: {
            content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_foreground_ready' } },
            version: 4,
          },
        },
      });
      newerCredentials.resolve({
        token: 'tok',
        encryption: { type: 'legacy', secret: accountSettingsCredentialsSecret },
      });

      await waitUntil(() => getActiveAccountSettingsSnapshot()?.settingsVersion === 5);
      expect(getActiveAccountSettingsSnapshot()).toMatchObject({
        settingsVersion: 5,
        settings: expect.objectContaining({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }),
      });
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('requires the real user socket to remain connected before a live settings commit', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      (client as unknown as { accountIdPromise: Promise<string> }).accountIdPromise = Promise.resolve('account-1');
      if (!userSocketStub) throw new Error('missing user socket stub');
      userSocketStub.connect();
      const credentials = createDeferred<{
        token: string;
        encryption: { type: 'legacy'; secret: Uint8Array };
      }>();
      readCredentialsMock.mockImplementationOnce(() => credentials.promise);

      userSocketStub.trigger('update', {
        id: 'settings-before-disconnect',
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: {
            content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
            version: 1,
          },
        },
      });
      await waitUntil(() => readCredentialsMock.mock.calls.length > 0);
      userSocketStub.disconnect();
      credentials.resolve({
        token: 'tok',
        encryption: { type: 'legacy', secret: accountSettingsCredentialsSecret },
      });

      await new Promise((resolve) => setImmediate(resolve));
      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(0);
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('publishes one broaden wake when queued live settings updates finish with broader eligibility', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }),
        settingsVersion: 20,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({
        latestTurnStatus: 'completed',
        pendingCount: 1,
        pendingVersion: 1,
      });
      if (!userSocketStub) throw new Error('missing user socket stub');
      userSocketStub.connect();
      const wake = client.waitForMetadataUpdate();
      const foregroundSettingsContent = {
        t: 'encrypted' as const,
        c: encodeBase64(encrypt(accountSettingsCredentialsSecret, 'legacy', {
          sessionPendingQueueDeliveryTiming: 'after_foreground_ready',
        })),
      };

      userSocketStub.trigger('update', {
        id: 'account-settings-v21',
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: { content: foregroundSettingsContent, version: 21 },
        },
      });
      userSocketStub.trigger('update', {
        id: 'account-settings-v22',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: { content: foregroundSettingsContent, version: 22 },
        },
      });

      await expect(Promise.race([
        wake,
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
      ])).resolves.toBe(true);
      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(22);

      const duplicateWaitAbort = new AbortController();
      const duplicateWait = client.waitForMetadataUpdate(duplicateWaitAbort.signal);
      let duplicateWake: boolean | null = null;
      void duplicateWait.then((value) => {
        duplicateWake = value;
      });
      await Promise.resolve();
      expect(duplicateWake).toBeNull();
      duplicateWaitAbort.abort();
      await expect(duplicateWait).resolves.toBe(false);
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('does not publish a Pending eligibility wake when live settings narrow ordinary delivery', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      vi.spyOn(axios, 'get').mockResolvedValueOnce({
        status: 200,
        data: {
          content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_foreground_ready' } },
          version: 1,
        },
      } as never);
      await expect(client.waitForPendingEligibilityUpdate()).resolves.toBe(true);
      if (!userSocketStub) throw new Error('missing user socket stub');

      const abort = new AbortController();
      const wake = client.waitForPendingEligibilityUpdate(abort.signal);
      userSocketStub.trigger('update', {
        id: 'account-settings-narrow-v2',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: {
            content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
            version: 2,
          },
        },
      });
      await waitUntil(() => getActiveAccountSettingsSnapshot()?.settingsVersion === 2);
      abort.abort();

      await expect(wake).resolves.toBe(false);
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('releases a fail-closed Pending hint after malformed settings and retries convergence on the same socket', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      const get = vi.spyOn(axios, 'get').mockResolvedValueOnce({
        status: 200,
        data: {
          content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_foreground_ready' } },
          version: 1,
        },
      } as never);
      await expect(client.waitForPendingEligibilityUpdate()).resolves.toBe(true);
      if (!userSocketStub || !sessionSocketStub) throw new Error('missing socket stub');

      const failedWake = client.waitForPendingEligibilityUpdate();
      userSocketStub.trigger('update', {
        id: 'account-settings-malformed-v2-recovery',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: { content: { t: 'encrypted', c: '' }, version: 2 },
        },
      });
      sessionSocketStub.trigger('update', {
        id: 'pending-after-malformed-settings',
        seq: 3,
        createdAt: Date.now(),
        body: {
          t: 'pending-changed',
          sid: 's1',
          pendingVersion: 1,
          pendingCount: 1,
        },
      });
      await expect(Promise.race([
        failedWake,
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
      ])).resolves.toBe(true);

      get.mockResolvedValueOnce({
        status: 200,
        data: {
          content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
          version: 3,
        },
      } as never);
      await expect(client.waitForPendingEligibilityUpdate()).resolves.toBe(true);
      expect(get).toHaveBeenCalledTimes(2);
      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(3);
      expect((client as unknown as { accountSettingsSyncBarrier: Promise<boolean> | null })
        .accountSettingsSyncBarrier).toBeNull();
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it.each([
    {
      name: 'malformed payload',
      prepare: () => {},
      settingsV2: { content: { t: 'encrypted', c: '' }, version: 1 },
    },
    {
      name: 'missing credentials',
      prepare: () => readCredentialsMock.mockResolvedValueOnce(null),
      settingsV2: { content: { t: 'plain', v: {} }, version: 1 },
    },
  ])('preserves verdict-free wakes and unrelated updates after a failed live settings update: $name', async ({ prepare, settingsV2 }) => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({
        latestTurnStatus: 'completed',
        pendingCount: 0,
        pendingVersion: 0,
      });
      if (!userSocketStub || !sessionSocketStub) throw new Error('missing socket stub');
      userSocketStub.connect();
      const wake = client.waitForMetadataUpdate();
      const unrelatedUpdates: unknown[] = [];
      client.on('message', (message) => unrelatedUpdates.push(message));
      prepare();

      userSocketStub.trigger('update', {
        id: 'account-settings-failed',
        seq: 1,
        createdAt: Date.now(),
        body: { t: 'update-account', id: 'account-1', settingsV2 },
      });
      userSocketStub.trigger('update', {
        id: 'unrelated-automation-update',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'automation-upsert',
          automationId: 'automation-1',
          version: 1,
          enabled: true,
          updatedAt: Date.now(),
        },
      });
      sessionSocketStub.trigger('update', {
        id: 'pending-after-failed-settings',
        seq: 3,
        createdAt: Date.now(),
        body: {
          t: 'pending-changed',
          sid: 's1',
          pendingVersion: 1,
          pendingCount: 1,
        },
      });

      await waitUntil(() => (client as unknown as { accountSettingsSyncBarrier: Promise<boolean> | null })
        .accountSettingsSyncBarrier !== null);
      await (client as unknown as { accountSettingsSyncBarrier: Promise<boolean> }).accountSettingsSyncBarrier;
      await waitUntil(() => unrelatedUpdates.length === 1);
      expect(unrelatedUpdates).toHaveLength(1);
      await expect(wake).resolves.toBe(true);
      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(0);
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('preserves unrelated update-session state when a live settings update cannot be applied', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({
        latestTurnStatus: 'completed',
        pendingCount: 1,
        pendingVersion: 1,
        runtimeActivityState: 'active',
        runtimeActivityActiveCount: 1,
        runtimeActivityObservedAt: 10,
        runtimeActivityRevision: 1,
      });
      if (!userSocketStub || !sessionSocketStub) throw new Error('missing socket stub');
      userSocketStub.connect();
      const metadataWake = client.waitForMetadataUpdate();
      const pendingWakeSeqBefore = (client as unknown as { pendingWakeSeq: number }).pendingWakeSeq;
      materializeNextMock.mockImplementationOnce(async (params) => {
        expect(params).toMatchObject({ deliveryTiming: 'after_runtime_idle' });
        expect(params.expectedRuntimeActivityRevision).toBeUndefined();
        return {
          didMaterialize: false,
          deferredReason: 'waiting_for_runtime_activity',
          pendingQueueState: {
            known: true,
            pendingCount: 1,
            pendingBlockedCount: 0,
            pendingVersion: 1,
          },
        };
      });

      userSocketStub.trigger('update', {
        id: 'account-settings-decrypt-failed',
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: { content: { t: 'encrypted', c: '' }, version: 1 },
        },
      });
      sessionSocketStub.trigger('update', {
        id: 'mixed-session-state-after-failed-settings',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'update-session',
          sid: 's1',
          metadata: {
            version: 10,
            value: JSON.stringify({ path: '/synthetic/live-settings-state-preserved' }),
          },
          runtimeActivityState: 'idle',
          runtimeActivityActiveCount: 0,
          runtimeActivityObservedAt: 20,
          runtimeActivityRevision: 2,
        },
      });

      await waitUntil(() => (client as unknown as { accountSettingsSyncBarrier: Promise<boolean> | null })
        .accountSettingsSyncBarrier !== null);
      await (client as unknown as { accountSettingsSyncBarrier: Promise<boolean> }).accountSettingsSyncBarrier;
      await Promise.resolve();

      expect((client as unknown as { metadata: { path?: string } | null }).metadata?.path)
        .toBe('/synthetic/live-settings-state-preserved');
      await expect(metadataWake).resolves.toBe(true);
      expect((client as unknown as { runtimeActivityProjection: { runtimeActivityState?: string } })
        .runtimeActivityProjection.runtimeActivityState).toBe('idle');
      expect((client as unknown as { pendingWakeSeq: number }).pendingWakeSeq).toBe(pendingWakeSeqBefore + 1);
      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(0);
      await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
        .resolves.toEqual({ type: 'deferred', reason: 'waiting_for_runtime_activity' });
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('keeps an explicit steer eligible after a live settings update cannot be applied', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({
        latestTurnStatus: 'in_progress',
        pendingCount: 0,
        pendingVersion: 0,
      });
      if (!userSocketStub || !sessionSocketStub) throw new Error('missing socket stub');
      userSocketStub.connect();
      const pendingWake = client.waitForMetadataUpdate();
      const delivered: Array<{ info?: { pendingProviderAction?: string } }> = [];
      client.onUserMessage((_message, info) => delivered.push({ info }));

      userSocketStub.trigger('update', {
        id: 'account-settings-decrypt-failed-before-steer',
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: { content: { t: 'encrypted', c: '' }, version: 1 },
        },
      });
      sessionSocketStub.trigger('update', {
        id: 'explicit-steer-after-failed-settings',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'pending-changed',
          sid: 's1',
          pendingVersion: 1,
          pendingCount: 1,
        },
      });

      await expect(Promise.race([
        pendingWake,
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
      ])).resolves.toBe(true);
      materializeNextMock.mockImplementationOnce(async (params) => {
        expect(params).toMatchObject({
          deliveryTiming: 'after_runtime_idle',
          foregroundState: 'active_steerable',
        });
        const result = createProviderDeliveryMaterializeResult('explicit-steer-local', 2);
        return {
          ...result,
          pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 2 },
          message: { ...result.message, providerAction: 'steer' as const, requestedAction: { v: 1 as const, kind: 'steer_now' as const } },
        };
      });

      await expect(client.materializeNextPendingMessageSafely({
        reconcileWhenEmpty: 'force',
        activeTurnSteerability: 'steerable',
      })).resolves.toMatchObject({ type: 'materialized', localId: 'explicit-steer-local' });
      expect(delivered).toEqual([{ info: expect.objectContaining({ pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_now' } }) }]);
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('releases canonical local custody after a current server requeues a conditional steer', async () => {
    const client = await createClient({
      latestTurnStatus: 'in_progress',
      pendingCount: 1,
      pendingVersion: 1,
    });
    const localId = 'conditional-steer-current-server';
    const materialized = createProviderDeliveryMaterializeResult(localId);
    materializeNextMock.mockResolvedValueOnce({
      ...materialized,
      message: {
        ...materialized.message,
        requestedAction: { v: 1 as const, kind: 'steer_if_active' as const },
        providerAction: 'steer' as const,
      },
    });
    blockPendingDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 3 },
    });

    await expect(client.materializeNextPendingMessageSafely({
      reconcileWhenEmpty: 'force',
      activeTurnSteerability: 'steerable',
    })).resolves.toMatchObject({ type: 'materialized', localId });
    await expect(client.blockPendingMessageDelivery({
      localIds: [localId],
      reason: 'steering_unavailable',
      providerEffect: 'none',
    })).resolves.toBe(true);

    expect(blockPendingDeliveryMock).toHaveBeenCalledWith({
      token: 'tok',
      sessionId: 's1',
      localId,
      reason: 'conditional_steer_unavailable',
    });
    expect((client as any).canonicalPendingDeliveryByLocalId.has(localId)).toBe(false);
    expect((client as any).pendingQueueMaterializedLocalIds.has(localId)).toBe(false);
    expect((client as any).agentQueueEchoSuppressedLocalIds.has(localId)).toBe(false);
  });

  it('does not reopen local delivery when an older server degrades the settlement to a strict block', async () => {
    const client = await createClient({
      latestTurnStatus: 'in_progress',
      pendingCount: 1,
      pendingVersion: 1,
    });
    const localId = 'conditional-steer-legacy-server';
    const materialized = createProviderDeliveryMaterializeResult(localId);
    materializeNextMock.mockResolvedValueOnce({
      ...materialized,
      message: {
        ...materialized.message,
        requestedAction: { v: 1 as const, kind: 'steer_if_active' as const },
        providerAction: 'steer' as const,
      },
    });
    blockPendingDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 3 },
      usedLegacySteeringUnavailableFallback: true,
    });

    await client.materializeNextPendingMessageSafely({
      reconcileWhenEmpty: 'force',
      activeTurnSteerability: 'steerable',
    });
    await expect(client.blockPendingMessageDelivery({
      localIds: [localId],
      reason: 'steering_unavailable',
      providerEffect: 'none',
    })).resolves.toBe(true);

    expect((client as any).canonicalPendingDeliveryByLocalId.has(localId)).toBe(false);
    expect((client as any).pendingQueueMaterializedLocalIds.has(localId)).toBe(false);
    expect((client as any).agentQueueEchoSuppressedLocalIds.has(localId)).toBe(true);
  });

  it('lets an unresolved steer claim leave the next steer to the server claim rule', async () => {
    const client = await createClient({
      latestTurnStatus: 'in_progress',
      pendingCount: 3,
      pendingVersion: 1,
    });
    const claimWithProviderAction = async (localId: string, providerAction: 'steer' | 'send') => {
      const materialized = createProviderDeliveryMaterializeResult(localId);
      materializeNextMock.mockResolvedValueOnce({
        ...materialized,
        pendingQueueState: { known: true, pendingCount: 3, pendingBlockedCount: 0, pendingVersion: 2 },
        message: {
          ...materialized.message,
          requestedAction: { v: 1 as const, kind: providerAction === 'steer' ? 'steer_if_active' as const : 'enqueue' as const },
          providerAction,
        },
      });
      await expect(client.materializeNextPendingMessageSafely({
        reconcileWhenEmpty: 'force',
        activeTurnSteerability: 'steerable',
      })).resolves.toMatchObject({ type: 'materialized', localId });
    };

    // The provider queues steers natively, so an unaccepted steer does not hold back the next one.
    await claimWithProviderAction('held-steer', 'steer');
    expect(client.shouldAttemptPendingMaterialization({ activeTurnSteerability: 'steerable' })).toBe(true);

    // Any other unresolved claim keeps one provider invocation at a time.
    await claimWithProviderAction('held-send', 'send');
    expect(client.shouldAttemptPendingMaterialization({ activeTurnSteerability: 'steerable' })).toBe(false);
  });

  it('preserves unresolved-head backpressure instead of reporting no pending work', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 2,
      pendingBlockedCount: 0,
      pendingVersion: 7,
    });
    materializeNextMock.mockResolvedValueOnce({
      didMaterialize: false,
      deferredReason: 'waiting_for_predecessor',
      pendingQueueState: {
        known: true,
        pendingCount: 2,
        pendingBlockedCount: 0,
        pendingVersion: 7,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({
      reconcileWhenEmpty: 'force',
    })).resolves.toEqual({
      type: 'deferred',
      reason: 'waiting_for_predecessor',
    });
  });

  it('returns typed retryable transport without arming a client retry timer', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const client = await createClient({
      latestTurnStatus: 'in_progress',
      pendingCount: 1,
      pendingVersion: 1,
    });
    await client.sessionTurnLifecycle.beginTurn({ provider: 'claude', observedAt: Date.now() });
    const transportFailure = new PendingQueueMaterializationTransportAmbiguousError(
      new Error('materialize acknowledgement timed out'),
    );
    materializeNextMock
      .mockRejectedValueOnce(transportFailure)
      .mockResolvedValueOnce({
        didMaterialize: true,
        didWrite: true,
        localId: 'local-retry',
        message: {
          seq: 10,
          localId: 'local-retry',
          messageRole: 'user',
          content: { role: 'user', content: { type: 'text', text: 'retry wake' } },
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        pendingQueueState: {
          known: true,
          pendingCount: 0,
          pendingBlockedCount: 0,
          pendingVersion: 2,
        },
      });

    if (!userSocketStub) throw new Error('missing user socket');
    userSocketStub.trigger('update', {
      id: 'pending-changed-retry',
      createdAt: Date.now(),
      body: {
        t: 'pending-changed',
        sid: 's1',
        pendingCount: 1,
        pendingVersion: 1,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({
      activeTurnSteerability: 'steerable',
    })).resolves.toEqual({ type: 'retryable_transport', retryAfterMs: 250 });
    expect(infoFileSpy).toHaveBeenCalledWith(
      '[pendingQueue] materialize request failed',
      expect.objectContaining({
        sessionId: 's1',
        error: expect.objectContaining({
          code: 'pending_queue_materialization_transport_ambiguous',
          diagnosticCode: 'pending_queue_materialization_transport_failure',
          classification: 'transport_failure',
          cause: expect.objectContaining({ message: 'materialize acknowledgement timed out' }),
        }),
      }),
    );
    expect(infoFileSpy.mock.calls.filter(([event]) => event === '[pendingQueue] materialize request failed')).toHaveLength(1);
    expect((client as unknown as { pendingMaterializeRetryWakeTimer?: unknown }).pendingMaterializeRetryWakeTimer)
      .toBeUndefined();

    await vi.advanceTimersByTimeAsync(250);
    expect(materializeNextMock).toHaveBeenCalledTimes(1);

    await expect(client.materializeNextPendingMessageSafely({
      activeTurnSteerability: 'steerable',
    })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'local-retry',
      seq: 10,
    });
    expect(client.sessionTurnLifecycle.hasActiveTurn()).toBe(true);
    expect(materializeNextMock).toHaveBeenCalledTimes(2);
  });

  it('identifies the server-claim subphase before awaiting an unsettled materialization transport', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingBlockedCount: 0,
      pendingVersion: 1,
    });
    await waitForCurrentPendingInputContract(client);
    const transport = createDeferred<{
      didMaterialize: false;
      localId: null;
      didWrite: false;
    }>();
    materializeNextMock.mockImplementationOnce(async () => await transport.promise);
    const observedPhases: string[] = [];
    const pending = client.materializeNextPendingMessageSafely({
      reconcileWhenEmpty: 'force',
      onDiagnosticPhase: (phase) => observedPhases.push(phase),
    });

    try {
      await vi.waitFor(() => expect(materializeNextMock).toHaveBeenCalledTimes(1));
      expect(observedPhases.at(-1)).toBe('materialize.server_claim');
    } finally {
      transport.resolve({ didMaterialize: false, localId: null, didWrite: false });
      await pending;
    }
  });

  it('keeps diagnostic callback failures outside pending materialization behavior', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingBlockedCount: 0,
      pendingVersion: 1,
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce({
      didMaterialize: false,
      localId: null,
      didWrite: false,
    });

    await expect(client.materializeNextPendingMessageSafely({
      reconcileWhenEmpty: 'force',
      onDiagnosticPhase: () => {
        throw new Error('diagnostic callback failed');
      },
    })).resolves.toEqual({ type: 'no_pending' });
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
  });

  it('passes runtime-idle delivery timing to server materialization when locally eligible', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      runtimeActivityActiveCount: 0,
      runtimeActivityObservedAt: null,
    });
    materializeNextMock.mockResolvedValue({
      didMaterialize: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1 },
    });

    await expect(client.materializeNextPendingMessageSafely(runtimeIdleMaterializeOptions())).resolves.toEqual({
      type: 'no_pending',
    });
    expect(materializeNextMock).toHaveBeenCalledWith(expect.objectContaining({
      deliveryTiming: 'after_runtime_idle',
    }));
  });

  it('ignores inert continuation recovery metadata when deciding pending materialization', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: {
        sessionContinuationRecoveryV1: {
          v: 1,
          attemptsById: {
            'generation-1:restart-1': {
              v: 1,
              attemptId: 'generation-1:restart-1',
              status: 'pending_provider_context',
              failureAtMs: 100,
              updatedAtMs: 110,
              resumePromptMode: 'standard',
            },
          },
        },
      },
    });

    expect(client.shouldAttemptPendingMaterialization()).toBe(true);
  });

  it('canonical turn cancellation also unblocks materialization', async () => {
    const client = await createClient({
      latestTurnStatus: 'in_progress',
      pendingCount: 1,
      pendingVersion: 1,
    });

    await client.sessionTurnLifecycle.beginTurn({ provider: 'claude' });
    await client.sessionTurnLifecycle.cancelTurn({ provider: 'claude' });
    expect(client.shouldAttemptPendingMaterialization()).toBe(true);
  });

  it('drains the next row after a newer local turn end despite an older in-progress snapshot', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(2_000);
    const client = await createClient({
      latestTurnStatus: 'in_progress',
      latestTurnStatusObservedAt: 1_000,
      pendingCount: 1,
      pendingVersion: 1,
    });
    await waitForCurrentPendingInputContract(client);
    client.onUserMessage(() => {});
    await client.sessionTurnLifecycle.beginTurn({ provider: 'claude' });

    fetchSnapshotMock.mockResolvedValue({
      latestTurnStatus: 'in_progress',
      latestTurnStatusObservedAt: 1_500,
      pendingQueueState: {
        known: true,
        pendingCount: 1,
        pendingBlockedCount: 0,
        pendingVersion: 1,
      },
    });
    await client.sessionTurnLifecycle.completeTurn({ provider: 'claude' });
    await client.reconcilePendingQueueState({ force: true });

    const materialized = createProviderDeliveryMaterializeResult('turn-end-neighbor');
    materializeNextMock.mockResolvedValueOnce({
      ...materialized,
      message: {
        ...materialized.message,
        providerAction: 'send' as const,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
      .resolves.toMatchObject({ type: 'materialized', localId: 'turn-end-neighbor' });
    expect(materializeNextMock).toHaveBeenCalledWith(expect.objectContaining({
      foregroundState: 'ready',
    }));
    nowSpy.mockRestore();
  });

  it.each([
    {
      label: 'an in-progress snapshot without an observation timestamp',
      initialObservedAt: 2_000,
      snapshotObservedAt: undefined,
      expectedForegroundState: 'ready',
    },
    {
      label: 'a genuinely newer in-progress snapshot',
      initialObservedAt: 1_000,
      snapshotObservedAt: 2_000,
      expectedForegroundState: 'active_unsteerable',
    },
  ] as const)('treats $label monotonically', async ({
    initialObservedAt,
    snapshotObservedAt,
    expectedForegroundState,
  }) => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      latestTurnStatusObservedAt: initialObservedAt,
      pendingCount: 1,
      pendingVersion: 1,
    });
    await waitForCurrentPendingInputContract(client);
    client.onUserMessage(() => {});
    fetchSnapshotMock.mockResolvedValue({
      latestTurnStatus: 'in_progress',
      ...(snapshotObservedAt !== undefined
        ? { latestTurnStatusObservedAt: snapshotObservedAt }
        : {}),
      pendingQueueState: {
        known: true,
        pendingCount: 1,
        pendingBlockedCount: 0,
        pendingVersion: 1,
      },
    });
    await client.reconcilePendingQueueState({ force: true });

    const materialized = createProviderDeliveryMaterializeResult(`monotonic-${expectedForegroundState}`);
    materializeNextMock.mockResolvedValueOnce({
      ...materialized,
      message: {
        ...materialized.message,
        providerAction: 'send' as const,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
      .resolves.toMatchObject({ type: 'materialized' });
    expect(materializeNextMock).toHaveBeenCalledWith(expect.objectContaining({
      foregroundState: expectedForegroundState,
    }));
  });

  it('wakes pending consumers on turn completion (metadata-updated)', async () => {
    const client = await createClient({
      latestTurnStatus: 'in_progress',
      pendingCount: 1,
      pendingVersion: 1,
    });

    await client.sessionTurnLifecycle.beginTurn({ provider: 'claude' });

    let woke = 0;
    client.on('metadata-updated', () => {
      woke += 1;
    });
    await client.sessionTurnLifecycle.completeTurn({ provider: 'claude' });
    expect(woke).toBeGreaterThanOrEqual(1);
  });

  it('reconciles a stale-empty pending count on turn completion (lost-nudge recovery)', async () => {
    const client = await createClient({
      latestTurnStatus: 'in_progress',
      pendingCount: 0,
      pendingVersion: 0,
    });

    await client.sessionTurnLifecycle.beginTurn({ provider: 'claude' });
    fetchSnapshotMock.mockClear();
    await client.sessionTurnLifecycle.completeTurn({ provider: 'claude' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchSnapshotMock).toHaveBeenCalled();
  });

  it('reports pending queue reconciliation changes when only the blocked count changes', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 2,
      pendingBlockedCount: 0,
      pendingVersion: 7,
    });
    fetchSnapshotMock.mockResolvedValueOnce({
      pendingQueueState: {
        known: true,
        pendingCount: 2,
        pendingBlockedCount: 1,
        pendingVersion: 7,
      },
    });

    await expect(client.reconcilePendingQueueState({ force: true })).resolves.toBe(true);
  });

  it('does not infer provider acceptance and re-enters the canonical claim owner', async () => {
    const client = await createClient({
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 42 },
    });
    listProviderDeliveryLocalIdsMock.mockResolvedValueOnce(['delivering-local']);
    materializeNextMock.mockResolvedValueOnce({
      didMaterialize: false,
      localId: null,
      didWrite: false,
      deferredReason: 'waiting_for_predecessor',
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1 },
    });

    const result = await client.materializeNextPendingMessageSafely({
      reconcileWhenEmpty: 'force',
    });

    expect(resolveAcceptedPendingDeliveryMock).not.toHaveBeenCalled();
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ type: 'deferred', reason: 'waiting_for_predecessor' });
  });

  it('always requests the current canonical provider-delivery state', async () => {
    const client = await createClient({
      pendingCount: 1,
      pendingVersion: 1,
    });
    materializeNextMock.mockResolvedValue({
      didMaterialize: false,
      localId: null,
      didWrite: false,
    });

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });

    expect(materializeNextMock).toHaveBeenCalledWith(expect.objectContaining({
      deliveryStateOptIn: true,
    }));
  });
  it('ignores provider acceptance that is not tied to a canonical materialized claim', async () => {
    const client = await createClient({
      pendingCount: 0,
      pendingVersion: 0,
    });

    confirmProviderInputAccepted(client, 'prompt-late-seq');

    expect(hasProviderInputAcceptance(client, 'prompt-late-seq')).toBe(false);
    expect(resolveAcceptedPendingDeliveryMock).not.toHaveBeenCalled();

    triggerCommittedUserMessage({ seq: 740, localId: 'prompt-late-seq' });

    expect(hasProviderInputAcceptance(client, 'prompt-late-seq')).toBe(false);
    expect(resolveAcceptedPendingDeliveryMock).not.toHaveBeenCalled();
  });

  it('resolves server-owned provider delivery after provider acceptance', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    client.onUserMessage(() => {});
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'new-server-local',
      didWrite: true,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: 'm-new-server',
        seq: 43,
        localId: 'new-server-local',
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'new server prompt' },
            localId: 'new-server-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    const result = await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    expect((result as any).deliveryState).toEqual(deliveryState);

    confirmProviderInputAccepted(client, 'new-server-local');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledWith({
      socket: sessionSocketStub,
      sessionId: 's1',
      localId: 'new-server-local',
    });
    expect(hasProviderInputAcceptance(client, 'new-server-local')).toBe(true);
  });

  it('retries only the exact accepted settlement at typed 503 delay without changing socket health', async () => {
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    resolveAcceptedPendingDeliveryMock
      .mockRejectedValueOnce(new PendingQueueAcceptedSettlementError(
        'transaction-unavailable',
        1_250,
        'req-accepted-busy',
      ))
      .mockResolvedValueOnce({
        didResolve: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
      });
    materializeNextMock.mockResolvedValueOnce({
      didMaterialize: true,
      localId: 'watermark-held-local',
      didWrite: true,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: 'm-watermark-held',
        seq: 43,
        localId: 'watermark-held-local',
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'watermark held prompt' },
            localId: 'watermark-held-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'watermark-held-local',
      deliveryState,
    });

    vi.useFakeTimers();
    catchUpMock.mockClear();
    fetchSnapshotMock.mockClear();
    listProviderDeliveryLocalIdsMock.mockClear();
    listDeliveryStatusesMock.mockClear();
    enqueueSessionTurnMock.mockClear();
    supervisorReportProbeResultMock.mockClear();
    sessionSocketStub?.connect.mockClear();
    sessionSocketStub?.disconnect.mockClear();
    sessionSocketStub?.close.mockClear();
    userSocketStub?.connect.mockClear();
    userSocketStub?.disconnect.mockClear();
    userSocketStub?.close.mockClear();

    confirmProviderInputAccepted(client, 'watermark-held-local');
    await vi.advanceTimersByTimeAsync(0);

    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);
    expect(supervisorReportProbeResultMock).not.toHaveBeenCalled();
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
    expect(catchUpMock).not.toHaveBeenCalled();
    expect(fetchSnapshotMock).not.toHaveBeenCalled();
    expect(listProviderDeliveryLocalIdsMock).not.toHaveBeenCalled();
    expect(listDeliveryStatusesMock).not.toHaveBeenCalled();
    expect(enqueueSessionTurnMock).not.toHaveBeenCalled();
    expect(sessionSocketStub?.connect).not.toHaveBeenCalled();
    expect(sessionSocketStub?.disconnect).not.toHaveBeenCalled();
    expect(sessionSocketStub?.close).not.toHaveBeenCalled();
    expect(userSocketStub?.connect).not.toHaveBeenCalled();
    expect(userSocketStub?.disconnect).not.toHaveBeenCalled();
    expect(userSocketStub?.close).not.toHaveBeenCalled();
    expect(infoFileSpy).toHaveBeenCalledWith(
      '[pendingQueue] accepted provider delivery settlement retry scheduled',
      expect.objectContaining({ localId: 'watermark-held-local', retryAfterMs: 1_250 }),
    );
    expect(warnSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_249);
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(2);
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenLastCalledWith({
      socket: sessionSocketStub,
      sessionId: 's1',
      localId: 'watermark-held-local',
    });
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
    expect(catchUpMock).not.toHaveBeenCalled();
    expect(fetchSnapshotMock).not.toHaveBeenCalled();
    expect(listProviderDeliveryLocalIdsMock).not.toHaveBeenCalled();
    expect(listDeliveryStatusesMock).not.toHaveBeenCalled();
    expect(enqueueSessionTurnMock).not.toHaveBeenCalled();
    expect(supervisorReportProbeResultMock).not.toHaveBeenCalled();
    expect(sessionSocketStub?.connect).not.toHaveBeenCalled();
    expect(sessionSocketStub?.disconnect).not.toHaveBeenCalled();
    expect(sessionSocketStub?.close).not.toHaveBeenCalled();
    expect(infoFileSpy).toHaveBeenCalledWith(
      '[pendingQueue] accepted provider delivery settlement retry scheduled',
      expect.objectContaining({ localId: 'watermark-held-local', retryAfterMs: 1_250 }),
    );
    expect(warnSpy).not.toHaveBeenCalled();

  });

  it('settles an already accepted delivery during runtime termination while the session remains open', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('runtime-fenced-settlement'));
    resolveAcceptedPendingDeliveryMock
      .mockRejectedValueOnce(new PendingQueueAcceptedSettlementError('transaction-unavailable', 1_250))
      .mockResolvedValueOnce({
        didResolve: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
        message: { localId: 'runtime-fenced-settlement', seq: 42 },
      });

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    vi.useFakeTimers();
    confirmProviderInputAccepted(client, 'runtime-fenced-settlement');
    await vi.advanceTimersByTimeAsync(0);
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);

    client.beginRuntimeTermination();
    await vi.advanceTimersByTimeAsync(1_250);

    expect(client.getCommittedUserMessageSeq('runtime-fenced-settlement')).toBe(42);
  });

  it('rejoins the same operation after a socket ACK timeout without granting unrelated wakes retry authority', async () => {
    const actualTransport = await vi.importActual<typeof import('./pendingQueueV2Transport')>('./pendingQueueV2Transport');
    resolveAcceptedPendingDeliveryMock.mockImplementation(actualTransport.resolveAcceptedPendingQueueV2Delivery);
    const settlementLocalIds: unknown[] = [];
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    }, {
      // The real transport constructs and parses ACKs; only the socket boundary is fake.
      sessionSocketEmitWithAck: (event, payload) => {
        if (event !== 'pending-delivery-accepted-v1') return { ok: true };
        settlementLocalIds.push((payload as { localId?: unknown }).localId);
        if (settlementLocalIds.length === 1) throw new Error('operation has timed out');
        return {
          ok: true, didResolve: false,
          pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3,
          message: {
            id: 'committed-ack-timeout-settlement',
            seq: 43,
            localId: 'ack-timeout-settlement',
            messageRole: 'user',
            content: createProviderDeliveryMaterializeResult('ack-timeout-settlement').message.content,
            createdAt: 1000,
            updatedAt: 1000,
          },
        } satisfies AcceptedPendingSettlementResponseV1;
      },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('ack-timeout-settlement'));

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    vi.useFakeTimers();
    confirmProviderInputAccepted(client, 'ack-timeout-settlement');
    await vi.advanceTimersByTimeAsync(0);
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);

    if (!userSocketStub) throw new Error('missing user socket');
    userSocketStub.trigger('update', {
      id: 'unrelated-pending-wake-during-ack-timeout',
      createdAt: Date.now(),
      body: {
        t: 'pending-changed',
        sid: 's1',
        pendingCount: 1,
        pendingBlockedCount: 0,
        pendingVersion: 3,
      },
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(settlementLocalIds).toEqual(['ack-timeout-settlement', 'ack-timeout-settlement']);
    expect(client.hasCanonicalPendingProviderInputDelivery('ack-timeout-settlement')).toBe(false);
    expect(client.getCommittedUserMessageSeq('ack-timeout-settlement')).toBe(43);
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
    expect(sessionSocketStub?.disconnect).not.toHaveBeenCalled();
    expect(sessionSocketStub?.close).not.toHaveBeenCalled();
  });

  it('keeps retrying exact accepted settlement after repeated response loss without requiring reconnect', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('bounded-rejoin-local'));
    const timeoutError = Object.assign(new Error('socket acknowledgement timed out'), {
      code: 'socket_ack_timeout' as const,
      retryable: true as const,
    });
    resolveAcceptedPendingDeliveryMock
      .mockRejectedValueOnce(timeoutError)
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce({
        didResolve: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
      });

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    vi.useFakeTimers();
    confirmProviderInputAccepted(client, 'bounded-rejoin-local');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(2);

    if (!userSocketStub) throw new Error('missing user socket');
    userSocketStub.trigger('update', {
      id: 'bounded-rejoin-wake',
      createdAt: Date.now(),
      body: {
        t: 'pending-changed',
        sid: 's1',
        pendingCount: 1,
        pendingBlockedCount: 0,
        pendingVersion: 3,
      },
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(3);
    expect(client.hasCanonicalPendingProviderInputDelivery('bounded-rejoin-local')).toBe(false);

    if (!supervisorOnConnected) throw new Error('missing supervised reconnect callback');
    await supervisorOnConnected();
    await vi.advanceTimersByTimeAsync(0);

    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(3);
    expect((client as any).canonicalPendingDeliveryByLocalId.has('bounded-rejoin-local')).toBe(false);
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
  });

  it('recovers internal settlement ACKs and drains the next row without replaying accepted provider input', async () => {
    const actualTransport = await vi.importActual<typeof import('./pendingQueueV2Transport')>('./pendingQueueV2Transport');
    // Keep request construction, ACK parsing, and typed failures real; only the socket is fake.
    resolveAcceptedPendingDeliveryMock.mockImplementation(actualTransport.resolveAcceptedPendingQueueV2Delivery);
    let settlementRequests = 0;
    const first = createProviderDeliveryMaterializeResult('accepted-before-internal');
    const committedMessage = {
      id: 'committed-first', seq: 43, localId: first.localId,
      messageRole: 'user', content: first.message.content,
      createdAt: 1000, updatedAt: 1000,
    };
    const client = await createClient({
      latestTurnStatus: 'completed', pendingCount: 2, pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    }, {
      sessionSocketEmitWithAck: (event) => {
        if (event !== 'pending-delivery-accepted-v1') return { ok: true };
        settlementRequests += 1;
        if (settlementRequests <= 2) return { ok: false, error: 'internal' };
        return {
          ok: true, didResolve: false, message: committedMessage,
          pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 4,
        };
      },
    });
    await waitForCurrentPendingInputContract(client);
    listDeliveryStatusesMock.mockResolvedValue([
      { localId: 'accepted-before-internal', status: 'delivering' },
    ]);
    materializeNextMock
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(createProviderDeliveryMaterializeResult('next-queued-row', 5));
    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    vi.useFakeTimers();
    confirmProviderInputAccepted(client, 'accepted-before-internal');
    await vi.advanceTimersByTimeAsync(0);
    expect(client.hasCanonicalPendingProviderInputDelivery('accepted-before-internal')).toBe(true);
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toEqual({ type: 'no_pending' });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(settlementRequests).toBe(3);
    expect(client.hasCanonicalPendingProviderInputDelivery('accepted-before-internal')).toBe(false);
    expect(client.getCommittedUserMessageSeq('accepted-before-internal')).toBe(43);
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized', localId: 'next-queued-row',
    });
    expect(materializeNextMock.mock.results).toHaveLength(2);
    expect(sessionSocketStub?.disconnect).not.toHaveBeenCalled();
    expect(sessionSocketStub?.close).not.toHaveBeenCalled();
    client.beginRuntimeTermination();
  });

  it('retains a permanent accepted-settlement conflict with default file diagnostics and no terminal output or socket teardown', async () => {
    const { logger } = await import('@/ui/logger');
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('generic-500-local'));
    resolveAcceptedPendingDeliveryMock.mockRejectedValueOnce(
      new PendingQueueAcceptedSettlementError('transcript-conflict', undefined, 'req-post-callback-500'),
    );

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'generic-500-local',
    });

    vi.useFakeTimers();
    catchUpMock.mockClear();
    fetchSnapshotMock.mockClear();
    listProviderDeliveryLocalIdsMock.mockClear();
    listDeliveryStatusesMock.mockClear();
    enqueueSessionTurnMock.mockClear();
    supervisorReportProbeResultMock.mockClear();
    sessionSocketStub?.connect.mockClear();
    sessionSocketStub?.disconnect.mockClear();
    sessionSocketStub?.close.mockClear();

    confirmProviderInputAccepted(client, 'generic-500-local');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);
    expect(debugSpy).toHaveBeenCalledWith(
      '[pendingQueue] accepted provider delivery resolution failed',
      expect.objectContaining({
        sessionId: 's1',
        localId: 'generic-500-local',
        error: expect.objectContaining({
          code: 'pending_queue_accepted_settlement_failed',
          settlementError: 'transcript-conflict',
          correlationId: 'req-post-callback-500',
        }),
      }),
    );
    expect(infoFileSpy.mock.calls.filter(([event]) => event === '[pendingQueue] accepted provider delivery remains unresolved')).toHaveLength(1);
    expect(infoFileSpy).toHaveBeenCalledWith(
      '[pendingQueue] accepted provider delivery remains unresolved',
      expect.objectContaining({
        sessionId: 's1',
        localId: 'generic-500-local',
        error: expect.objectContaining({
          code: 'pending_queue_accepted_settlement_failed',
          settlementError: 'transcript-conflict',
          correlationId: 'req-post-callback-500',
        }),
      }),
    );
    expect(warnSpy).not.toHaveBeenCalled();
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
    expect(catchUpMock).not.toHaveBeenCalled();
    expect(fetchSnapshotMock).not.toHaveBeenCalled();
    expect(listProviderDeliveryLocalIdsMock).not.toHaveBeenCalled();
    expect(listDeliveryStatusesMock).not.toHaveBeenCalled();
    expect(enqueueSessionTurnMock).not.toHaveBeenCalled();
    expect(supervisorReportProbeResultMock).not.toHaveBeenCalled();
    expect(sessionSocketStub?.connect).not.toHaveBeenCalled();
    expect(sessionSocketStub?.disconnect).not.toHaveBeenCalled();
    expect(sessionSocketStub?.close).not.toHaveBeenCalled();
  });

  it('records an unexpected accepted-settlement resolution crash in the default file log without terminal output', async () => {
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('crashed-settlement-local'));
    resolveAcceptedPendingDeliveryMock.mockRejectedValueOnce({
      toString() {
        throw new Error('settlement diagnostic serialization failed');
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'crashed-settlement-local',
    });

    confirmProviderInputAccepted(client, 'crashed-settlement-local');
    await waitUntil(() => infoFileSpy.mock.calls.some(([event]) => event === '[pendingQueue] accepted provider delivery resolution crashed'));

    expect(infoFileSpy.mock.calls.filter(([event]) => event === '[pendingQueue] accepted provider delivery resolution crashed')).toHaveLength(1);
    expect(infoFileSpy).toHaveBeenCalledWith(
      '[pendingQueue] accepted provider delivery resolution crashed',
      expect.objectContaining({
        sessionId: 's1',
        localId: 'crashed-settlement-local',
        error: expect.objectContaining({
          message: 'settlement diagnostic serialization failed',
        }),
      }),
    );
    expect(warnSpy).not.toHaveBeenCalled();
    expect((client as any).canonicalPendingDeliveryByLocalId.has('crashed-settlement-local')).toBe(true);
  });

  it('delivers provider-claimed pending rows directly without a committed transcript seq', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    const delivered: Array<{ message: unknown; info: unknown }> = [];
    client.onUserMessage((message, info) => delivered.push({ message, info }));
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'claimed-provider-local',
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: null,
        seq: null,
        localId: 'claimed-provider-local',
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'claimed provider prompt' },
            localId: 'claimed-provider-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'claimed-provider-local',
      seq: null,
      deliveryState,
    });
    expect(delivered).toEqual([
      {
        message: {
          role: 'user',
          content: { type: 'text', text: 'claimed provider prompt' },
          localId: 'claimed-provider-local',
          meta: { source: 'ui', sentFrom: 'web' },
          createdAt: 1000,
        },
        info: { seq: null, providerAcceptancePending: true },
      },
    ]);
    expect(resolveAcceptedPendingDeliveryMock).not.toHaveBeenCalled();

    resolveAcceptedPendingDeliveryMock.mockResolvedValueOnce({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 3 },
      message: {
        id: 'm-claimed-provider-local',
        seq: 43,
        localId: 'claimed-provider-local',
        messageRole: 'user',
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'claimed provider prompt' },
            localId: 'claimed-provider-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1001,
        updatedAt: 1001,
      },
    });

    confirmProviderInputAccepted(client, 'claimed-provider-local');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledWith({
      socket: sessionSocketStub,
      sessionId: 's1',
      localId: 'claimed-provider-local',
    });
    expect(hasProviderInputAcceptance(client, 'claimed-provider-local')).toBe(true);
    expect(client.getCommittedUserMessageSeq('claimed-provider-local')).toBe(43);
  });


  it('waits for in-flight accepted pending-delivery resolution before closing', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    client.onUserMessage(() => {});
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'close-drain-provider-local',
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: null,
        seq: null,
        localId: 'close-drain-provider-local',
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'claimed provider prompt before close' },
            localId: 'close-drain-provider-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'close-drain-provider-local',
      deliveryState,
    });

    const acceptedWrite = createDeferred<void>();
    resolveAcceptedPendingDeliveryMock.mockImplementationOnce(async () => {
      await acceptedWrite.promise;
      return {
        pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 3 },
        message: {
          id: 'm-close-drain-provider-local',
          seq: 43,
          localId: 'close-drain-provider-local',
          messageRole: 'user',
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'claimed provider prompt before close' },
              localId: 'close-drain-provider-local',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1001,
          updatedAt: 1001,
        },
      };
    });

    confirmProviderInputAccepted(client, 'close-drain-provider-local');
    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);
    (client as any).rpcLifecycleRegistrations.splice(0);

    let closeSettled = false;
    const closePromise = client.close().then(() => {
      closeSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(closeSettled).toBe(false);

    acceptedWrite.resolve();
    await closePromise;
    expect(closeSettled).toBe(true);
    expect(blockPendingDeliveryMock).not.toHaveBeenCalled();
  });

  it('does not block provider-accepted pending delivery on close when accepted resolution is still failing', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    client.onUserMessage(() => {});
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'close-accepted-retry-local',
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: null,
        seq: null,
        localId: 'close-accepted-retry-local',
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'accepted prompt with temporary resolution failure' },
            localId: 'close-accepted-retry-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });
    resolveAcceptedPendingDeliveryMock.mockRejectedValue(new PendingQueueAcceptedSettlementError('internal'));

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'close-accepted-retry-local',
      deliveryState,
    });

    vi.useFakeTimers();
    confirmProviderInputAccepted(client, 'close-accepted-retry-local');
    await vi.advanceTimersByTimeAsync(0);
    (client as any).rpcLifecycleRegistrations.splice(0);

    await client.close();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);
    expect(blockPendingDeliveryMock).not.toHaveBeenCalled();
  });

  it('blocks unresolved provider-claimed pending deliveries before closing', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    client.onUserMessage(() => {});
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'close-block-provider-local',
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: null,
        seq: null,
        localId: 'close-block-provider-local',
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'claimed provider prompt before runner exit' },
            localId: 'close-block-provider-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'close-block-provider-local',
      deliveryState,
    });

    await client.close();

    expect(blockPendingDeliveryMock).toHaveBeenCalledWith({
      token: 'tok',
      sessionId: 's1',
      localId: 'close-block-provider-local',
      reason: 'runtime_disposed_before_delivery',
    });
  });

  it('blocks unresolved provider-custody rows discovered from durable state during close', async () => {
    const { logger } = await import('@/ui/logger');
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingBlockedCount: 0,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    listProviderDeliveryLocalIdsMock.mockResolvedValueOnce(['close-durable-provider-local']);
    blockPendingDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: {
        known: true,
        pendingCount: 1,
        pendingBlockedCount: 1,
        pendingVersion: 2,
      },
    });

    try {
      await client.close();

      expect(listProviderDeliveryLocalIdsMock).toHaveBeenCalledWith({
        token: 'tok',
        sessionId: 's1',
      });
      expect(blockPendingDeliveryMock).toHaveBeenCalledWith({
        token: 'tok',
        sessionId: 's1',
        localId: 'close-durable-provider-local',
        reason: 'runtime_disposed_before_delivery',
      });
      expect(debugSpy.mock.calls.some(([message, payload]) =>
        String(message) === '[pendingQueue] provider delivery block succeeded'
        && (payload as any)?.sessionId === 's1'
        && (payload as any)?.localId === 'close-durable-provider-local'
        && (payload as any)?.reason === 'runtime_disposed_before_delivery'
      )).toBe(true);
    } finally {
      debugSpy.mockRestore();
    }
  });

  it('blocks delivered provider-claimed pending rows before closing when materialization omits delivery state', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    const delivered: Array<{ message: unknown; info: unknown }> = [];
    client.onUserMessage((message, info) => delivered.push({ message, info }));
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'close-block-legacy-provider-local',
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: null,
        seq: null,
        localId: 'close-block-legacy-provider-local',
        messageRole: 'user',
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'claimed provider prompt before dispatch proof' },
            localId: 'close-block-legacy-provider-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'close-block-legacy-provider-local',
      seq: null,
    });
    expect(delivered).toEqual([
      {
        message: {
          role: 'user',
          content: { type: 'text', text: 'claimed provider prompt before dispatch proof' },
          localId: 'close-block-legacy-provider-local',
          meta: { source: 'ui', sentFrom: 'web' },
          createdAt: 1000,
        },
        info: { seq: null, providerAcceptancePending: true },
      },
    ]);

    await client.close();

    expect(blockPendingDeliveryMock).toHaveBeenCalledWith({
      token: 'tok',
      sessionId: 's1',
      localId: 'close-block-legacy-provider-local',
      reason: 'runtime_disposed_before_delivery',
    });
  });

  it('blocks delivered uncommitted provider-claimed pending rows whose materialization includes an opaque id', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    const delivered: Array<{ message: unknown; info: unknown }> = [];
    client.onUserMessage((message, info) => delivered.push({ message, info }));
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'close-block-opaque-provider-local',
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: 'opaque-pending-materialization-id',
        seq: null,
        localId: 'close-block-opaque-provider-local',
        messageRole: 'user',
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'claimed provider prompt with opaque id before dispatch proof' },
            localId: 'close-block-opaque-provider-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'close-block-opaque-provider-local',
      seq: null,
    });
    expect(delivered).toEqual([
      {
        message: {
          role: 'user',
          content: { type: 'text', text: 'claimed provider prompt with opaque id before dispatch proof' },
          localId: 'close-block-opaque-provider-local',
          meta: { source: 'ui', sentFrom: 'web' },
          createdAt: 1000,
        },
        info: { seq: null, providerAcceptancePending: true },
      },
    ]);

    await client.close();

    expect(blockPendingDeliveryMock).toHaveBeenCalledWith({
      token: 'tok',
      sessionId: 's1',
      localId: 'close-block-opaque-provider-local',
      reason: 'runtime_disposed_before_delivery',
    });
  });

  it('normalizes contradictory resolved provider state on delivered uncommitted provider claims', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    const delivered: Array<{ message: unknown; info: unknown }> = [];
    client.onUserMessage((message, info) => delivered.push({ message, info }));
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'close-block-resolved-provider-local',
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: 'opaque-resolved-provider-materialization-id',
        seq: null,
        localId: 'close-block-resolved-provider-local',
        messageRole: 'user',
        deliveryState: { mode: 'provider' as const, unresolved: false },
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'claimed provider prompt with stale resolved state' },
            localId: 'close-block-resolved-provider-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    const normalizedDeliveryState = { mode: 'provider', unresolved: true };
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'close-block-resolved-provider-local',
      seq: null,
      deliveryState: normalizedDeliveryState,
    });
    expect(delivered).toEqual([
      {
        message: {
          role: 'user',
          content: { type: 'text', text: 'claimed provider prompt with stale resolved state' },
          localId: 'close-block-resolved-provider-local',
          meta: { source: 'ui', sentFrom: 'web' },
          createdAt: 1000,
        },
        info: { seq: null, providerAcceptancePending: true },
      },
    ]);

    await client.close();

    expect(blockPendingDeliveryMock).toHaveBeenCalledWith({
      token: 'tok',
      sessionId: 's1',
      localId: 'close-block-resolved-provider-local',
      reason: 'runtime_disposed_before_delivery',
    });
  });

  it('uses the materialization ack localId for provider-claimed rows whose nested message omits it', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    const delivered: Array<{ message: unknown; info: unknown }> = [];
    client.onUserMessage((message, info) => delivered.push({ message, info }));
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'top-level-claimed-provider-local',
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: null,
        seq: null,
        localId: null,
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'claimed provider prompt with top-level local id only' },
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'top-level-claimed-provider-local',
      seq: null,
      deliveryState,
    });
    expect(delivered).toEqual([
      {
        message: {
          role: 'user',
          content: { type: 'text', text: 'claimed provider prompt with top-level local id only' },
          localId: 'top-level-claimed-provider-local',
          meta: { source: 'ui', sentFrom: 'web' },
          createdAt: 1000,
        },
        info: { seq: null, providerAcceptancePending: true },
      },
    ]);
    expect(client.shouldAttemptPendingMaterialization()).toBe(false);

    resolveAcceptedPendingDeliveryMock.mockResolvedValueOnce({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 3 },
      message: {
        id: 'm-top-level-claimed-provider-local',
        seq: 44,
        localId: 'top-level-claimed-provider-local',
        messageRole: 'user',
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'claimed provider prompt with top-level local id only' },
            localId: 'top-level-claimed-provider-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1001,
        updatedAt: 1001,
      },
    });

    confirmProviderInputAccepted(client, 'top-level-claimed-provider-local');
    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);

    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledWith({
      socket: sessionSocketStub,
      sessionId: 's1',
      localId: 'top-level-claimed-provider-local',
    });
    expect(hasProviderInputAcceptance(client, 'top-level-claimed-provider-local')).toBe(true);
    expect(client.getCommittedUserMessageSeq('top-level-claimed-provider-local')).toBe(44);
  });

  it('blocks malformed provider-delivery materialization metadata instead of dropping the row locally', async () => {
    const localId = 'malformed-provider-delivery-local';
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    const delivered: unknown[] = [];
    client.onUserMessage((message) => delivered.push(message));
    blockPendingDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 3 },
    });
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId,
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 2 },
      message: {
        id: null,
        seq: null,
        localId,
        messageRole: 'user',
        deliveryStateMalformed: true,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'malformed provider delivery metadata prompt' },
            localId,
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toEqual({
      type: 'no_pending',
    });

    expect(delivered).toEqual([]);
    expect(blockPendingDeliveryMock).toHaveBeenCalledWith({
      token: 'tok',
      sessionId: 's1',
      localId,
      reason: 'unknown',
    });
    expect(client.shouldAttemptPendingMaterialization()).toBe(false);
  });

  it('delivers encrypted provider-claimed pending rows even when server role metadata is missing', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const localId = 'encrypted-claimed-provider-local';
    const encryptionKey = new Uint8Array(32);
    const client = await createClient({
      encryptionMode: 'e2ee',
      encryptionKey,
      encryptionVariant: 'legacy',
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    const delivered: Array<{ message: unknown; info: unknown }> = [];
    client.onUserMessage((message, info) => delivered.push({ message, info }));
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId,
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: null,
        seq: null,
        localId,
        messageRole: null,
        deliveryState,
        content: {
          t: 'encrypted',
          c: encodeBase64(encrypt(encryptionKey, 'legacy', {
            role: 'user',
            content: { type: 'text', text: 'encrypted claimed provider prompt' },
            localId,
            meta: { source: 'ui', sentFrom: 'web' },
          })),
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId,
      seq: null,
      deliveryState,
    });
    expect(delivered).toEqual([
      {
        message: {
          role: 'user',
          content: { type: 'text', text: 'encrypted claimed provider prompt' },
          localId,
          meta: { source: 'ui', sentFrom: 'web' },
          createdAt: 1000,
        },
        info: { seq: null, providerAcceptancePending: true },
      },
    ]);
    expect(blockPendingDeliveryMock).not.toHaveBeenCalled();
  });

  it('clears accepted canonical pending delivery so later pending rows can materialize', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    resolveAcceptedPendingDeliveryMock.mockResolvedValueOnce({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 3 },
    });
    materializeNextMock
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'provider-m1',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
        message: {
          id: 'm-provider-1',
          seq: 51,
          localId: 'provider-m1',
          messageRole: 'user',
          deliveryState,
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'first prompt' },
              localId: 'provider-m1',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1000,
          updatedAt: 1000,
        },
      })
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'provider-m2',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 4 },
        message: {
          id: 'm-provider-2',
          seq: 52,
          localId: 'provider-m2',
          messageRole: 'user',
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'second prompt' },
              localId: 'provider-m2',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1001,
          updatedAt: 1001,
        },
      });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'provider-m1',
      deliveryState,
    });
    expect(client.shouldAttemptPendingMaterialization()).toBe(false);

    confirmProviderInputAccepted(client, 'provider-m1');
    await new Promise((resolve) => setTimeout(resolve, 0));

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'provider-m2',
    });
    expect(materializeNextMock).toHaveBeenCalledTimes(2);
  });

  it.each(['while_waiting', 'before_waiting'] as const)(
    'wakes the idle terminal pump when exact server retirement clears its submitted head %s', async (retirementTiming) => {
    const client = await createClient({
      latestTurnStatus: 'completed', pendingCount: 1, pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    const messageQueue = new MessageQueue2<null>(() => 'mode');
    client.onUserMessage((message) => {
      messageQueue.push(message.content.text, null, { userMessageLocalId: message.localId });
    });
    materializeNextMock
      .mockResolvedValueOnce(createProviderDeliveryMaterializeResult('manual-handled-local', 2))
      .mockResolvedValueOnce(createProviderDeliveryMaterializeResult('later-local', 4));
    listDeliveryStatusesMock.mockResolvedValue([{ localId: 'manual-handled-local', status: 'delivering' }]);
    const injected: string[] = [];
    const arbiter = createClaudeUnifiedInputArbiter<null>({
      quietPeriodMs: 0,
      injectPrompt: async (batch) => {
        injected.push(batch.userMessageLocalIds?.[0] ?? 'missing');
        if (injected.length === 1 && retirementTiming === 'before_waiting') {
          listDeliveryStatusesMock.mockResolvedValue([{ localId: 'later-local', status: 'queued' }]);
          await client.reconcilePendingQueueState();
        }
        return { status: 'injected', at: Date.now(), bytesWritten: batch.message.length };
      },
      resolvePromptDeliveryState: (batch) => client.hasCanonicalPendingProviderInputDelivery(batch.userMessageLocalIds?.[0] ?? '')
        ? 'pending' : 'retired',
    });
    arbiter.observeLifecycle({ type: 'turn_state', state: 'idle', observedAtMs: Date.now() });
    arbiter.observeLifecycle({ type: 'output', observedAtMs: Date.now() });
    const inputConsumer = createSessionProviderInputConsumer({ messageQueue, session: client });
    const pendingDeliveryState = {
      waitForPendingEligibilityUpdate: client.waitForPendingEligibilityUpdate.bind(client),
      reconcilePendingQueueState: client.reconcilePendingQueueState.bind(client),
    };
    const pump = createClaudeUnifiedPendingQueuePump({ inputConsumer, arbiter, pendingDeliveryState });
    const abortController = new AbortController();
    const running = pump.start({ abortSignal: abortController.signal });
    try {
      if (retirementTiming === 'while_waiting') {
        await waitUntil(() => arbiter.snapshot().providerAcceptancePendingCount === 1);
        expect(injected).toEqual(['manual-handled-local']);
        // No provider hook or terminal output follows this external manual handling.
        listDeliveryStatusesMock.mockResolvedValue([{ localId: 'later-local', status: 'queued' }]);
        await client.reconcilePendingQueueState();
        expect(client.hasCanonicalPendingProviderInputDelivery('manual-handled-local')).toBe(false);
      }
      await waitUntil(() => injected.length === 2);
      expect(injected).toEqual(['manual-handled-local', 'later-local']);
      expect(client.hasPendingProviderInputAcceptance('manual-handled-local')).toBe(false);
      expect(materializeNextMock).toHaveBeenCalledTimes(2);
    } finally {
      abortController.abort();
      pump.dispose();
      await running;
      await arbiter.dispose();
    }
    expect(client.listenerCount('pending-eligibility-updated')).toBe(0);
  });

  it('retires externally handled blocked custody without manufacturing provider acceptance', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed', pendingCount: 1, pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    client.onUserMessage(() => {});
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('blocked-handled-local'));
    blockPendingDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 3 },
    });
    await client.materializeNextPendingMessageSafely();
    await client.blockPendingMessageDelivery({ localIds: ['blocked-handled-local'], reason: 'ambiguous_terminal_delivery' });
    expect(client.hasCanonicalPendingProviderInputDelivery('blocked-handled-local')).toBe(true);
    listDeliveryStatusesMock.mockResolvedValue([]);
    await client.reconcilePendingQueueState({ force: true });
    expect(client.hasCanonicalPendingProviderInputDelivery('blocked-handled-local')).toBe(false);
    expect(client.hasPendingProviderInputAcceptance('blocked-handled-local')).toBe(false);
  });

  it('retires exact local custody after manual handling deletes the server row and materializes the later row once', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    const providerInvocations: string[] = [];
    client.onUserMessage((message) => {
      if (message.localId) providerInvocations.push(message.localId);
    });
    materializeNextMock
      .mockResolvedValueOnce(createProviderDeliveryMaterializeResult('manual-handled-local', 2))
      .mockResolvedValueOnce({
        ...createProviderDeliveryMaterializeResult('later-local', 4),
        pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 4 },
      });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'manual-handled-local',
    });
    expect(providerInvocations).toEqual(['manual-handled-local']);

    // The exact first row was resolved with manual_handled and deleted. The later row remains.
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'later-local', status: 'queued' },
    ]);
    await client.reconcilePendingQueueState({ force: true });
    expect(client.shouldAttemptPendingMaterialization()).toBe(true);
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'later-local',
    });

    expect(listDeliveryStatusesMock).toHaveBeenCalledTimes(1);
    expect(listDeliveryStatusesMock).toHaveBeenCalledWith({
      token: 'tok',
      sessionId: 's1',
    });
    expect(materializeNextMock).toHaveBeenCalledTimes(2);
    expect(providerInvocations).toEqual(['manual-handled-local', 'later-local']);
    expect(hasProviderInputAcceptance(client, 'manual-handled-local')).toBe(false);
  });

  it('retires an exact discarded server row without manufacturing provider input or acceptance', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    const providerInvocations: string[] = [];
    client.onUserMessage((message) => {
      if (message.localId) providerInvocations.push(message.localId);
    });
    materializeNextMock
      .mockResolvedValueOnce(createProviderDeliveryMaterializeResult('discarded-local', 2))
      .mockResolvedValueOnce({
        didMaterialize: false,
        pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
      });

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    expect(providerInvocations).toEqual(['discarded-local']);
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'discarded-local', status: 'discarded' },
    ]);

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toEqual({
      type: 'no_pending',
    });

    expect(providerInvocations).toEqual(['discarded-local']);
    expect(hasProviderInputAcceptance(client, 'discarded-local')).toBe(false);
    expect((client as any).canonicalPendingDeliveryByLocalId.has('discarded-local')).toBe(false);
  });

  it('delivers the next Send Now after the relay settled the first claim while its reply is still outstanding', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 2,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0, flavor: 'claude' },
    });
    await waitForCurrentPendingInputContract(client);
    const invocations: string[] = [];
    client.onUserMessage((message) => {
      if (message.localId) invocations.push(message.localId);
    });
    const first = createProviderDeliveryMaterializeResult('first-send-now', 2);
    const second = createProviderDeliveryMaterializeResult('second-send-now', 4);
    const explicit = {
      requestedAction: { v: 1 as const, kind: 'send_now' as const },
      providerAction: 'interrupt_and_send' as const,
    };
    materializeNextMock
      .mockResolvedValueOnce({ ...first, message: { ...first.message, ...explicit } })
      .mockResolvedValueOnce({ ...first, didWrite: false, message: { ...first.message, ...explicit } })
      .mockResolvedValueOnce({ ...second, message: { ...second.message, ...explicit } });
    const reply = createDeferred<void>();
    resolveAcceptedPendingDeliveryMock.mockImplementationOnce(async () => {
      await reply.promise;
      return {
        didResolve: true,
        message: { ...first.message, id: 'relay-first-send-now', seq: 1, deliveryState: null },
      };
    });

    try {
      const request = { reconcileWhenEmpty: 'force' } as const;
      await expect(client.materializeNextPendingMessageSafely(request)).resolves.toMatchObject({
        type: 'materialized', localId: first.localId,
      });
      createClaudeRemoteUnifiedProviderInputOutcomeGeneration(client, {
        isCurrentRuntimeMode: () => true,
      }).observeAccepted({ userMessageLocalIds: [first.localId] });
      await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);
      // The first claim remains delivering until the relay commits. Its rejoin is
      // a no-op for native input even when the client asks about a later action.
      await expect(client.materializeNextPendingMessageSafely({ ...request })).resolves.toEqual({ type: 'no_pending' });
      expect(invocations).toEqual([first.localId]);
      await expect(client.materializeNextPendingMessageSafely({ ...request })).resolves.toMatchObject({
        type: 'materialized', localId: second.localId,
      });
      expect(invocations).toEqual([first.localId, second.localId]);
      expect(listDeliveryStatusesMock).not.toHaveBeenCalled();
    } finally {
      reply.resolve(undefined);
      await client.close();
    }
  });

  it('does not let terminal reconciliation erase late acceptance after an uncertain delivery was dismissed', async () => {
    const dismissedLocalId = 'dismissed-uncertain-local';
    const laterLocalId = 'later-local';
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 2,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    const providerInvocations: string[] = [];
    client.onUserMessage((message) => {
      if (message.localId) providerInvocations.push(message.localId);
    });
    listDeliveryStatusesMock.mockResolvedValue([
      { localId: dismissedLocalId, status: 'blocked' },
      { localId: laterLocalId, status: 'queued' },
    ]);
    materializeNextMock
      .mockResolvedValueOnce({
        ...createProviderDeliveryMaterializeResult(dismissedLocalId, 2),
        pendingQueueState: { known: true, pendingCount: 2, pendingBlockedCount: 0, pendingVersion: 2 },
      })
      .mockResolvedValueOnce({
        ...createProviderDeliveryMaterializeResult(laterLocalId, 4),
        pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 4 },
      });
    blockPendingDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 2, pendingBlockedCount: 1, pendingVersion: 3 },
    });
    const acceptedResult = {
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 5 },
      message: {
        id: `message-${dismissedLocalId}`,
        seq: 91,
        localId: dismissedLocalId,
        messageRole: 'user',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'dismissed prompt' } } },
        createdAt: 1_000,
        updatedAt: 1_001,
        deliveryState: null,
      },
    };
    const acceptedResolution = createDeferred<typeof acceptedResult>();
    resolveAcceptedPendingDeliveryMock.mockImplementationOnce(() => acceptedResolution.promise);

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: dismissedLocalId,
    });
    await expect(client.blockPendingMessageDelivery({
      localIds: [dismissedLocalId],
      reason: 'ambiguous_terminal_delivery',
    })).resolves.toBe(true);
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: laterLocalId,
    });

    expect(providerInvocations).toEqual([dismissedLocalId, laterLocalId]);
    expect((client as any).canonicalPendingDeliveryByLocalId.has(dismissedLocalId)).toBe(true);

    confirmProviderInputAccepted(client, dismissedLocalId);
    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);
    // The UI dismissal archives the first row outside this process. The ordinary pending
    // projection therefore contains only the later live claim while acceptance settlement waits.
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: laterLocalId, status: 'delivering' },
    ]);
    await expect((client as any).reconcileCanonicalPendingDeliveriesBeforeMaterialization())
      .resolves.toBe(false);
    expect((client as any).canonicalPendingDeliveryByLocalId.has(dismissedLocalId)).toBe(true);

    acceptedResolution.resolve(acceptedResult);
    await waitUntil(() => (client as any).canonicalPendingDeliveryByLocalId.has(dismissedLocalId) === false);

    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledWith({
      socket: sessionSocketStub,
      sessionId: 's1',
      localId: dismissedLocalId,
    });
  });

  it.each(['queued', 'delivering', 'blocked'] as const)(
    'retains exact local custody while the server row remains %s',
    async (status) => {
      const client = await createClient({
        latestTurnStatus: 'completed',
        pendingCount: 1,
        pendingVersion: 1,
        metadata: { deliveredUserMessageSeqV1: 0 },
      });
      materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult(`unresolved-${status}`, 2));

      await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
      listDeliveryStatusesMock.mockResolvedValueOnce([
        { localId: `unresolved-${status}`, status },
      ]);

      await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toEqual({
        type: 'no_pending',
      });

      expect(listDeliveryStatusesMock).toHaveBeenCalledTimes(1);
      expect(materializeNextMock).toHaveBeenCalledTimes(1);
      expect((client as any).canonicalPendingDeliveryByLocalId.has(`unresolved-${status}`)).toBe(true);
    },
  );

  it('retains exact local custody when the bounded status reconciliation fails', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('status-network-failure', 2));

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    listDeliveryStatusesMock.mockRejectedValueOnce(new Error('network unavailable'));

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toEqual({
      type: 'no_pending',
    });

    expect(listDeliveryStatusesMock).toHaveBeenCalledTimes(1);
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
    expect((client as any).canonicalPendingDeliveryByLocalId.has('status-network-failure')).toBe(true);
  });

  it('does not retire exact local custody from a terminal status belonging to another localId', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('exact-live-local', 2));

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'wrong-terminal-local', status: 'discarded' },
      { localId: 'exact-live-local', status: 'delivering' },
    ]);

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toEqual({
      type: 'no_pending',
    });

    expect(materializeNextMock).toHaveBeenCalledTimes(1);
    expect((client as any).canonicalPendingDeliveryByLocalId.has('exact-live-local')).toBe(true);
  });

  it('retains canonical ownership and progress when accepted delivery is a server no-op', async () => {
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    resolveAcceptedPendingDeliveryMock.mockResolvedValueOnce({
      didResolve: false,
      pendingQueueState: {
        known: true,
        pendingCount: 1,
        pendingBlockedCount: 1,
        pendingVersion: 3,
      },
    });
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'provider-noop', status: 'blocked' },
    ]);
    materializeNextMock.mockResolvedValueOnce({
      didMaterialize: true,
      localId: 'provider-noop',
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 2 },
      message: {
        id: null,
        seq: null,
        localId: 'provider-noop',
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'provider no-op prompt' },
            localId: 'provider-noop',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'provider-noop',
      deliveryState,
    });
    expect((client as any).canonicalPendingDeliveryByLocalId.has('provider-noop')).toBe(true);

    confirmProviderInputAccepted(client, 'provider-noop');
    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((client as any).canonicalPendingDeliveryByLocalId.has('provider-noop')).toBe(true);
    expect(infoFileSpy.mock.calls.filter(([event]) => event === '[pendingQueue] accepted provider delivery remains unresolved')).toHaveLength(1);
    expect(infoFileSpy).toHaveBeenCalledWith(
      '[pendingQueue] accepted provider delivery remains unresolved',
      expect.objectContaining({
        sessionId: 's1',
        localId: 'provider-noop',
        reason: 'settlement_noop_without_exact_commit',
      }),
    );
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('does not grant a delivery-status snapshot retry authority after a settlement no-op', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('non-authoritative-status'));
    resolveAcceptedPendingDeliveryMock.mockResolvedValueOnce({
      didResolve: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 3 },
    });
    listDeliveryStatusesMock.mockRejectedValueOnce(
      new Error('Invalid pending queue delivery status projection'),
    );

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    confirmProviderInputAccepted(client, 'non-authoritative-status');
    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((client as any).canonicalPendingDeliveryByLocalId.has('non-authoritative-status')).toBe(true);
    expect(listDeliveryStatusesMock).not.toHaveBeenCalled();
  });

  it('retains an accepted claim after a settlement no-op without starting an independent absence transaction', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    resolveAcceptedPendingDeliveryMock.mockResolvedValueOnce({
      didResolve: false,
      pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
    });
    listDeliveryStatusesMock.mockResolvedValueOnce([]);
    materializeNextMock.mockResolvedValueOnce({
      didMaterialize: true,
      localId: 'provider-idempotent',
      didWrite: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 2 },
      message: {
        id: null,
        seq: null,
        localId: 'provider-idempotent',
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'provider idempotent prompt' },
            localId: 'provider-idempotent',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    confirmProviderInputAccepted(client, 'provider-idempotent');
    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((client as any).canonicalPendingDeliveryByLocalId.has('provider-idempotent')).toBe(true);
    expect(listDeliveryStatusesMock).not.toHaveBeenCalled();
  });

  it('keeps later materialization blocked after a permanent accepted-settlement failure', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    resolveAcceptedPendingDeliveryMock
      .mockRejectedValueOnce(new Error('temporary resolution failure'))
      .mockResolvedValueOnce({
        pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 3 },
      });
    listDeliveryStatusesMock.mockResolvedValue([
      { localId: 'retry-provider-m1', status: 'delivering' },
    ]);
    materializeNextMock
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'retry-provider-m1',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
        message: {
          id: 'm-retry-provider-1',
          seq: 61,
          localId: 'retry-provider-m1',
          messageRole: 'user',
          deliveryState,
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'first retry prompt' },
              localId: 'retry-provider-m1',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1000,
          updatedAt: 1000,
        },
      })
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'retry-provider-m2',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 4 },
        message: {
          id: 'm-retry-provider-2',
          seq: 62,
          localId: 'retry-provider-m2',
          messageRole: 'user',
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'second retry prompt' },
              localId: 'retry-provider-m2',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1001,
          updatedAt: 1001,
        },
      });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'retry-provider-m1',
      deliveryState,
    });

    confirmProviderInputAccepted(client, 'retry-provider-m1');
    await new Promise((resolve) => setTimeout(resolve, 0));

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toEqual({
      type: 'no_pending',
    });
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
  });

  it('does not let a newer pending-change wake retry accepted-delivery settlement', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('retry-on-pending-change'));
    resolveAcceptedPendingDeliveryMock
      .mockRejectedValueOnce(new Error('temporary accepted-resolution failure'))
      .mockResolvedValueOnce({
        didResolve: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 4 },
      });

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    confirmProviderInputAccepted(client, 'retry-on-pending-change');
    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);

    if (!userSocketStub) throw new Error('missing user socket');
    userSocketStub.trigger('update', {
      id: 'accepted-resolution-pending-change',
      createdAt: Date.now(),
      body: {
        t: 'pending-changed',
        sid: 's1',
        pendingCount: 1,
        pendingBlockedCount: 0,
        pendingVersion: 3,
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);
    expect((client as any).canonicalPendingDeliveryByLocalId.has('retry-on-pending-change')).toBe(true);
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
  });

  it('does not let turn end retry a live didResolve false settlement', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('retry-noop-on-turn-end'));
    resolveAcceptedPendingDeliveryMock
      .mockResolvedValueOnce({
        didResolve: false,
        pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 3 },
      })
      .mockResolvedValueOnce({
        didResolve: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 4 },
      });
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'retry-noop-on-turn-end', status: 'blocked' },
    ]);

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    confirmProviderInputAccepted(client, 'retry-noop-on-turn-end');
    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);

    await client.sessionTurnLifecycle.beginTurn({ provider: 'claude' });
    await client.sessionTurnLifecycle.completeTurn({ provider: 'claude' });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);
    expect((client as any).canonicalPendingDeliveryByLocalId.has('retry-noop-on-turn-end')).toBe(true);
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
  });

  it('re-drives exact provider acceptance after reconnect when acceptance arrived while disconnected', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult('retry-on-reconnect'));
    resolveAcceptedPendingDeliveryMock.mockResolvedValueOnce({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
    });

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    if (!sessionSocketStub) throw new Error('missing session socket');
    sessionSocketStub.connected = false;
    confirmProviderInputAccepted(client, 'retry-on-reconnect');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resolveAcceptedPendingDeliveryMock).not.toHaveBeenCalled();
    expect((client as any).canonicalPendingDeliveryByLocalId.has('retry-on-reconnect')).toBe(true);

    if (!supervisorOnConnected) throw new Error('missing supervised reconnect callback');
    sessionSocketStub.connected = true;
    await supervisorOnConnected();

    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);
    expect((client as any).canonicalPendingDeliveryByLocalId.has('retry-on-reconnect')).toBe(false);
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
  });

  it('does not reuse a wake consumed by a successful resolution for a later failed acceptance', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 2,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    const firstResolution = createDeferred<any>();
    materializeNextMock
      .mockResolvedValueOnce(createProviderDeliveryMaterializeResult('wake-success-first', 2))
      .mockResolvedValueOnce(createProviderDeliveryMaterializeResult('wake-failure-second', 4));
    resolveAcceptedPendingDeliveryMock
      .mockImplementationOnce(() => firstResolution.promise)
      .mockRejectedValueOnce(new Error('later accepted-resolution failure'))
      .mockResolvedValueOnce({
        didResolve: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 6 },
      });

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    confirmProviderInputAccepted(client, 'wake-success-first');
    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);

    if (!userSocketStub) throw new Error('missing user socket');
    userSocketStub.trigger('update', {
      id: 'wake-during-successful-resolution',
      createdAt: Date.now(),
      body: {
        t: 'pending-changed',
        sid: 's1',
        pendingCount: 1,
        pendingBlockedCount: 0,
        pendingVersion: 3,
      },
    });
    firstResolution.resolve({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 3 },
    });
    await waitUntil(() => (client as any).canonicalPendingDeliveryByLocalId.has('wake-success-first') === false);

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    confirmProviderInputAccepted(client, 'wake-failure-second');
    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(2);
    expect((client as any).canonicalPendingDeliveryByLocalId.has('wake-failure-second')).toBe(true);
    expect(materializeNextMock).toHaveBeenCalledTimes(2);
  });

  it('retires an accepted-delivery claim after not-found plus exact authoritative absence without manufacturing acceptance', async () => {
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    resolveAcceptedPendingDeliveryMock.mockRejectedValue(
      new PendingQueueAcceptedSettlementError('not-found'),
    );
    fetchSnapshotMock.mockResolvedValue({
      pendingQueueState: {
        known: true,
        pendingCount: 1,
        pendingBlockedCount: 0,
        pendingVersion: 3,
      },
    });
    materializeNextMock
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'stale-accepted-provider-m1',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
        message: {
          id: 'm-stale-accepted-provider-1',
          seq: 71,
          localId: 'stale-accepted-provider-m1',
          messageRole: 'user',
          deliveryState,
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'first stale accepted prompt' },
              localId: 'stale-accepted-provider-m1',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1000,
          updatedAt: 1000,
        },
      })
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'stale-accepted-provider-m2',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 4 },
        message: {
          id: 'm-stale-accepted-provider-2',
          seq: 72,
          localId: 'stale-accepted-provider-m2',
          messageRole: 'user',
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'next prompt after stale accepted claim' },
              localId: 'stale-accepted-provider-m2',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1001,
          updatedAt: 1001,
        },
      });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'stale-accepted-provider-m1',
      deliveryState,
    });

    listDeliveryStatusesMock.mockResolvedValueOnce([]);
    const eligibilityChanged = client.waitForPendingEligibilityUpdate(AbortSignal.timeout(1_000));
    confirmProviderInputAccepted(client, 'stale-accepted-provider-m1');
    await expect(eligibilityChanged).resolves.toBe(true);

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'stale-accepted-provider-m2',
    });
    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);
    expect(materializeNextMock).toHaveBeenCalledTimes(2);
    expect((client as any).canonicalPendingDeliveryByLocalId.has('stale-accepted-provider-m1')).toBe(false);
    expect(infoFileSpy.mock.calls.filter(([event]) => event === '[pendingQueue] accepted provider delivery remains unresolved')).toHaveLength(1);
    expect(infoFileSpy).toHaveBeenCalledWith(
      '[pendingQueue] accepted provider delivery remains unresolved',
      expect.objectContaining({
        sessionId: 's1',
        localId: 'stale-accepted-provider-m1',
        reason: 'settlement_not_found_without_exact_commit',
        error: expect.objectContaining({
          code: 'pending_queue_accepted_settlement_failed',
          settlementError: 'not-found',
        }),
      }),
    );
    expect(warnSpy).not.toHaveBeenCalled();
    expect(hasProviderInputAcceptance(client, 'stale-accepted-provider-m1')).toBe(false);
  });

  it('retires an accepted-delivery claim only from the exact committed replay identity and seq', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult(' replay-proof-local '));
    resolveAcceptedPendingDeliveryMock.mockResolvedValueOnce({
      didResolve: false,
      pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
      message: {
        id: 'm-replay-proof',
        seq: 73,
        localId: ' replay-proof-local ',
        messageRole: 'user',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'replayed' } } },
        createdAt: 1_000,
        updatedAt: 1_001,
        deliveryState: null,
      },
    });

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    confirmProviderInputAccepted(client, ' replay-proof-local ');
    await waitUntil(() => (client as any).canonicalPendingDeliveryByLocalId.has(' replay-proof-local ') === false);

    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledTimes(1);
    expect(hasProviderInputAcceptance(client, ' replay-proof-local ')).toBe(true);
    expect(client.getCommittedUserMessageSeq(' replay-proof-local ')).toBe(73);
    expect(client.getCommittedUserMessageSeq('replay-proof-local')).toBeNull();
  });

  it('retires accepted canonical custody when the exact committed transcript arrives after settlement response loss', async () => {
    const localId = 'accepted-response-loss-transcript-proof';
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock
      .mockResolvedValueOnce(createProviderDeliveryMaterializeResult(localId))
      .mockResolvedValueOnce(createProviderDeliveryMaterializeResult('next-after-transcript-proof'));
    resolveAcceptedPendingDeliveryMock.mockRejectedValueOnce(new Error('operation has timed out'));

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId,
    });
    confirmProviderInputAccepted(client, localId);
    await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);

    triggerCommittedUserMessage({ seq: 73, localId: 'neighbor-transcript-row' });
    expect((client as any).canonicalPendingDeliveryByLocalId.has(localId)).toBe(true);

    triggerCommittedUserMessage({ seq: 74, localId });

    expect((client as any).canonicalPendingDeliveryByLocalId.has(localId)).toBe(false);
    expect(client.getCommittedUserMessageSeq(localId)).toBe(74);
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'next-after-transcript-proof',
    });
    expect(materializeNextMock).toHaveBeenCalledTimes(2);
  });

  it('blocks server-owned provider delivery after a terminal pre-write payload rejection', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    blockPendingDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 3 },
    });
    materializeNextMock
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'too-large-provider-m1',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
        message: {
          id: 'm-too-large-provider-1',
          seq: 71,
          localId: 'too-large-provider-m1',
          messageRole: 'user',
          deliveryState,
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'oversized prompt' },
              localId: 'too-large-provider-m1',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1000,
          updatedAt: 1000,
        },
      })
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'too-large-provider-m2',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 4 },
        message: {
          id: 'm-too-large-provider-2',
          seq: 72,
          localId: 'too-large-provider-m2',
          messageRole: 'user',
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'next prompt' },
              localId: 'too-large-provider-m2',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1001,
          updatedAt: 1001,
        },
      });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'too-large-provider-m1',
      deliveryState,
    });
    expect(client.shouldAttemptPendingMaterialization()).toBe(false);

    await expect(client.blockPendingMessageDelivery({
      localIds: ['too-large-provider-m1'],
      reason: 'payload_too_large',
    })).resolves.toBe(true);

    expect(blockPendingDeliveryMock).toHaveBeenCalledWith({
      token: 'tok',
      sessionId: 's1',
      localId: 'too-large-provider-m1',
      reason: 'payload_too_large',
    });
    expect(client.shouldAttemptPendingMaterialization()).toBe(true);

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'too-large-provider-m2',
    });
    expect(materializeNextMock).toHaveBeenCalledTimes(2);
  });

  it('allows a later exact action after an uncertain claim is durably blocked while retaining late acceptance identity', async () => {
    const uncertainLocalId = 'uncertain-blocked-original';
    const replacementLocalId = 'uncertain-send-as-new-replacement';
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 2,
      pendingBlockedCount: 0,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    listDeliveryStatusesMock.mockResolvedValue([
      { localId: uncertainLocalId, status: 'blocked' },
      { localId: replacementLocalId, status: 'queued' },
    ]);
    materializeNextMock
      .mockResolvedValueOnce({
        ...createProviderDeliveryMaterializeResult(uncertainLocalId, 2),
        pendingQueueState: { known: true, pendingCount: 2, pendingBlockedCount: 0, pendingVersion: 2 },
      })
      .mockResolvedValueOnce({
        ...createProviderDeliveryMaterializeResult(replacementLocalId, 4),
        pendingQueueState: { known: true, pendingCount: 2, pendingBlockedCount: 1, pendingVersion: 4 },
      });
    blockPendingDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 2, pendingBlockedCount: 1, pendingVersion: 3 },
    });
    resolveAcceptedPendingDeliveryMock.mockResolvedValueOnce({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 5 },
      message: {
        id: `message-${uncertainLocalId}`,
        seq: 91,
        localId: uncertainLocalId,
        messageRole: 'user',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `prompt ${uncertainLocalId}` } } },
        createdAt: 1_000,
        updatedAt: 1_001,
        deliveryState: null,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: uncertainLocalId,
    });
    await expect(client.blockPendingMessageDelivery({
      localIds: [uncertainLocalId],
      reason: 'ambiguous_terminal_delivery',
    })).resolves.toBe(true);

    expect((client as any).canonicalPendingDeliveryByLocalId.has(uncertainLocalId)).toBe(true);
    expect(client.shouldAttemptPendingMaterialization()).toBe(true);
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: replacementLocalId,
    });

    confirmProviderInputAccepted(client, uncertainLocalId);
    await waitUntil(() => (client as any).canonicalPendingDeliveryByLocalId.has(uncertainLocalId) === false);

    expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledWith({
      socket: sessionSocketStub,
      sessionId: 's1',
      localId: uncertainLocalId,
    });
    expect((client as any).canonicalPendingDeliveryByLocalId.has(replacementLocalId)).toBe(true);
    expect(materializeNextMock).toHaveBeenCalledTimes(2);
  });

  it('keeps a proven pre-acceptance rejection when a later ambiguous terminal report races it', async () => {
    const localId = 'proven-rejection-before-ambiguous-terminal';
    const firstBlock = createDeferred<{
      pendingQueueState: {
        known: true;
        pendingCount: number;
        pendingBlockedCount: number;
        pendingVersion: number;
      };
    }>();
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingBlockedCount: 0,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(client);
    materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult(localId));
    blockPendingDeliveryMock.mockImplementationOnce(() => firstBlock.promise);

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId,
    });

    const provenRejection = client.blockPendingMessageDelivery({
      localIds: [localId],
      reason: 'provider_rejected_before_acceptance',
    });
    await waitUntil(() => blockPendingDeliveryMock.mock.calls.length === 1);
    const ambiguousTerminal = client.blockPendingMessageDelivery({
      localIds: [localId],
      reason: 'ambiguous_terminal_delivery',
    });

    firstBlock.resolve({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 2 },
    });

    await expect(provenRejection).resolves.toBe(true);
    await expect(ambiguousTerminal).resolves.toBe(false);
    expect(blockPendingDeliveryMock).toHaveBeenCalledExactlyOnceWith({
      token: 'tok',
      sessionId: 's1',
      localId,
      reason: 'provider_rejected_before_acceptance',
    });
  });

  it.each([
    'terminal_composer_draft',
    'runtime_config_blocked',
    'provider_unavailable_before_acceptance',
  ] as const)(
    'retains the exact live provider claim through reversible %s blocking so late acceptance settles the row',
    async (reason) => {
      const localId = `reversible-${reason}`;
      const client = await createClient({
        latestTurnStatus: 'completed',
        pendingCount: 1,
        pendingVersion: 1,
        metadata: { deliveredUserMessageSeqV1: 0 },
      });
      await waitForCurrentPendingInputContract(client);
      materializeNextMock.mockResolvedValueOnce(createProviderDeliveryMaterializeResult(localId));
      blockPendingDeliveryMock.mockResolvedValueOnce({
        pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 3 },
      });
      resolveAcceptedPendingDeliveryMock.mockResolvedValueOnce({
        didResolve: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 4 },
        message: {
          id: `message-${localId}`,
          seq: 91,
          localId,
          messageRole: 'user',
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `prompt ${localId}` } } },
          createdAt: 1_000,
          updatedAt: 1_001,
          deliveryState: null,
        },
      });

      await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
        type: 'materialized',
        localId,
      });
      await expect(client.blockPendingMessageDelivery({ localIds: [localId], reason })).resolves.toBe(true);

      expect(blockPendingDeliveryMock).toHaveBeenCalledWith({
        token: 'tok',
        sessionId: 's1',
        localId,
        reason,
      });
      expect((client as any).canonicalPendingDeliveryByLocalId.has(localId)).toBe(true);
      expect(client.shouldAttemptPendingMaterialization()).toBe(false);

      confirmProviderInputAccepted(client, localId);
      await waitUntil(() => resolveAcceptedPendingDeliveryMock.mock.calls.length === 1);
      await waitUntil(() => (client as any).canonicalPendingDeliveryByLocalId.has(localId) === false);

      expect(resolveAcceptedPendingDeliveryMock).toHaveBeenCalledWith({
        socket: sessionSocketStub,
        sessionId: 's1',
        localId,
      });
      expect(client.shouldAttemptPendingMaterialization()).toBe(false);
      expect(materializeNextMock).toHaveBeenCalledTimes(1);
    },
  );

  it('retains the canonical claim when the server block write fails without redriving it', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    blockPendingDeliveryMock
      .mockRejectedValueOnce(new Error('temporary block failure'))
      .mockResolvedValueOnce({
        pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 3 },
      });
    listDeliveryStatusesMock.mockResolvedValue([
      { localId: 'retry-block-provider-m1', status: 'delivering' },
    ]);
    materializeNextMock
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'retry-block-provider-m1',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
        message: {
          id: 'm-retry-block-provider-1',
          seq: 81,
          localId: 'retry-block-provider-m1',
          messageRole: 'user',
          deliveryState,
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'provider prompt to block' },
              localId: 'retry-block-provider-m1',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1000,
          updatedAt: 1000,
        },
      })
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'retry-block-provider-m2',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 4 },
        message: {
          id: 'm-retry-block-provider-2',
          seq: 82,
          localId: 'retry-block-provider-m2',
          messageRole: 'user',
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'next prompt after block retry' },
              localId: 'retry-block-provider-m2',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1001,
          updatedAt: 1001,
        },
      });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'retry-block-provider-m1',
      deliveryState,
    });

    await expect(client.blockPendingMessageDelivery({
      localIds: ['retry-block-provider-m1'],
      reason: 'runtime_disposed_before_delivery',
    })).resolves.toBe(true);
    expect(client.shouldAttemptPendingMaterialization()).toBe(false);

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toEqual({
      type: 'no_pending',
    });
    expect(blockPendingDeliveryMock).toHaveBeenCalledTimes(1);
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
  });

  it('retains and retries a transiently failed interrupt_and_send pre-acceptance block on the next drain before considering later Pending rows', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 2,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    blockPendingDeliveryMock
      .mockRejectedValueOnce(new Error('temporary block failure'))
      .mockRejectedValueOnce(new Error('still failing transiently'))
      .mockResolvedValueOnce({
        pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 3 },
      });
    listDeliveryStatusesMock.mockResolvedValue([
      { localId: 'retry-interrupt-m1', status: 'delivering' },
    ]);
    materializeNextMock
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'retry-interrupt-m1',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 2, pendingVersion: 2 },
        message: {
          id: 'm-retry-interrupt-1',
          seq: 91,
          localId: 'retry-interrupt-m1',
          messageRole: 'user',
          providerAction: 'interrupt_and_send',
          deliveryState,
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'interrupt replacement' },
              localId: 'retry-interrupt-m1',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1000,
          updatedAt: 1000,
        },
      })
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'retry-interrupt-m2',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 4 },
        message: {
          id: 'm-retry-interrupt-2',
          seq: 92,
          localId: 'retry-interrupt-m2',
          messageRole: 'user',
          deliveryState,
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'later pending row' },
              localId: 'retry-interrupt-m2',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1001,
          updatedAt: 1001,
        },
      });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'retry-interrupt-m1',
    });

    // First block attempt fails transiently: claim stays retained and shouldAttemptPendingMaterialization is false.
    await expect(client.blockPendingMessageDelivery({
      localIds: ['retry-interrupt-m1'],
      reason: 'provider_rejected_before_acceptance',
    })).resolves.toBe(true);
    expect(client.shouldAttemptPendingMaterialization()).toBe(false);
    expect(blockPendingDeliveryMock).toHaveBeenCalledTimes(1);

    // A weaker ambiguous_terminal_delivery block arriving before the drain retry must preserve the
    // retained precise provider_rejected_before_acceptance reason instead of downgrading it.
    await expect(client.blockPendingMessageDelivery({
      localIds: ['retry-interrupt-m1'],
      reason: 'ambiguous_terminal_delivery',
    })).resolves.toBe(true);
    expect(blockPendingDeliveryMock).toHaveBeenCalledTimes(2);
    expect(blockPendingDeliveryMock).toHaveBeenNthCalledWith(2, {
      token: 'tok',
      sessionId: 's1',
      localId: 'retry-interrupt-m1',
      reason: 'provider_rejected_before_acceptance',
    });

    // Next drain retries the exact failed interrupt-rejection block, succeeds, and materializes m2.
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'retry-interrupt-m2',
    });
    expect(blockPendingDeliveryMock).toHaveBeenCalledTimes(3);
    expect(blockPendingDeliveryMock).toHaveBeenNthCalledWith(3, {
      token: 'tok',
      sessionId: 's1',
      localId: 'retry-interrupt-m1',
      reason: 'provider_rejected_before_acceptance',
    });
    expect(materializeNextMock).toHaveBeenCalledTimes(2);
  });

  it('schedules a bounded backoff retry that wakes eligibility waits after repeated interrupt-rejection block failures, and retires parked retries if server status is already queued', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 2,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    blockPendingDeliveryMock
      .mockRejectedValueOnce(new Error('first block failure'))
      .mockRejectedValueOnce(new Error('drain retry still failing'))
      .mockResolvedValueOnce({
        pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 3 },
      });
    listDeliveryStatusesMock.mockResolvedValue([
      { localId: 'backoff-interrupt-m1', status: 'delivering' },
    ]);
    materializeNextMock
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'backoff-interrupt-m1',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 2, pendingVersion: 2 },
        message: {
          id: 'm-backoff-interrupt-1',
          seq: 95,
          localId: 'backoff-interrupt-m1',
          messageRole: 'user',
          providerAction: 'interrupt_and_send',
          deliveryState,
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'interrupt replacement' },
              localId: 'backoff-interrupt-m1',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1000,
          updatedAt: 1000,
        },
      })
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'backoff-interrupt-m2',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 4 },
        message: {
          id: 'm-backoff-interrupt-2',
          seq: 96,
          localId: 'backoff-interrupt-m2',
          messageRole: 'user',
          deliveryState,
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'later pending row' },
              localId: 'backoff-interrupt-m2',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1001,
          updatedAt: 1001,
        },
      });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'backoff-interrupt-m1',
    });
    await expect(client.blockPendingMessageDelivery({
      localIds: ['backoff-interrupt-m1'],
      reason: 'provider_rejected_before_acceptance',
    })).resolves.toBe(true);
    // Drain retry also fails transiently -> returns no_pending while bounded timer remains armed.
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toEqual({
      type: 'no_pending',
    });
    expect(blockPendingDeliveryMock).toHaveBeenCalledTimes(2);

    // Waiting consumer is woken automatically when the bounded backoff timer succeeds!
    const wakeAbort = new AbortController();
    const wakeTimeout = setTimeout(() => wakeAbort.abort(), 3_000);
    wakeTimeout.unref?.();
    try {
      await expect(client.waitForPendingEligibilityUpdate(wakeAbort.signal)).resolves.toBe(true);
    } finally {
      clearTimeout(wakeTimeout);
    }
    expect(blockPendingDeliveryMock).toHaveBeenCalledTimes(3);
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'backoff-interrupt-m2',
    });
    await client.close();
  });

  it('retires a parked interrupt-rejection block retry without replay when server status already reports queued', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    blockPendingDeliveryMock.mockRejectedValueOnce(new Error('lost response after commit'));
    materializeNextMock.mockResolvedValueOnce({
      didMaterialize: true,
      localId: 'requeued-interrupt-m1',
      didWrite: true,
      pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
      message: {
        id: 'm-requeued-interrupt-1',
        seq: 97,
        localId: 'requeued-interrupt-m1',
        messageRole: 'user',
        providerAction: 'interrupt_and_send',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'interrupt then requeued' },
            localId: 'requeued-interrupt-m1',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1002,
        updatedAt: 1002,
      },
    }).mockResolvedValueOnce({
      didMaterialize: true,
      localId: 'requeued-interrupt-m1',
      didWrite: true,
      pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 4 },
      message: {
        id: 'm-requeued-interrupt-1b',
        seq: 98,
        localId: 'requeued-interrupt-m1',
        messageRole: 'user',
        providerAction: 'send',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'interrupt then requeued' },
            localId: 'requeued-interrupt-m1',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1003,
        updatedAt: 1003,
      },
    });
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'requeued-interrupt-m1',
    });
    await expect(client.blockPendingMessageDelivery({
      localIds: ['requeued-interrupt-m1'],
      reason: 'provider_rejected_before_acceptance',
    })).resolves.toBe(true);
    expect(blockPendingDeliveryMock).toHaveBeenCalledTimes(1);
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'requeued-interrupt-m1', status: 'queued' },
    ]);
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'requeued-interrupt-m1',
    });
    // Must NOT have replayed blockPendingQueueV2Delivery over the already-requeued row!
    expect(blockPendingDeliveryMock).toHaveBeenCalledTimes(1);
    await client.close();
  });

  it('keeps materialization blocked for parked upgrade retries on server-blocked claims and never replays a retry parked during an earlier status read', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 2,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    let rejectUpgradeBlock!: (error: Error) => void;
    let resolveStaleList!: (rows: Array<{ localId: string; status: string }>) => void;
    blockPendingDeliveryMock
      .mockResolvedValueOnce({
        pendingQueueState: { known: true, pendingCount: 2, pendingBlockedCount: 1, pendingVersion: 3 },
      })
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        rejectUpgradeBlock = reject;
      }));
    listDeliveryStatusesMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolveStaleList = resolve;
    }));
    materializeNextMock.mockResolvedValueOnce({
      didMaterialize: true,
      localId: 'upgrade-interrupt-m1',
      didWrite: true,
      pendingQueueState: { known: true, pendingCount: 2, pendingVersion: 2 },
      message: {
        id: 'm-upgrade-interrupt-1',
        seq: 99,
        localId: 'upgrade-interrupt-m1',
        messageRole: 'user',
        providerAction: 'interrupt_and_send',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'upgrade interrupt' },
            localId: 'upgrade-interrupt-m1',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1004,
        updatedAt: 1004,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'upgrade-interrupt-m1',
    });
    // First a weaker delivery_outcome_uncertain block succeeds (sets serverBlockedCanonicalPendingDeliveryLocalIds);
    // with a second unblocked row remaining (pendingCount: 2, pendingBlockedCount: 1), materialization is still eligible.
    await expect(client.blockPendingMessageDelivery({
      localIds: ['upgrade-interrupt-m1'],
      reason: 'delivery_outcome_uncertain',
    })).resolves.toBe(true);
    expect(client.shouldAttemptPendingMaterialization()).toBe(true);

    // Start the precise provider_rejected_before_acceptance upgrade block AND concurrently start a status read.
    const upgradePromise = client.blockPendingMessageDelivery({
      localIds: ['upgrade-interrupt-m1'],
      reason: 'provider_rejected_before_acceptance',
      providerEffect: 'none',
    });
    const staleReconcilePromise = client.reconcilePendingQueueState({ force: true });
    await waitUntil(() => Boolean(rejectUpgradeBlock) && Boolean(resolveStaleList));

    // Upgrade block fails while stale list is still in flight -> parked in pendingCanonicalDeliveryBlockRetriesByLocalId.
    rejectUpgradeBlock(new Error('transient upgrade failure'));
    await expect(upgradePromise).resolves.toBe(true);
    expect(client.shouldAttemptPendingMaterialization()).toBe(false);

    // Stale list resolves with pre-failure 'delivering': MUST NOT replay the newly parked retry against stale truth.
    resolveStaleList([{ localId: 'upgrade-interrupt-m1', status: 'delivering' }]);
    await staleReconcilePromise;
    expect(blockPendingDeliveryMock).toHaveBeenCalledTimes(2);
    expect(client.shouldAttemptPendingMaterialization()).toBe(false);
    await client.close();
  });

  it('retires a stale blocked-delivery claim after exact authoritative absence without manufacturing acceptance', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    blockPendingDeliveryMock.mockRejectedValue(createPendingDeliveryHttpError(404, 'not-found'));
    materializeNextMock
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'stale-block-provider-m1',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 1, pendingVersion: 2 },
        message: {
          id: 'm-stale-block-provider-1',
          seq: 81,
          localId: 'stale-block-provider-m1',
          messageRole: 'user',
          deliveryState,
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'provider prompt whose block is stale' },
              localId: 'stale-block-provider-m1',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1000,
          updatedAt: 1000,
        },
      })
      .mockResolvedValueOnce({
        didMaterialize: true,
        localId: 'stale-block-provider-m2',
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingVersion: 4 },
        message: {
          id: 'm-stale-block-provider-2',
          seq: 82,
          localId: 'stale-block-provider-m2',
          messageRole: 'user',
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'next prompt after stale block claim' },
              localId: 'stale-block-provider-m2',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 1001,
          updatedAt: 1001,
        },
      });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'stale-block-provider-m1',
      deliveryState,
    });

    await expect(client.blockPendingMessageDelivery({
      localIds: ['stale-block-provider-m1'],
      reason: 'runtime_disposed_before_delivery',
    })).resolves.toBe(false);
    expect(client.shouldAttemptPendingMaterialization()).toBe(false);

    listDeliveryStatusesMock.mockResolvedValueOnce([]);
    const secondResult = await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    expect(materializeNextMock).toHaveBeenCalledTimes(2);
    expect(secondResult).toMatchObject({
      type: 'materialized',
      localId: 'stale-block-provider-m2',
    });
    expect(blockPendingDeliveryMock).toHaveBeenCalledTimes(1);
    expect(hasProviderInputAcceptance(client, 'stale-block-provider-m1')).toBe(false);
  });

  it('does not use turn-end catch-up as a hidden transcript queue for canonical pending deliveries', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    // The provider-delivery row is still delivering server-side (single delivery truth).
    listDeliveryStatusesMock.mockResolvedValue([{ localId: 'canonical-pending-local', status: 'delivering' }]);
    const delivered: unknown[] = [];
    client.onUserMessage((message, info) => delivered.push({ message, info }));
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'canonical-pending-local',
      didWrite: true,
      pendingQueueState: { pendingCount: 1, pendingVersion: 2 },
      message: {
        id: 'm-canonical-pending',
        seq: 44,
        localId: 'canonical-pending-local',
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'canonical pending prompt' },
            localId: 'canonical-pending-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
    expect(delivered).toHaveLength(1);

    await client.sessionTurnLifecycle.beginTurn({ provider: 'claude' });
    catchUpMock.mockClear();
    await client.sessionTurnLifecycle.completeTurn({ provider: 'claude' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(catchUpMock).not.toHaveBeenCalled();
  });

  it('does not invoke provider input from delayed transcript catch-up after a Queue V2 handoff and runner restart', async () => {
    const localId = 'queue-owned-restart-local';
    const providerInvocations: string[] = [];
    const firstClient = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    await waitForCurrentPendingInputContract(firstClient);
    firstClient.onUserMessage((message) => {
      providerInvocations.push(message.content.text);
    });
    materializeNextMock.mockResolvedValue(createProviderDeliveryMaterializeResult(localId));

    await expect(firstClient.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId,
      seq: null,
    });
    expect(providerInvocations).toEqual([`prompt ${localId}`]);
    await firstClient.close();

    const delayedTranscriptUpdate = {
      id: `catchup-message-${localId}`,
      createdAt: 2_000,
      body: {
        t: 'new-message',
        sid: 's1',
        message: {
          id: `message-${localId}`,
          seq: 44,
          localId,
          messageRole: 'user',
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: `prompt ${localId}` },
              localId,
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          createdAt: 2_000,
          updatedAt: 2_000,
        },
      },
    };
    const replacementClient = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 0,
      pendingVersion: 3,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    replacementClient.onUserMessage((message) => {
      providerInvocations.push(message.content.text);
    });
    (replacementClient as unknown as {
      handleUpdate(
        update: unknown,
        opts: {
          source: 'session-scoped';
          catchUpAfterSeq: number;
          catchUpAuthorization: 'explicit_cursor';
        },
      ): void;
    }).handleUpdate(delayedTranscriptUpdate, {
      source: 'session-scoped',
      catchUpAfterSeq: 0,
      catchUpAuthorization: 'explicit_cursor',
    });

    expect(providerInvocations).toEqual([`prompt ${localId}`]);
  });

  it('does not loop materializing the same queued provider-delivery localId while it remains unresolved', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    // The provider-delivery row is still delivering server-side (single delivery truth).
    listDeliveryStatusesMock.mockResolvedValue([{ localId: 'repeat-provider-local', status: 'delivering' }]);
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'repeat-provider-local',
      didWrite: false,
      pendingQueueState: { pendingCount: 1, pendingVersion: 2 },
      message: {
        id: 'm-repeat-provider',
        seq: 45,
        localId: 'repeat-provider-local',
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'repeat provider prompt' },
            localId: 'repeat-provider-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'repeat-provider-local',
      deliveryState,
    });
    expect(client.shouldAttemptPendingMaterialization()).toBe(false);
    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toEqual({
      type: 'no_pending',
    });
    expect(materializeNextMock).toHaveBeenCalledTimes(1);
  });

  it('tracks provider-claimed materialized localIds for provider-acceptance cleanup', async () => {
    const deliveryState = { mode: 'provider' as const, unresolved: true };
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    const delivered: unknown[] = [];
    client.onUserMessage((message, info) => delivered.push({ message, info }));
    materializeNextMock.mockResolvedValue({
      didMaterialize: true,
      localId: 'provider-claim-local',
      didWrite: false,
      pendingQueueState: { pendingCount: 1, pendingVersion: 2 },
      message: {
        id: 'm-provider-claim',
        seq: null,
        localId: 'provider-claim-local',
        messageRole: 'user',
        deliveryState,
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: 'claimed provider prompt' },
            localId: 'provider-claim-local',
            meta: { source: 'ui', sentFrom: 'web' },
          },
        },
        createdAt: 1000,
        updatedAt: 1000,
      },
    });

    await expect(client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).resolves.toMatchObject({
      type: 'materialized',
      localId: 'provider-claim-local',
      seq: null,
      deliveryState,
    });

    expect(delivered).toHaveLength(1);
    expect(
      (client as unknown as { hasPendingQueueMaterializedLocalId(localId: string): boolean })
        .hasPendingQueueMaterializedLocalId('provider-claim-local'),
    ).toBe(true);
  });

  it('still materializes on the exact connected session socket while its supervisor is reconnecting', async () => {
    supervisorPhase = 'connecting';
    try {
      const client = await createClient({
        latestTurnStatus: 'completed',
        pendingCount: 1,
        pendingVersion: 1,
      });
      materializeNextMock.mockResolvedValue({ didMaterialize: false });

      const result = await client.materializeNextPendingMessageSafely();

      expect(result.type).not.toBe('deferred');
      expect(materializeNextMock).toHaveBeenCalledWith(expect.objectContaining({ socket: sessionSocketStub }));
    } finally {
      supervisorPhase = 'online';
    }
  });

  it('returns typed auth failure while the supervisor is auth_failed', async () => {
    supervisorPhase = 'auth_failed';
    try {
      const client = await createClient({
        latestTurnStatus: 'completed',
        pendingCount: 1,
        pendingVersion: 1,
      });

      const result = await client.materializeNextPendingMessageSafely();

      expect(result).toEqual({ type: 'auth_failure', statusCode: 401 });
      expect(materializeNextMock).not.toHaveBeenCalled();
    } finally {
      supervisorPhase = 'online';
    }
  });

});
