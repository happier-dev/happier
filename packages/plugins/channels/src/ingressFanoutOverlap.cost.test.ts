import {
  PluginError,
  type PluginInvocationContext,
  type PluginServices,
  type TargetedContributionSnapshot,
  type TargetedContributionsService,
} from '@happier-dev/plugin-sdk';
import { getPluginMachineExecutionRouting } from '@happier-dev/plugin-sdk/actions';
import type { TargetedContributionPointRef } from '@happier-dev/plugin-sdk/contributions';
import type { ConversationProviderObservationIngestInputV1 } from '@happier-dev/channels-protocol/v1';
import { describe, expect, it } from 'vitest';

import { ingestConversationProviderObservationForInvocation } from './ingress.js';
import {
  importHmacSha256Key,
  signLengthPrefixedUtf8HmacSha256Base64Url,
  tryDecodeBase64Url,
} from './privateRowIdentity.js';
import { boundSessionIngressFixture } from './testkit/channelsJourney.js';
import {
  createCurrentConversationConnectionFixture,
  type ConversationConnectionFixtureAuthority,
} from './testkit/currentConnectionFixture.js';
import { MemoryCollection, type StoredRow } from './testkit/memoryCollection.js';

const TELEGRAM_PROVIDER_PLUGIN_ID = 'happier.channel.telegram';
const ROUTING_IDENTITY_KEY = 'r'.repeat(43);

const TELEGRAM_EXECUTION_ORIGIN = {
  serverIdentityId: 'srv_account_one',
  materializationRef: {
    machineId: 'machine-1',
    materializationId: 'telegram-install-1',
    pluginId: TELEGRAM_PROVIDER_PLUGIN_ID,
  },
} as const;

const TELEGRAM_CONNECTION_AUTHORITY = {
  providerPluginId: TELEGRAM_PROVIDER_PLUGIN_ID,
  providerContributionSelection: {
    contributionId: 'telegram-test-provider',
  },
  providerSetupInput: { source: 'test' },
  credentialRef: {
    service: { pluginId: TELEGRAM_PROVIDER_PLUGIN_ID, localId: 'telegram-bot' },
    accountId: 'telegram-account-1',
  },
  transportOrigin: {
    serverIdentityId: 'srv_account_one',
    machineId: 'machine-1',
  },
  providerConnectionKey: 'telegram-bot:12345',
  providerConfig: { botUsername: 'happier_bot' },
  routingIdentityKey: ROUTING_IDENTITY_KEY,
  integrationPrincipal: { id: 'telegram:bot:12345', label: 'Happier' },
  authorityEpoch: 4,
} as const satisfies ConversationConnectionFixtureAuthority;

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function expectedObligationIndexByRowId(
  bindingIds: readonly string[],
  occurrenceId: string,
): Promise<ReadonlyMap<string, number>> {
  const rawKey = tryDecodeBase64Url(ROUTING_IDENTITY_KEY);
  if (rawKey === null) throw new Error('Invalid test routingIdentityKey');
  const key = await importHmacSha256Key(globalThis.crypto.subtle, rawKey);
  const indexByRowId = new Map<string, number>();
  for (let index = 0; index < bindingIds.length; index += 1) {
    const rowId = await signLengthPrefixedUtf8HmacSha256Base64Url({
      subtle: globalThis.crypto.subtle,
      key,
      parts: ['channels:ingress:v1', 'ingress-obligation', 'connection-1', bindingIds[index]!, occurrenceId],
    });
    indexByRowId.set(rowId, index);
  }
  return indexByRowId;
}

function createSocketConnection() {
  return createCurrentConversationConnectionFixture({
    connectionId: 'connection-1',
    authority: TELEGRAM_CONNECTION_AUTHORITY,
    transport: { kind: 'socket' },
    overlapSafety: 'safe',
    replayContinuity: 'none',
    outboundTextLimit: { maximum: 4_096, unit: 'utf8Bytes' },
  });
}

function createSessionBinding(index: number) {
  const bindingId = `binding-${index + 1}`;
  const sessionId = `session-${index + 1}`;
  return {
    id: bindingId,
    'record-kind': 'binding',
    v: 1,
    'connection-id': 'connection-1',
    'binding-id': bindingId,
    'session-id': sessionId,
    'created-at': 1,
    'updated-at': 1,
    payload: {
      endpoint: {
        kind: 'direct',
        audience: 'direct',
        id: 'telegram:chat:100',
      },
      target: {
        kind: 'session',
        sessionId,
        policy: {
          deliveryMode: 'repliesOnly',
          permissionCeiling: 'read-only',
          approvals: { kind: 'off' },
          newSession: { kind: 'off' },
        },
      },
      allowedPrincipalIds: ['telegram:user:42'],
      allowBotSenders: false,
      inputMode: 'directMentionsOnly',
      inboundDebounceMs: 0,
      linkPreviewPolicy: 'suppress',
      senderFeedback: 'off',
      authorityEpoch: 7,
      enabled: true,
      deletionState: 'none',
    },
  } as const;
}

function createSocketObservation(
  occurrenceId: string,
  messageRevision: string,
): ConversationProviderObservationIngestInputV1 {
  const now = Date.now();
  return {
    connectionId: 'connection-1',
    authorityEpoch: 4,
    entry: {
      observation: {
        kind: 'fullText',
        observation: {
          v: 1,
          occurrenceId,
          occurredAt: now,
          transport: { kind: 'socket' },
          endpoint: {
            kind: 'direct',
            audience: 'direct',
            id: 'telegram:chat:100',
          },
          actor: {
            principalId: 'telegram:user:42',
            label: 'Ada',
            kind: 'human',
            isIntegrationSelf: false,
          },
          message: {
            id: `telegram:message:${messageRevision}`,
            revision: messageRevision,
            text: 'Fan-out message across matched bindings',
            addressingEvidence: 'none',
            contentProvenance: 'original',
            providerTimestamp: now,
          },
        },
      },
      eventCandidate: null,
    },
  };
}

class InstrumentedStateCollection extends MemoryCollection {
  constructor(
    private readonly hooks: Readonly<{
      onGet?: (input: Readonly<{
        rowId: string;
        signal?: AbortSignal;
        read: () => Promise<StoredRow | null>;
      }>) => Promise<StoredRow | null>;
      onBatch?: (input: Readonly<{
        operations: readonly Readonly<Record<string, unknown>>[];
        signal?: AbortSignal;
        run: () => ReturnType<MemoryCollection['batch']>;
      }>) => ReturnType<MemoryCollection['batch']>;
    }>,
  ) {
    super();
  }

  override async get(
    rowId: string,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<StoredRow | null> {
    const read = () => super.get(rowId);
    if (this.hooks.onGet !== undefined) {
      return await this.hooks.onGet({
        rowId,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
        read,
      });
    }
    return await read();
  }

  override async batch(
    operations: readonly Readonly<Record<string, unknown>>[],
    options?: Readonly<{ signal?: AbortSignal }>,
  ): ReturnType<MemoryCollection['batch']> {
    const run = () => super.batch(operations);
    if (this.hooks.onBatch !== undefined) {
      return await this.hooks.onBatch({
        operations,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
        run,
      });
    }
    return await run();
  }
}

async function createFanoutFixture(input: Readonly<{
  bindingCount: number;
  signal?: AbortSignal;
  onGet?: ConstructorParameters<typeof InstrumentedStateCollection>[0]['onGet'];
  onBatch?: ConstructorParameters<typeof InstrumentedStateCollection>[0]['onBatch'];
}>) {
  const bindingIds = Array.from({ length: input.bindingCount }, (_, index) => `binding-${index + 1}`);
  const sessionIds = Array.from({ length: input.bindingCount }, (_, index) => `session-${index + 1}`);
  const availableSessions = new Set(sessionIds);
  const dispatchedSessionIds: string[] = [];

  const state = new InstrumentedStateCollection({
    ...(input.onGet === undefined ? {} : { onGet: input.onGet }),
    ...(input.onBatch === undefined ? {} : { onBatch: input.onBatch }),
  });

  await state.put(createSocketConnection() as unknown as Record<string, unknown>, {
    expectedRevision: 'absent',
  });
  for (let index = 0; index < input.bindingCount; index += 1) {
    await state.put(createSessionBinding(index) as unknown as Record<string, unknown>, {
      expectedRevision: 'absent',
    });
  }

  const targetedContributions: TargetedContributionsService = Object.freeze({
    observeForSelf<TContribution>(
      _point: TargetedContributionPointRef<TContribution>,
      _options: Readonly<{ onInvalidated: () => void }>,
    ) {
      return Object.freeze({
        dispose() {},
        async readCurrent(): Promise<TargetedContributionSnapshot<TContribution>> {
          return {
            occurrenceId: 'channels-fanout-cost-occurrence',
            sourceCustody: { kind: 'development', registeredRootId: 'channels-fanout-cost-root' },
            contributions: [] as unknown as readonly TContribution[],
          };
        },
      });
    },
  });

  const services = {
    logger: {
      debug() {},
      info() {},
      warn() {},
      error() {},
      diagnostic() {},
    },
    notifications: {
      send: async () => ({ deliveries: [], replayed: false }),
    },
    settings: {
      forScope: () => ({
        get: async () => 3,
      }),
    },
    events: {
      host: { subscribe: () => ({ dispose() {} }) },
      plugin: {
        emit: async () => ({ status: 'admitted' as const, sequence: 1, subscriberCount: 0 }),
        subscribe: () => ({ dispose() {} }),
      },
    },
    storage: {
      account: {
        collection: () => state,
      },
    },
    actions: {
      execute: async () => {
        throw new Error('Unexpected host action execution during fan-out ingress cost test');
      },
      executeAdmittedTargetedOperationWithExecutionOrigin: async () => {
        throw new Error('Unexpected targeted operation execution during fan-out ingress cost test');
      },
      getCurrentExecutionRouting: async () => ({
        ...getPluginMachineExecutionRouting(TELEGRAM_EXECUTION_ORIGIN),
        pluginId: 'happier.channels',
      }),
    },
    targetedContributions,
    sessions: {
      watch: () => ({ dispose() {} }),
      get: async (sessionId: string) => availableSessions.has(sessionId)
        ? {
          send: async () => {
            dispatchedSessionIds.push(sessionId);
            return { status: 'accepted' as const, localId: `pending-${sessionId}` };
          },
          summary: async () => ({
            id: sessionId,
            state: 'idle' as const,
            runtimeAvailability: { status: 'available' as const },
            storagePolicy: 'optional' as const,
            encryptionMode: 'plain' as const,
            updatedAtMs: 1,
          }),
        }
        : null,
    },
  } as unknown as PluginServices;
  services.sessions.forChannelIngress = boundSessionIngressFixture(services.sessions.get);

  const context: PluginInvocationContext = {
    invokedAtMs: 1_700_000_000_000,
    plugin: { id: 'happier.channels', version: '0.0.0' },
    contribution: {
      id: 'provider/observation-ingest-v1',
      qualifiedId: 'happier.channels/actions/provider/observation-ingest-v1',
    },
    surface: 'plugin',
    caller: {
      kind: 'plugin',
      pluginId: TELEGRAM_PROVIDER_PLUGIN_ID,
      contribution: {
        id: 'channel-poller',
        qualifiedId: `${TELEGRAM_PROVIDER_PLUGIN_ID}/background/channel-poller`,
      },
      occurrenceId: 'channels-fanout-cost-provider-occurrence',
      sourceCustody: { kind: 'development', registeredRootId: 'channels-fanout-cost-provider-root' },
      materialization: TELEGRAM_EXECUTION_ORIGIN.materializationRef,
      executionOrigin: TELEGRAM_EXECUTION_ORIGIN,
    },
    signal: input.signal ?? new AbortController().signal,
    services,
  };

  return { state, context, bindingIds, sessionIds, dispatchedSessionIds };
}

describe('Channels ingress fan-out obligation overlap cost contract', () => {
  it('overlaps pre-batch obligation existence reads across matched bindings with reverse-order completion, matched counts, and exact declaration order', async () => {
    const bindingCount = 6;
    const bindingIds = Array.from({ length: bindingCount }, (_, index) => `binding-${index + 1}`);
    const occurrenceId = 'telegram:update:fanout-reverse-1';
    const obligationIndexByRowId = await expectedObligationIndexByRowId(bindingIds, occurrenceId);

    const gates = Array.from({ length: bindingCount }, () => createDeferred<void>());
    const fallbackTimers: ReturnType<typeof setTimeout>[] = [];
    const seenRowIds = new Set<string>();
    const completionOrder: number[] = [];
    const capturedBatchPutBindingIds: string[] = [];
    let batchCalls = 0;
    let activeGets = 0;
    let peakGets = 0;
    let obligationGetCount = 0;
    let arrivedCount = 0;
    let releasedReverse = false;

    const fixture = await createFanoutFixture({
      bindingCount,
      onGet: async ({ rowId, read }) => {
        const memberIndex = obligationIndexByRowId.get(rowId);
        if (memberIndex === undefined || batchCalls > 0) return await read();
        obligationGetCount += 1;
        seenRowIds.add(rowId);
        activeGets += 1;
        peakGets = Math.max(peakGets, activeGets);
        arrivedCount += 1;
        const gate = gates[memberIndex]!;
        const fallbackTimer = setTimeout(() => {
          gate.resolve();
        }, 25);
        fallbackTimers.push(fallbackTimer);
        if (arrivedCount === bindingCount && !releasedReverse) {
          releasedReverse = true;
          for (const timer of fallbackTimers) clearTimeout(timer);
          void (async () => {
            for (let idx = bindingCount - 1; idx >= 0; idx -= 1) {
              gates[idx]!.resolve();
              await Promise.resolve();
              await Promise.resolve();
            }
          })();
        }
        try {
          await gate.promise;
          completionOrder.push(memberIndex);
          return await read();
        } finally {
          clearTimeout(fallbackTimer);
          activeGets -= 1;
        }
      },
      onBatch: async ({ operations, run }) => {
        batchCalls += 1;
        if (batchCalls === 1) {
          for (const operation of operations) {
            if (operation.kind === 'put' && operation.value !== null && typeof operation.value === 'object') {
              const bindingId = (operation.value as Record<string, unknown>)['binding-id'];
              if (typeof bindingId === 'string') capturedBatchPutBindingIds.push(bindingId);
            }
          }
        }
        return await run();
      },
    });

    await ingestConversationProviderObservationForInvocation(
      createSocketObservation(occurrenceId, 'fanout-reverse-1'),
      fixture.context,
    );

    expect(obligationGetCount).toBe(bindingCount);
    expect(seenRowIds.size).toBe(bindingCount);
    expect(activeGets).toBe(0);
    expect(peakGets).toBe(bindingCount);
    expect(completionOrder).toEqual([5, 4, 3, 2, 1, 0]);
    expect(capturedBatchPutBindingIds).toEqual(fixture.bindingIds);
    expect(fixture.dispatchedSessionIds).toEqual(fixture.sessionIds);
  });

  it('overlaps conflict-rejoin obligation reads on collection.batch conflict with reverse-order completion, matched counts, and exact declaration order', async () => {
    const bindingCount = 6;
    const bindingIds = Array.from({ length: bindingCount }, (_, index) => `binding-${index + 1}`);
    const occurrenceId = 'telegram:update:fanout-conflict-1';
    const obligationIndexByRowId = await expectedObligationIndexByRowId(bindingIds, occurrenceId);

    const gates = Array.from({ length: bindingCount }, () => createDeferred<void>());
    const fallbackTimers: ReturnType<typeof setTimeout>[] = [];
    const rejoinSeenRowIds = new Set<string>();
    const rejoinCompletionOrder: number[] = [];
    let batchCalls = 0;
    let rejoinPhase = false;
    let activeRejoinGets = 0;
    let peakRejoinGets = 0;
    let rejoinGetCount = 0;
    let arrivedRejoinCount = 0;
    let releasedReverse = false;

    const fixture = await createFanoutFixture({
      bindingCount,
      onGet: async ({ rowId, read }) => {
        const memberIndex = obligationIndexByRowId.get(rowId);
        if (memberIndex === undefined || !rejoinPhase) {
          return await read();
        }
        rejoinGetCount += 1;
        rejoinSeenRowIds.add(rowId);
        activeRejoinGets += 1;
        peakRejoinGets = Math.max(peakRejoinGets, activeRejoinGets);
        arrivedRejoinCount += 1;
        const gate = gates[memberIndex]!;
        const fallbackTimer = setTimeout(() => {
          gate.resolve();
        }, 25);
        fallbackTimers.push(fallbackTimer);
        if (arrivedRejoinCount === bindingCount && !releasedReverse) {
          releasedReverse = true;
          for (const timer of fallbackTimers) clearTimeout(timer);
          void (async () => {
            for (let idx = bindingCount - 1; idx >= 0; idx -= 1) {
              gates[idx]!.resolve();
              await Promise.resolve();
              await Promise.resolve();
            }
          })();
        }
        try {
          await gate.promise;
          rejoinCompletionOrder.push(memberIndex);
          return await read();
        } finally {
          clearTimeout(fallbackTimer);
          activeRejoinGets -= 1;
        }
      },
      onBatch: async ({ operations, run }) => {
        batchCalls += 1;
        if (batchCalls === 1) {
          // Simulate a concurrent worker winning the exact batch put before our CAS returned.
          await run();
          rejoinPhase = true;
          const firstOp = operations[0];
          const firstRowId = firstOp?.kind === 'put' && firstOp.value !== null && typeof firstOp.value === 'object'
            ? String((firstOp.value as Record<string, unknown>).id)
            : 'conflict-row';
          return {
            status: 'conflict' as const,
            conflicts: [{ rowId: firstRowId, revision: 1, deleted: false }],
          };
        }
        return await run();
      },
    });

    await ingestConversationProviderObservationForInvocation(
      createSocketObservation(occurrenceId, 'fanout-conflict-1'),
      fixture.context,
    );

    expect(rejoinGetCount).toBe(bindingCount);
    expect(rejoinSeenRowIds.size).toBe(bindingCount);
    expect(activeRejoinGets).toBe(0);
    expect(peakRejoinGets).toBe(bindingCount);
    expect(rejoinCompletionOrder).toEqual([5, 4, 3, 2, 1, 0]);
    expect(fixture.dispatchedSessionIds).toEqual(fixture.sessionIds);
  });

  it('settles all overlapping prefetch reads and throws the first declaration-order error deterministically under out-of-order partial failure', async () => {
    const bindingCount = 6;
    const bindingIds = Array.from({ length: bindingCount }, (_, index) => `binding-${index + 1}`);
    const occurrenceId = 'telegram:update:fanout-partial-fail-1';
    const obligationIndexByRowId = await expectedObligationIndexByRowId(bindingIds, occurrenceId);

    const gates = Array.from({ length: bindingCount }, () => createDeferred<void>());
    const fallbackTimers: ReturnType<typeof setTimeout>[] = [];
    let batchCalls = 0;
    let activeGets = 0;
    let peakGets = 0;
    let obligationGetCount = 0;
    let arrivedCount = 0;
    let scheduledSettlement = false;

    const fixture = await createFanoutFixture({
      bindingCount,
      onGet: async ({ rowId, read }) => {
        const memberIndex = obligationIndexByRowId.get(rowId);
        if (memberIndex === undefined) return await read();
        obligationGetCount += 1;
        activeGets += 1;
        peakGets = Math.max(peakGets, activeGets);
        arrivedCount += 1;
        const gate = gates[memberIndex]!;
        const fallbackTimer = setTimeout(() => {
          if (memberIndex === 0) {
            gate.reject(new PluginError({
              code: 'channels_test_prefetch_index_0',
              message: 'first declaration-order prefetch failure',
              retryable: true,
            }));
          } else if (memberIndex === 3) {
            gate.reject(new PluginError({
              code: 'channels_test_prefetch_index_3',
              message: 'late-index early prefetch failure',
              retryable: true,
            }));
          } else {
            gate.resolve();
          }
        }, 25);
        fallbackTimers.push(fallbackTimer);
        if (arrivedCount === bindingCount && !scheduledSettlement) {
          scheduledSettlement = true;
          for (const timer of fallbackTimers) clearTimeout(timer);
          // Reject late index #3 immediately, resolve healthy siblings, then reject index #0 last.
          gates[3]!.reject(new PluginError({
            code: 'channels_test_prefetch_index_3',
            message: 'late-index early prefetch failure',
            retryable: true,
          }));
          gates[1]!.resolve();
          gates[2]!.resolve();
          gates[4]!.resolve();
          gates[5]!.resolve();
          setTimeout(() => {
            gates[0]!.reject(new PluginError({
              code: 'channels_test_prefetch_index_0',
              message: 'first declaration-order prefetch failure',
              retryable: true,
            }));
          }, 15);
        }
        try {
          await gate.promise;
          return await read();
        } finally {
          clearTimeout(fallbackTimer);
          activeGets -= 1;
        }
      },
      onBatch: async ({ run }) => {
        batchCalls += 1;
        return await run();
      },
    });

    await expect(
      ingestConversationProviderObservationForInvocation(
        createSocketObservation(occurrenceId, 'fanout-partial-fail-1'),
        fixture.context,
      ),
    ).rejects.toMatchObject({
      code: 'channels_test_prefetch_index_0',
    });

    expect(peakGets).toBe(bindingCount);
    expect(obligationGetCount).toBe(bindingCount);
    expect(activeGets).toBe(0);
    expect(batchCalls).toBe(0);
    expect(fixture.dispatchedSessionIds).toEqual([]);
  });

  it('fails fast on a pre-aborted AbortSignal with zero storage reads or dispatches', async () => {
    const controller = new AbortController();
    controller.abort(new Error('pre-aborted'));
    let totalGetCalls = 0;
    let batchCalls = 0;

    const fixture = await createFanoutFixture({
      bindingCount: 6,
      signal: controller.signal,
      onGet: async ({ read }) => {
        totalGetCalls += 1;
        return await read();
      },
      onBatch: async ({ run }) => {
        batchCalls += 1;
        return await run();
      },
    });

    await expect(
      ingestConversationProviderObservationForInvocation(
        createSocketObservation('telegram:update:fanout-preabort-1', 'fanout-preabort-1'),
        fixture.context,
      ),
    ).rejects.toMatchObject({
      code: 'channels_ingress_cancelled',
    });

    expect(totalGetCalls).toBe(0);
    expect(batchCalls).toBe(0);
    expect(fixture.dispatchedSessionIds).toEqual([]);
  });

  it('propagates mid-flight AbortSignal cancellation to all overlapping obligation reads and settles cleanly before throwing', async () => {
    const bindingCount = 6;
    const bindingIds = Array.from({ length: bindingCount }, (_, index) => `binding-${index + 1}`);
    const occurrenceId = 'telegram:update:fanout-midabort-1';
    const obligationIndexByRowId = await expectedObligationIndexByRowId(bindingIds, occurrenceId);

    const controller = new AbortController();
    let batchCalls = 0;
    let activeGets = 0;
    let peakGets = 0;
    let arrivedCount = 0;
    let abortedObservers = 0;
    let abortFallbackTimer: ReturnType<typeof setTimeout> | undefined;

    const fixture = await createFanoutFixture({
      bindingCount,
      signal: controller.signal,
      onGet: async ({ rowId, signal, read }) => {
        const memberIndex = obligationIndexByRowId.get(rowId);
        if (memberIndex === undefined) return await read();
        activeGets += 1;
        peakGets = Math.max(peakGets, activeGets);
        arrivedCount += 1;
        if (arrivedCount === 1 && abortFallbackTimer === undefined) {
          abortFallbackTimer = setTimeout(() => {
            if (!controller.signal.aborted) controller.abort(new Error('mid-flight-cancel'));
          }, 25);
        }
        if (arrivedCount === bindingCount) {
          if (abortFallbackTimer !== undefined) clearTimeout(abortFallbackTimer);
          queueMicrotask(() => {
            if (!controller.signal.aborted) controller.abort(new Error('mid-flight-cancel'));
          });
        }
        try {
          await new Promise<void>((_, reject) => {
            const onAbort = () => {
              abortedObservers += 1;
              reject(signal?.reason ?? new Error('aborted'));
            };
            if (signal?.aborted) {
              onAbort();
              return;
            }
            signal?.addEventListener('abort', onAbort, { once: true });
          });
          return await read();
        } finally {
          activeGets -= 1;
        }
      },
      onBatch: async ({ run }) => {
        batchCalls += 1;
        return await run();
      },
    });

    try {
      await expect(
        ingestConversationProviderObservationForInvocation(
          createSocketObservation(occurrenceId, 'fanout-midabort-1'),
          fixture.context,
        ),
      ).rejects.toMatchObject({
        code: 'channels_ingress_cancelled',
      });
    } finally {
      if (abortFallbackTimer !== undefined) clearTimeout(abortFallbackTimer);
    }

    expect(peakGets).toBe(bindingCount);
    expect(abortedObservers).toBe(bindingCount);
    expect(activeGets).toBe(0);
    expect(batchCalls).toBe(0);
    expect(fixture.dispatchedSessionIds).toEqual([]);
  });
});
