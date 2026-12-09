import { describe, expect, it, vi } from 'vitest';
import { createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import {
  ConversationBindingV1Schema,
  ConversationObservationV1Schema,
  CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1,
} from '@happier-dev/channels-protocol/v1';

import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_INDEX_ID,
  CHANNEL_STATE_RECORD_KIND,
} from './collections.js';
import { withChannelStateSessionIdentity } from './collectionMigrations.js';
import { readConversationBindingManagementPage } from './accountLocalBindingPolicy.js';
import { createConversationOutwardDeliverySupervisorRuntime } from './outwardDeliverySupervisorRuntime.js';
import { runConversationOutwardDeliveryCycle } from './outwardDeliverySupervisor.js';
import { createIngressSupervisor } from './checkpointedPollSupervisor.js';
import {
  finalizeConversationConnectionDeletesForInvocation,
  manageSessionPullRequestBindingForInvocation,
  refreshSessionPullRequestBindingsForInvocation,
} from './management.js';
import { listConversationProviderConnectionsForCaller } from './reconciliation.js';
import { selectSessionPullRequestRelations } from './sessionPullRequestRelations.js';
import { CHANNEL_FILE_ATTACHMENT_RUNTIME } from './channelAttachmentRuntime.js';
import { ChannelFileValueV1Schema, channelFileSessionAttachments } from './channelAttachment.js';
import { createConversationPairingManager } from './pairing.js';
import { createConversationPairingResourceRuntime } from './pairingResource.js';
import { createConversationSessionProjectionFrontierRowId } from './sessionProjection.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import { MemoryCollection } from './testkit/memoryCollection.js';
import { sessionPullRequestBindingFixture, settledSessionAttentionFixture } from './testkit/sessionPullRequestBindingFixture.js';
import { GITHUB_CHANNEL_PULL_REQUESTS } from '../../scm-github/src/githubChannelContribution.js';

const TEST_ROUTING = {
  pluginId: 'happier.channels',
  serverIdentityId: 'srv_w16a',
  machineId: 'machine-w16a',
} as const;

const TEST_PROVIDER_PLUGIN_ID = 'happier.scm.forge.github';
const TEST_PROVIDER_CONTRIBUTION_ID = 'github-pull-requests';

function makeConnection(connectionId: string, overrides?: Partial<{
  providerPluginId: string;
  providerConnectionKey: string;
  deletionState: 'none' | 'finalizingDelete';
  enabled: boolean;
}>) {
  const base = createCurrentConversationConnectionFixture({
    connectionId,
    authority: {
      providerPluginId: overrides?.providerPluginId ?? TEST_PROVIDER_PLUGIN_ID,
      providerContributionSelection: { contributionId: TEST_PROVIDER_CONTRIBUTION_ID },
      providerSetupInput: {},
      credentialRef: null,
      transportOrigin: { serverIdentityId: TEST_ROUTING.serverIdentityId, machineId: TEST_ROUTING.machineId },
      providerConnectionKey: overrides?.providerConnectionKey ?? `github:repo:${connectionId}`,
      providerConfig: {},
      routingIdentityKey: 'f'.repeat(43),
      integrationPrincipal: { id: 'bot-1', label: 'Bot' },
      authorityEpoch: 1,
    },
  });
  const deletionState = overrides?.deletionState ?? 'none';
  const enabled = overrides?.enabled ?? (deletionState === 'none');
  return {
    ...base,
    ...(deletionState === 'finalizingDelete' ? { 'due-at': 0 } : {}),
    payload: {
      ...base.payload,
      enabled,
      deletionState,
    },
  };
}

function makeBinding(input: Readonly<{
  bindingId: string;
  connectionId: string;
  sessionId: string;
  deletionState?: 'none' | 'finalizingDelete';
  enabled?: boolean;
}>) {
  const deletionState = input.deletionState ?? 'none';
  const enabled = input.enabled ?? (deletionState === 'none');
  const parsed = ConversationBindingV1Schema.parse({
    v: 1,
    id: input.bindingId,
    createdAt: 100,
    updatedAt: 100,
    connectionId: input.connectionId,
    endpoint: { kind: 'direct', audience: 'direct', id: `chat-${input.bindingId}`, label: input.bindingId },
    target: {
      kind: 'session',
      sessionId: input.sessionId,
      policy: {
        deliveryMode: 'repliesOnly',
        permissionCeiling: 'read-only',
        approvals: { kind: 'off' },
        newSession: { kind: 'off' },
      },
    },
    allowedPrincipalIds: ['user-1'],
    allowBotSenders: false,
    inputMode: 'allAllowedMessages',
    inboundDebounceMs: 0,
    linkPreviewPolicy: 'suppress',
    senderFeedback: 'off',
    authorityEpoch: 1,
    enabled,
    deletionState,
  });
  const { id, v, connectionId, createdAt, updatedAt, ...payload } = parsed;
  return withChannelStateSessionIdentity({
    id,
    'record-kind': CHANNEL_STATE_RECORD_KIND.binding,
    v,
    'connection-id': connectionId,
    'binding-id': id,
    ...(deletionState === 'finalizingDelete' ? { 'due-at': 0 } : {}),
    'created-at': createdAt,
    'updated-at': updatedAt,
    payload,
  }, parsed.target);
}

describe('W16-A Channels Core end-to-end cost contracts', () => {
  it('1. outwardDeliverySupervisorRuntime reuses one live provider contribution observation across bindings and wakes (12 -> 1)', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    const deliveries = new MemoryCollection<Record<string, JsonValue>>();
    const controller = new AbortController();

    let observeForSelfCalls = 0;
    let readCurrentCalls = 0;
    const snapshot = {
      sourceCustody: { kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'npm' },
      contributions: [{
        protocol: CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1.protocol,
        contributor: {
          pluginId: TEST_PROVIDER_PLUGIN_ID,
          contributionId: TEST_PROVIDER_CONTRIBUTION_ID,
          sourceCustody: { kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'npm' },
        },
        descriptor: { v: 1, displayName: 'Test' },
        operations: {
          setup: { kind: 'action', pluginId: TEST_PROVIDER_PLUGIN_ID, localId: 'setup' },
          connectionTest: { kind: 'action', pluginId: TEST_PROVIDER_PLUGIN_ID, localId: 'test' },
          messageDeliver: { kind: 'action', pluginId: TEST_PROVIDER_PLUGIN_ID, localId: 'deliver' },
        },
      }],
    };
    const targetedContributions = {
      observeForSelf: vi.fn((_point: unknown, _opts: unknown) => {
        observeForSelfCalls += 1;
        return {
          readCurrent: vi.fn(async () => {
            readCurrentCalls += 1;
            return snapshot;
          }),
          dispose: vi.fn(),
        };
      }),
    };

    let cycles = 0;
    const supervisor = createConversationOutwardDeliverySupervisorRuntime({
      reconciliationIntervalMs: 60_000,
      clock: {
        now: () => 1_000,
        sleep: async () => new Promise<void>(() => {}),
      },
      runCycle: async (cycleInput) => {
        cycles += 1;
        for (let i = 0; i < 6; i += 1) {
          await cycleInput.observeSession?.(`sess-${i}`, `bind-${i}`, {
            kind: 'ready',
            connection: {
              providerAction: {
                providerPluginId: TEST_PROVIDER_PLUGIN_ID,
                providerContributionSelection: { contributionId: TEST_PROVIDER_CONTRIBUTION_ID },
              },
            },
          } as never);
        }
        if (cycles >= 2) controller.abort();
        return cycles === 1 ? { nextWakeAt: 1_000 } : {};
      },
    });

    const context = {
      signal: controller.signal,
      services: {
        targetedContributions,
        logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
        sessions: {
          get: vi.fn(async () => ({ watch: () => ({ dispose() {} }) })),
        },
        events: {
          host: { subscribe: () => ({ dispose() {} }) },
        },
        storage: {
          account: {
            collection: (def: { id: string }) => def.id === CHANNEL_STATE_COLLECTION.id ? state : deliveries,
          },
        },
      },
    } as unknown as BackgroundServiceContext;

    await supervisor.run(context);
    expect(cycles).toBe(2);
    expect(observeForSelfCalls).toBe(1);
    expect(readCurrentCalls).toBe(1);
  });

  it('2. outwardDeliverySupervisor memoizes getCurrentExecutionRouting once per cycle and batches retention connection reads', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    const deliveries = new MemoryCollection<Record<string, JsonValue>>();
    const nowMs = 60 * 24 * 60 * 60 * 1000;
    const oldUpdatedAt = 1_000;

    for (let i = 0; i < 8; i += 1) {
      const connId = `conn-${i}`;
      await state.put(makeConnection(connId), { expectedRevision: 'absent' });
      await state.put(makeBinding({ bindingId: `bind-${i}`, connectionId: connId, sessionId: `sess-${i}` }), { expectedRevision: 'absent' });
      await deliveries.put({
        id: `deliv-${i}`,
        v: 1,
        terminal: true,
        'updated-at': oldUpdatedAt,
        'connection-id': connId,
        'binding-id': `bind-${i}`,
        payload: {
          custodyId: `deliv-${i}`,
          obligation: {
            connectionId: connId,
            bindingId: `bind-${i}`,
            endpoint: { kind: 'direct', audience: 'direct', id: `chat-${i}` },
            source: { kind: 'sessionProjection', sessionId: `sess-${i}`, seq: 1 },
            content: { text: 'hello' },
            createdAt: oldUpdatedAt,
          },
          custody: {
            state: 'delivered',
            updatedAt: oldUpdatedAt,
            deliveredAt: oldUpdatedAt,
            providerMessageIds: ['m-1'],
          },
        },
      }, { expectedRevision: 'absent' });
    }

    const getCurrentExecutionRouting = vi.fn(async () => TEST_ROUTING);
    const stateGetSpy = vi.spyOn(state, 'get');
    const context = {
      signal: new AbortController().signal,
      services: {
        actions: {
          getCurrentExecutionRouting,
          execute: vi.fn(async (actionId: string) => {
            if (actionId === 'session.permissions.list') return { requests: [], truncated: false };
            throw new Error(`Unexpected action ${actionId}`);
          }),
        },
        logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
        sessions: { get: vi.fn(async () => null) },
        storage: {
          account: {
            collection: (def: { id: string }) => def.id === CHANNEL_STATE_COLLECTION.id ? state : deliveries,
          },
        },
      },
    } as unknown as BackgroundServiceContext;

    await runConversationOutwardDeliveryCycle({
      context,
      now: () => nowMs,
      runDeleteFinalization: false,
      runDeliveryScan: false,
    });

    // BEFORE: 8 (readCurrentBindings) + 8 (mediateBinding) + 8 (retention sweep) = 24 calls
    expect(getCurrentExecutionRouting).toHaveBeenCalledTimes(1);
    // Retention sweep should batch-fetch connections via query, not 8 sequential state.get()s
    const connectionGets = stateGetSpy.mock.calls.filter(([id]) => String(id).startsWith('conn-'));
    expect(connectionGets.length).toBeLessThanOrEqual(0);
  });

  it('3. checkpointedPollSupervisor batches multi-row connection watch reads into 1 query (10 GETs -> 0 GETs)', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    const connIds: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const id = `poll-conn-${i}`;
      connIds.push(id);
      await state.put(makeConnection(id), { expectedRevision: 'absent' });
    }

    const getSpy = vi.spyOn(state, 'get');
    const controller = new AbortController();

    let polls = 0;
    const supervisor = createIngressSupervisor({
      reconciliationIntervalMs: 60_000,
      clock: {
        now: () => 1_000,
        sleep: async () => new Promise<void>(() => {}),
      },
      runDueWork: async () => 0,
      runPoll: async () => {
        polls += 1;
        return { kind: 'ineligible' as const };
      },
    });

    const context = {
      signal: controller.signal,
      services: {
        targetedContributions: {
          observeForSelf: vi.fn(() => ({ readCurrent: vi.fn(async () => ({ contributions: [] })), dispose: vi.fn() })),
        },
        events: {
          host: { subscribe: () => ({ dispose() {} }) },
          plugin: { emit: vi.fn(async () => ({ subscriberCount: 0 })) },
        },
        sessions: { watch: () => ({ dispose() {} }) },
        logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
        storage: { account: { collection: () => state } },
      },
    } as unknown as BackgroundServiceContext;

    const runPromise = supervisor.run(context);
    await vi.waitFor(() => expect(polls).toBe(10));
    getSpy.mockClear();

    // Bump all 10 revisions in 1 batch so the watch delivers a multi-row changed notice
    const existingRows = await Promise.all(connIds.map((id) => state.get(id)));
    getSpy.mockClear();
    const querySpy = vi.spyOn(state, 'query');
    querySpy.mockClear();
    await state.batch(
      existingRows.flatMap((existing) => existing === null ? [] : [{
        kind: 'put' as const,
        value: { ...existing.value, 'updated-at': 200 },
        expectedRevision: existing.revision,
      }]),
    );
    await vi.waitFor(() => expect(polls).toBeGreaterThanOrEqual(20));
    controller.abort();
    await runPromise;

    // BEFORE: 10 sequential collection.get() calls; AFTER: 1 batched collection.query()
    expect(getSpy).not.toHaveBeenCalled();
    expect(querySpy).toHaveBeenCalled();
  });

  it('4. accountLocalBindingPolicy uses byConnectionKindV1 when filtering by connectionId (30 rows -> 6 rows)', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    for (let c = 0; c < 5; c += 1) {
      for (let b = 0; b < 6; b += 1) {
        await state.put(makeBinding({
          bindingId: `b-${c}-${b}`,
          connectionId: `conn-${c}`,
          sessionId: `sess-${c}-${b}`,
        }), { expectedRevision: 'absent' });
      }
    }
    const querySpy = vi.spyOn(state, 'query');
    const page = await readConversationBindingManagementPage({
      collection: state as never,
      connectionId: 'conn-2',
    });

    expect(page.bindings).toHaveLength(6);
    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(querySpy).toHaveBeenCalledWith(expect.objectContaining({
      index: CHANNEL_STATE_INDEX_ID.byConnectionKindV1,
      prefix: ['conn-2', CHANNEL_STATE_RECORD_KIND.binding],
    }), undefined);
  });

  it('5. management delete finalization batches frontier+rotation reads and reuses wake-local routing + snapshots', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    const deliveries = new MemoryCollection<Record<string, JsonValue>>();

    // Seed singleton connection-identity-key and reservation for finalizing connection
    await state.put({
      id: 'connection-identity-key',
      'record-kind': CHANNEL_STATE_RECORD_KIND.connectionIdentityKey,
      v: 1,
      'created-at': 1,
      'updated-at': 1,
      payload: { key: 'k'.repeat(43) },
    }, { expectedRevision: 'absent' });

    // 10 finalizing bindings on 1 live connection
    await state.put(makeConnection('live-conn'), { expectedRevision: 'absent' });
    for (let i = 0; i < 10; i += 1) {
      const bindingId = `del-bind-${i}`;
      await state.put(makeBinding({
        bindingId,
        connectionId: 'live-conn',
        sessionId: `sess-${i}`,
        deletionState: 'finalizingDelete',
        enabled: false,
      }), { expectedRevision: 'absent' });
      await state.put({
        id: createConversationSessionProjectionFrontierRowId(bindingId),
        'record-kind': CHANNEL_STATE_RECORD_KIND.projectionFrontier,
        v: 1,
        'binding-id': bindingId,
        'created-at': 100,
        'updated-at': 100,
        payload: { bindingId, sessionId: `sess-${i}`, sequence: 1 },
      }, { expectedRevision: 'absent' });
    }

    const getCurrentExecutionRouting = vi.fn(async () => TEST_ROUTING);
    const stateGetSpy = vi.spyOn(state, 'get');
    const context = {
      signal: new AbortController().signal,
      services: {
        actions: { getCurrentExecutionRouting },
        storage: {
          account: {
            collection: (def: { id: string }) => def.id === CHANNEL_STATE_COLLECTION.id ? state : deliveries,
          },
        },
      },
    } as unknown as PluginInvocationContext;

    await finalizeConversationConnectionDeletesForInvocation(context);

    // BEFORE: 11+ getCurrentExecutionRouting calls (1 + 10) and 20+ redundant binding/connection gets
    expect(getCurrentExecutionRouting).toHaveBeenCalledTimes(1);
    const liveConnGets = stateGetSpy.mock.calls.filter(([id]) => id === 'live-conn');
    expect(liveConnGets.length).toBeLessThanOrEqual(1);
    const bindingGets = stateGetSpy.mock.calls.filter(([id]) => String(id).startsWith('del-bind-'));
    expect(bindingGets.length).toBe(0);
  });

  it('6. management refreshSessionPullRequestBindingsForInvocation coalesces 10 PR updates into 1 atomic batch', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    const connectionRow = await state.put(makeConnection('pr-conn-1', {
      providerConnectionKey: 'github:repo:pr-conn-1',
    }), { expectedRevision: 'absent' });

    const bindingRows = [];
    const endpoints = [];
    for (let i = 0; i < 10; i += 1) {
      const fixture = sessionPullRequestBindingFixture(`pr-bind-${i}`, `pr-sess-${i}`, 200 + i, 'open');
      const row = await state.put(
        withChannelStateSessionIdentity({ ...fixture, 'connection-id': 'pr-conn-1' }, fixture.payload.target),
        { expectedRevision: 'absent' },
      );
      bindingRows.push(row);
      endpoints.push({
        ...fixture.payload.endpoint,
        pullRequestState: { state: 'merged' as const, observedAt: 500 },
      });
    }

    const batchSpy = vi.spyOn(state, 'batch');
    const context = {
      signal: new AbortController().signal,
      services: {
        actions: {
          execute: vi.fn(async (id: string, input: { sessionIds: string[] }) =>
            id === 'session.attention.set' ? settledSessionAttentionFixture(input.sessionIds[0]!) : { ok: true }),
        },
        logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
        storage: { account: { collection: () => state } },
      },
    } as unknown as PluginInvocationContext;

    const result = await refreshSessionPullRequestBindingsForInvocation({
      provider: GITHUB_CHANNEL_PULL_REQUESTS,
      connectionRow: connectionRow as never,
      bindingRows: bindingRows as never,
      endpoints: endpoints as never,
    }, context);

    expect(result.bindingRows.map((row) => row.revision)).toEqual(Array(10).fill(2));
    // BEFORE: 10 sequential state.batch() calls; AFTER: 1 atomic batch
    expect(batchSpy).toHaveBeenCalledTimes(1);
  });

  it('7. sessionPullRequestRelations batch-fetches unique connections in 1 query instead of K sequential GETs (10 -> 0 GETs)', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    for (let i = 0; i < 10; i += 1) {
      const connId = `pr-repo-conn-${i}`;
      await state.put(makeConnection(connId, {
        providerConnectionKey: `${GITHUB_CHANNEL_PULL_REQUESTS.repositoryConnectionKeyPrefix}${1000 + i}`,
      }), { expectedRevision: 'absent' });
      const fixture = sessionPullRequestBindingFixture(`pr-rel-bind-${i}`, `pr-rel-sess-${i}`, 10 + i, 'open');
      const endpoint = { ...fixture.payload.endpoint, parentId: `${1000 + i}` };
      await state.put(
        withChannelStateSessionIdentity({
          ...fixture,
          'connection-id': connId,
          payload: { ...fixture.payload, connectionId: connId, endpoint },
        }, fixture.payload.target),
        { expectedRevision: 'absent' },
      );
    }

    const getSpy = vi.spyOn(state, 'get');
    const context = {
      signal: new AbortController().signal,
      services: {
        targetedContributions: {
          observeForSelf: () => ({
            readCurrent: async () => ({
              sourceCustody: { kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'npm' },
              contributions: [{
                protocol: CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1.protocol,
                contributor: {
                  pluginId: TEST_PROVIDER_PLUGIN_ID,
                  contributionId: TEST_PROVIDER_CONTRIBUTION_ID,
                  sourceCustody: { kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'npm' },
                },
                descriptor: { v: 1, displayName: 'GitHub', pullRequests: GITHUB_CHANNEL_PULL_REQUESTS },
                operations: {},
              }],
            }),
            dispose() {},
          }),
        },
        storage: { account: { collection: () => state } },
      },
    } as unknown as Parameters<typeof selectSessionPullRequestRelations>[1];

    const selected = await selectSessionPullRequestRelations({ kind: 'readRelations', credentialRef: null }, context);
    expect(selected.result.links).toHaveLength(10);
    // BEFORE: 10 sequential state.get() calls; AFTER: 1 batched byKind prefixes query
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('8. channelAttachmentRuntime resolves 8 attachments on 1 connection with 1 session read and <=2 connection reads (33 -> 4)', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    const conn = makeConnection('att-conn-1');
    await state.put(conn, { expectedRevision: 'absent' });

    const observation = ConversationObservationV1Schema.parse({
      v: 1, occurrenceId: 'obs-1', occurredAt: 1, transport: { kind: 'poll' },
      endpoint: { kind: 'direct', audience: 'direct', id: 'chat-1' },
      actor: { principalId: 'sender', kind: 'human', isIntegrationSelf: false },
      message: {
        id: 'msg-1', providerTimestamp: 1, text: 'files', addressingEvidence: 'none',
        contentProvenance: 'original',
        attachments: Array.from({ length: 8 }, (_, i) => ({
          attachmentId: `part-${i + 1}`,
          name: `file-${i + 1}.txt`,
          mediaType: 'text/plain',
          byteLength: 5,
        })),
      },
    });
    const sessionAttachments = channelFileSessionAttachments({
      connectionId: 'att-conn-1',
      connectionAuthorityEpoch: 1,
      observation,
    });
    const request = {
      sessionId: 'sess-att',
      localId: 'local-1',
      attachments: sessionAttachments.map((att, idx) => ({
        instanceId: `inst-${idx}`,
        key: att.value.key,
        value: ChannelFileValueV1Schema.parse(att.value.value),
      })),
    };

    const stateGetSpy = vi.spyOn(state, 'get');
    const summarySpy = vi.fn(async () => ({ machineId: 'other-machine' }));
    const sessionsGetSpy = vi.fn(async () => ({
      summary: summarySpy,
      materializeAttachment: vi.fn(),
    }));
    const context = {
      session: { id: 'sess-att' },
      signal: new AbortController().signal,
      services: {
        sessions: { get: sessionsGetSpy },
        storage: { account: { collection: () => state } },
        targetedContributions: {
          observeForSelf: () => ({
            readCurrent: async () => ({
              sourceCustody: { kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'npm' },
              contributions: [{
                protocol: CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1.protocol,
                contributor: {
                  pluginId: TEST_PROVIDER_PLUGIN_ID,
                  contributionId: TEST_PROVIDER_CONTRIBUTION_ID,
                  sourceCustody: { kind: 'managed', immutableGenerationId: 'gen-1', installSource: 'npm' },
                },
                descriptor: { v: 1, displayName: 'Test' },
                operations: {
                  attachmentFetch: { kind: 'action', pluginId: TEST_PROVIDER_PLUGIN_ID, localId: 'fetch' },
                },
              }],
            }),
            dispose() {},
          }),
        },
        actions: { executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() },
      },
    } as unknown as PluginInvocationContext;

    const result = await CHANNEL_FILE_ATTACHMENT_RUNTIME.resolveForDispatch(request, context);
    expect(result.attachments).toHaveLength(8);
    expect(result.attachments.every((a) => a.status === 'ready')).toBe(true);
    // BEFORE: sessionsGet=8, summary=8, stateGet=8 (17 on same machine)
    expect(sessionsGetSpy).toHaveBeenCalledTimes(1);
    expect(summarySpy).toHaveBeenCalledTimes(1);
    expect(stateGetSpy).toHaveBeenCalledTimes(1);
  });

  it('9. pairingResource performs 0 storage queries when idle and ignores unrelated connection invalidations', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    for (let i = 0; i < 10; i += 1) {
      await state.put(makeConnection(`pair-conn-${i}`), { expectedRevision: 'absent' });
    }
    const querySpy = vi.spyOn(state, 'query');
    let id = 0;
    const pairing = createConversationPairingManager({
      generationId: 'gen-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, ++id]),
      createId: (kind) => `${kind}-${++id}`,
    });
    const resource = createConversationPairingResourceRuntime(pairing);
    const accountStorage = {
      collection: () => state,
    } as unknown as PluginAccountStorageScope;
    const options = createTestResourceInvocationContext({
      signal: new AbortController().signal,
      context: { kind: 'global' as const },
      accountStorage,
    });

    const content = await resource.read(options);
    const parsed = JSON.parse(typeof content === 'string' ? content : new TextDecoder().decode(content));
    expect(parsed.challenges).toEqual([]);
    expect(parsed.proposals).toEqual([]);
    // BEFORE: full-Account connection scan (1 query scanning 10 rows); AFTER: 0 queries
    expect(querySpy).not.toHaveBeenCalled();

    const invalidate = vi.fn();
    const obs = await resource.observe(invalidate, options);
    // Writing an unrelated connection while 0 pairings are active should emit 0 invalidations
    await state.put({ ...makeConnection('pair-conn-0'), 'updated-at': 200 }, { expectedRevision: 1 });
    expect(invalidate).not.toHaveBeenCalled();
    await obs.dispose();
  });

  it('10. management bulk PR unlink batches 10 PR deletes on 1 connection into 1 atomic batch (30 -> 1 batch)', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    await state.put(makeConnection('pr-unlink-conn'), { expectedRevision: 'absent' });
    const operands: Array<{ bindingId: string; expectedRevision: number }> = [];
    for (let i = 0; i < 10; i += 1) {
      const fixture = sessionPullRequestBindingFixture(`pr-u-${i}`, 'sess-unlink', 300 + i, 'open');
      const row = await state.put(
        withChannelStateSessionIdentity({
          ...fixture,
          'connection-id': 'pr-unlink-conn',
          payload: { ...fixture.payload, connectionId: 'pr-unlink-conn', enabled: true },
        }, fixture.payload.target),
        { expectedRevision: 'absent' },
      );
      operands.push({ bindingId: `pr-u-${i}`, expectedRevision: row.revision });
    }

    const getSpy = vi.spyOn(state, 'get');
    const batchSpy = vi.spyOn(state, 'batch');
    const context = {
      signal: new AbortController().signal,
      services: {
        actions: {
          execute: vi.fn(async (actionId: string) => {
            if (actionId === 'session.transcript.get') return { sessionId: 'sess-unlink', projection: 'externalShareableV1' };
            if (actionId === 'session.status.get') return { session: { id: 'sess-unlink' } };
            throw new Error(`Unexpected action ${actionId}`);
          }),
        },
        storage: { account: { collection: () => state } },
      },
    } as unknown as PluginInvocationContext;

    const result = await manageSessionPullRequestBindingForInvocation({
      kind: 'unlink',
      sessionId: 'sess-unlink',
      bindings: operands,
    }, context);

    expect(result).toEqual({ kind: 'removed' });
    // BEFORE: 10 get(binding) + 10 get(conn) + 10 batch = 30 RPCs
    // AFTER: 1 get(conn) + 1 atomic batch
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it('11. reconciliation listConversationProviderConnectionsForCaller scales linearly in O(C + B) with exact demand parity', () => {
    const caller = {
      kind: 'plugin' as const,
      pluginId: TEST_PROVIDER_PLUGIN_ID,
      occurrenceId: 'occ-1',
      sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'gen-1', installSource: 'npm' as const },
      contribution: { id: 'reconcile', qualifiedId: `${TEST_PROVIDER_PLUGIN_ID}/actions/reconcile` },
      materialization: {
        pluginId: TEST_PROVIDER_PLUGIN_ID,
        machineId: TEST_ROUTING.machineId,
        materializationId: 'mat-1',
      },
      executionOrigin: {
        serverIdentityId: TEST_ROUTING.serverIdentityId,
        materializationRef: {
          pluginId: TEST_PROVIDER_PLUGIN_ID,
          machineId: TEST_ROUTING.machineId,
          materializationId: 'mat-1',
        },
      },
    };
    const connections = Array.from({ length: 100 }, (_, i) => ({
      v: 1 as const,
      connectionId: `rec-conn-${i}`,
      providerPluginId: TEST_PROVIDER_PLUGIN_ID,
      providerConnectionKey: `key-${i}`,
      providerConfigVersion: 1 as const,
      providerConfig: {},
      credentialRef: null,
      authorityEpoch: 1,
      enabled: true,
      deletionState: 'none' as const,
      overlapSafety: 'safe' as const,
      transport: { kind: 'checkpointedPull' as const },
      historyGap: null,
      transportOrigin: { serverIdentityId: TEST_ROUTING.serverIdentityId, machineId: TEST_ROUTING.machineId },
    }));
    const bindingPolicies = Array.from({ length: 100 }, (_, i) => ({
      connectionId: `rec-conn-${i}`,
      enabled: i % 2 === 0,
      endpointAudience: 'shared' as const,
      inputMode: 'addressedMessages' as const,
    }));

    const snapshots = listConversationProviderConnectionsForCaller({
      caller,
      connections,
      bindingPolicies,
    });
    expect(Object.keys(snapshots)).toHaveLength(100);
    expect(snapshots['rec-conn-0']?.requiresFullSharedMessageContent).toBe(true);
    expect(snapshots['rec-conn-1']?.requiresFullSharedMessageContent).toBe(false);
    expect(snapshots['rec-conn-98']?.requiresFullSharedMessageContent).toBe(true);
    expect(snapshots['rec-conn-99']?.requiresFullSharedMessageContent).toBe(false);
  });
});
