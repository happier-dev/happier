import { describe, expect, it, vi } from 'vitest';

import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';

import * as management from './management.js';
import type { PluginCollectionQuery } from '@happier-dev/plugin-sdk/collections';
import { withChannelStateSessionIdentity } from './collectionMigrations.js';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { CONVERSATION_MANAGEMENT_ACTION_IDS_V1, ConversationBindingUpdateInputV1Schema } from '@happier-dev/channels-protocol/v1';
import { CHANNELS_PLUGIN, PLUGIN_MANIFEST } from './manifest.js';
import {
  createCurrentConversationConnectionFixture,
  type ConversationConnectionFixtureAuthority,
} from './testkit/currentConnectionFixture.js';

import { MemoryCollection } from './testkit/memoryCollection.js';
import { GITHUB_CHANNEL_PULL_REQUESTS } from '../../scm-github/src/githubChannelContribution.js';
type StateValue = Readonly<Record<string, JsonValue>>
  & Readonly<{ id: string; payload?: Readonly<Record<string, JsonValue>> }>;
type StateRow = Readonly<{ rowId: string; revision: number; value: StateValue }>;
/** Mirrors the canonical Collection query request the host actually passes. */
type StateQueryInput = PluginCollectionQuery;
type StateMutation =
  | Readonly<{ kind: 'assert'; rowId: string; expectedRevision: number }>
  | Readonly<{ kind: 'put'; value: StateValue; expectedRevision: number | 'absent' }>;

const materialization = {
  machineId: 'machine-1',
  materializationId: 'materialization-1',
  pluginId: 'happier.channel.test',
} as const;

const sessionTarget = {
  kind: 'session',
  sessionId: 'session-1',
  policy: {
    deliveryMode: 'repliesOnly',
    permissionCeiling: 'read-only',
    approvals: { kind: 'off' },
    newSession: { kind: 'off' },
  },
} as const;

const routerTarget = {
  kind: 'threadRouter',
  principalGroups: [{ id: 'sales', principalIds: ['person-1'] }],
  routes: [{ id: 'intake', when: { group: 'sales', forwarded: 'any' }, recipe: { agentId: 'claude' }, policy: sessionTarget.policy }],
} as const;

describe('thread router management', () => {
  it('creates a Discussion binding through the contributed Action without spawning a Session', async () => {
    const collection = createCollection([connectionRow()]);
    const execute = vi.fn(async (_id: string) => ({ v: 1, serverId: 'home-1', discussionId: 'discussion-1',
      messages: [], messageSeq: 0, hasMoreOlder: false, incomplete: false }));
    const invocation = context(collection, execute);
    const target = { kind: 'discussion', discussionId: 'discussion-1', policy: { deliveryMode: 'repliesOnly' } };
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: CHANNELS_PLUGIN, services: invocation.services });
    try {
      expect(await kit.invokeAction('binding/create-v1', bindingCreateInput(target),
        { surface: 'ui', sessionId: 'session-1' })).toMatchObject({ kind: 'created', binding: { target } });
      expect([...collection.rows.values()].filter(row => row.value['record-kind'] === 'binding')).toHaveLength(1);
      expect(execute.mock.calls.some(([id]) => id === 'session.spawn_new')).toBe(false);
    } finally { await kit.dispose(); }
  });

  it('creates and updates a multi-query router through the contributed Actions with provider-verified identities', async () => {
    const executionOrigin = { serverIdentityId: 'srv_account_one', materializationRef: materialization };
    const collection = createCollection([connectionRow({ transportOrigin: { serverIdentityId: executionOrigin.serverIdentityId, machineId: materialization.machineId } })]);
    const invocation = context(collection, vi.fn(), async (action, input) => {
      const query = typeof input === 'object' && input !== null && 'query' in input ? input.query : undefined;
      return {
        result: { kind: 'resolved', candidates: action === endpointResolveAction ? [bindingResolutionEndpoint]
          : query === 'Person one' ? [bindingResolutionPrincipal]
            : query === 'Person two' ? [{ id: 'person-2', kind: 'human' }]
              : query === 'Person three' ? [{ id: 'person-3', kind: 'human' }] : [] },
        executionOrigin,
      };
    });
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: CHANNELS_PLUGIN, services: invocation.services });
    const selected = [
      { id: 'person-1', kind: 'human' },
      { id: 'person-2', kind: 'human', query: 'Person two' },
    ];
    const target = { ...routerTarget, principalGroups: [
      { id: 'sales', principalIds: ['person-2'] },
      { id: 'questions', principalIds: ['person-1', 'person-2'] },
    ] };
    try {
      const created = await kit.invokeAction('binding/create-v1', bindingCreateInput(target, selected), { surface: 'agent', sessionId: 'session-1' });
      expect(created).toMatchObject({ kind: 'created', binding: { target, allowedPrincipalIds: ['person-2', 'person-1'] } });
      const row = [...collection.rows.values()].find((row) => row.value['record-kind'] === 'binding')!;
      const updatedTarget = { ...target, principalGroups: [...target.principalGroups, { id: 'brief', principalIds: ['person-3'] }] };
      expect(await kit.invokeAction('binding/update-v1', ConversationBindingUpdateInputV1Schema.parse({
        bindingId: row.rowId, expectedRevision: row.revision, target: updatedTarget,
        audienceSelection: {
          expectedConnectionRevision: 4,
          endpointSelection: bindingCreateInput(target).endpointSelection,
          principalSelection: { query: 'Person one', selected: [...selected, { id: 'person-3', kind: 'human', query: 'Person three' }] },
        },
      }), { surface: 'agent', sessionId: 'session-1' })).toMatchObject({ kind: 'updated' });
      expect(collection.rows.get(row.rowId)?.value.payload).toMatchObject({ target: updatedTarget, allowedPrincipalIds: ['person-2', 'person-1', 'person-3'] });
      // A valid query cannot confer authority on a different id or principal kind.
      for (const invalid of [{ id: 'person-3', kind: 'human' }, { id: 'person-2', kind: 'bot' }]) {
        await expect(kit.invokeAction('binding/create-v1', {
          ...bindingCreateInput(target, [{ ...invalid, query: 'Person two' }]), allowBotSenders: true,
        }, { surface: 'agent', sessionId: 'session-1' })).resolves.toEqual({ kind: 'stale' });
      }
      await expect(kit.invokeAction('binding/create-v1', bindingCreateInput(updatedTarget, selected),
        { surface: 'agent', sessionId: 'session-1' })).rejects.toMatchObject({ code: 'channels_router_principal_not_resolved' });
      const currentRow = collection.rows.get(row.rowId)!;
      await expect(kit.invokeAction('binding/update-v1', ConversationBindingUpdateInputV1Schema.parse({
        bindingId: row.rowId, expectedRevision: currentRow.revision,
        audienceSelection: {
          expectedConnectionRevision: 4,
          endpointSelection: bindingCreateInput(target).endpointSelection,
          principalSelection: { query: 'Person one', selected },
        },
      }), { surface: 'agent', sessionId: 'session-1' })).rejects.toMatchObject({ code: 'channels_router_principal_not_resolved' });
      expect(collection.rows.get(row.rowId)?.revision).toBe(currentRow.revision);
      expect([...collection.rows.values()].filter((row) => row.value['record-kind'] === 'binding')).toHaveLength(1);
    } finally { await kit.dispose(); }
  });

  it('rejects a route referencing an absent principal group before writing', async () => {
    const collection = createCollection([connectionRow()]);
    await expect(management.createConversationBindingForInvocation(bindingCreateInput({
      ...routerTarget,
      routes: [{ ...routerTarget.routes[0], when: { group: 'missing', forwarded: 'any' } }],
    }), context(collection, vi.fn()))).rejects.toMatchObject({ code: 'channels_router_group_not_found' });
    expect(collection.batches).toHaveLength(0);
  });

  it('creates one ordinary child and frontier under current router and connection guards', async () => {
    const inheritedPolicy = { inboundDebounceMs: 0, allowBotSenders: true, linkPreviewPolicy: 'providerDefault', senderFeedback: 'eligibleRefusals' } as const;
    const collection = createCollection([connectionRow(), bindingRow(routerTarget, 5, { enabled: true, ...inheritedPolicy })]);
    const execute = vi.fn(async () => ({ ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 0, hasMore: false, items: [] }));
    const invocation = context(collection, execute);
    const request = { routerBindingId: 'binding-1', expectedRouterRevision: 5, expectedConnectionRevision: 4,
      endpoint: { kind: 'thread' as const, audience: 'shared' as const, id: 'topic-1', parentId: 'chat-1' },
      sessionId: 'session-1', allowedPrincipalIds: ['person-1'], policy: sessionTarget.policy };
    const first = await management.createConversationThreadBindingForInvocation(request, invocation);
    const replay = await management.createConversationThreadBindingForInvocation(request, invocation);
    expect(first).toMatchObject({ kind: 'created', binding: { parentBindingId: 'binding-1', allowedPrincipalIds: ['person-1'], target: sessionTarget, ...inheritedPolicy } });
    expect(replay).toEqual(first);
    expect([...collection.rows.values()].filter((row) => row.value['record-kind'] === 'binding')).toHaveLength(2);
    expect([...collection.rows.values()].filter((row) => row.value['record-kind'] === 'projection-frontier')).toHaveLength(1);
    expect(collection.batches[0]).toEqual(expect.arrayContaining([
      { kind: 'assert', rowId: 'connection-1', expectedRevision: 4 },
      { kind: 'assert', rowId: 'binding-1', expectedRevision: 5 },
    ]));
    if (first.kind !== 'created') throw new Error('Expected a created child.');
    const childRow = collection.rows.get(first.binding.id)!;
    collection.rows.set(first.binding.id, { ...childRow, revision: childRow.revision + 1, value: { ...childRow.value, payload: { ...childRow.value.payload, enabled: false } } });
    expect(await management.createConversationThreadBindingForInvocation(request, invocation)).toMatchObject({ kind: 'created', binding: { enabled: false } });
    collection.rows.delete(first.binding.id);
    collection.tombstones.set(first.binding.id, { rowId: first.binding.id, revision: childRow.revision + 2 });
    const frontierRow = [...collection.rows.values()].find((row) => row.value['record-kind'] === 'projection-frontier')!;
    collection.rows.delete(frontierRow.rowId);
    collection.tombstones.set(frontierRow.rowId, { rowId: frontierRow.rowId, revision: frontierRow.revision + 1 });
    expect(await management.createConversationThreadBindingForInvocation(request, invocation)).toMatchObject({ kind: 'created', revision: childRow.revision + 3, binding: { id: first.binding.id, target: sessionTarget } });
  });

  it('preserves the retryable Channels cancellation error when a thread binding batch completes after abort', async () => {
    const collection = createCollection([connectionRow(), bindingRow(routerTarget, 5, { enabled: true })]);
    const controller = new AbortController();
    const batch = collection.batch.bind(collection);
    // Persistent storage can finish its admitted mutation as cancellation arrives.
    vi.spyOn(collection, 'batch').mockImplementationOnce(async (operations) => {
      const result = await batch(operations);
      controller.abort();
      return result;
    });
    const execute = vi.fn(async () => ({ ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 0, hasMore: false, items: [] }));
    await expect(management.createConversationThreadBindingForInvocation({
      routerBindingId: 'binding-1', expectedRouterRevision: 5, expectedConnectionRevision: 4,
      endpoint: { kind: 'thread', audience: 'shared', id: 'cancelled-topic', parentId: 'chat-1' },
      sessionId: 'session-1', allowedPrincipalIds: ['person-1'], policy: sessionTarget.policy,
    }, { ...context(collection, execute), signal: controller.signal })).rejects.toMatchObject({
      code: 'channels_connection_create_cancelled', retryable: true,
    });
  });

  it('narrows the route policy to its admitted child audience through the existing revocation owner', async () => {
    const collection = createCollection([connectionRow(), bindingRow({ ...routerTarget, principalGroups: [{ id: 'sales', principalIds: ['person-1', 'person-2'] }] }, 5, { enabled: true })]);
    const execute = vi.fn(async () => ({ ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 0, hasMore: false, items: [] }));
    const result = await management.createConversationThreadBindingForInvocation({
      routerBindingId: 'binding-1', expectedRouterRevision: 5, expectedConnectionRevision: 4,
      endpoint: { kind: 'thread', audience: 'shared', id: 'topic-2', parentId: 'chat-1' },
      sessionId: 'session-1', allowedPrincipalIds: ['person-1'], policy: { ...sessionTarget.policy,
        approvals: { kind: 'enabled', maximumScope: 'request', principalIds: ['person-2'] },
        newSession: { kind: 'enabled', principalIds: ['person-2'], recipe: {} },
      },
    }, context(collection, execute));
    expect(result).toMatchObject({ kind: 'created', binding: { target: sessionTarget } });
  });

  it('refuses a child input mode its shared-thread provider cannot deliver', async () => {
    const collection = createCollection([connectionRow({ sharedEndpointInputModes: ['directMentionsOnly'] }), bindingRow(routerTarget, 5, { enabled: true })]);
    const execute = vi.fn(async () => ({ ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 0, hasMore: false, items: [] }));
    await expect(management.createConversationThreadBindingForInvocation({
      routerBindingId: 'binding-1', expectedRouterRevision: 5, expectedConnectionRevision: 4,
      endpoint: { kind: 'thread', audience: 'shared', id: 'restricted-topic', parentId: 'chat-1' },
      sessionId: 'session-1', allowedPrincipalIds: ['person-1'], policy: sessionTarget.policy,
    }, context(collection, execute))).rejects.toMatchObject({ code: 'channels_binding_create_input_mode_unsupported' });
    expect(collection.batches).toHaveLength(0);
  });
});

const approvalEnabledSessionTarget = {
  ...sessionTarget,
  policy: {
    ...sessionTarget.policy,
    approvals: { kind: 'enabled', maximumScope: 'request' },
  },
} as const;

const automationTarget = {
  kind: 'automation',
  automationId: 'automation-1',
  policy: { resultDelivery: 'none' },
} as const;

const finalResultAutomationTarget = {
  ...automationTarget,
  policy: { resultDelivery: 'finalResult' },
} as const;

const retainedFinalResultAutomationTarget = {
  kind: 'automation',
  automationId: 'automation-1',
  policy: { resultDelivery: 'finalResult' },
} as const;

const channelsSourceCustody = Object.freeze({
  kind: 'bundled_first_party' as const,
  packagedRuntime: Object.freeze({ kind: 'cli_version_root' as const, versionRootId: 'cli-version-1' }),
});

const providerSourceCustody = Object.freeze({
  kind: 'managed' as const,
  immutableGenerationId: 'provider-generation-1',
  installSource: 'npm' as const,
});

function admittedProviderOperation(role: string, occurrenceId = 'provider-occurrence-1') {
  return Object.freeze({
    identity: Object.freeze({
      target: Object.freeze({ pluginId: 'happier.channels' }),
      point: Object.freeze({
        pointId: 'providers',
        protocol: Object.freeze({ id: 'happier.channels/providers', version: 1 }),
      }),
      contributor: Object.freeze({
        pluginId: materialization.pluginId,
        contributionId: 'test-provider',
        occurrenceId,
      }),
      role,
    }),
  });
}

const endpointResolveAction = admittedProviderOperation('endpointResolve');
const principalResolveAction = admittedProviderOperation('principalResolve');
const bindingResolutionEndpoint = Object.freeze({
  kind: 'direct' as const,
  audience: 'direct' as const,
  id: 'chat-1',
  label: 'Alice',
});
const bindingResolutionPrincipal = Object.freeze({
  id: 'person-1',
  kind: 'human' as const,
  label: 'Person one',
});

function bindingCreateInput(
  target: JsonValue,
  selected: readonly Readonly<{ id: string; kind: string; query?: string }>[] = [{ id: 'person-1', kind: 'human' }],
) {
  return {
    connectionId: 'connection-1',
    expectedConnectionRevision: 4,
    endpointSelection: {
      query: 'Alice',
      selected: { kind: 'direct' as const, audience: 'direct' as const, id: 'chat-1' },
    },
    principalSelection: { query: 'Person one', selected },
    target,
  };
}

function providerContributionSnapshot(
  contributorOccurrenceId = 'provider-occurrence-1',
  targetOccurrenceId = `channels-occurrence-${contributorOccurrenceId}`,
) {
  const endpointResolve = admittedProviderOperation('endpointResolve', contributorOccurrenceId);
  const principalResolve = admittedProviderOperation('principalResolve', contributorOccurrenceId);
  return {
    endpointResolve,
    principalResolve,
    snapshot: {
      occurrenceId: targetOccurrenceId,
      sourceCustody: channelsSourceCustody,
      contributions: [{
        contributor: {
          pluginId: materialization.pluginId,
          contributionId: 'test-provider',
          occurrenceId: contributorOccurrenceId,
          sourceCustody: providerSourceCustody,
        },
        protocol: { id: 'happier.channels/providers', version: 1 },
        operations: {
          endpointResolve,
          principalResolve,
        },
      }],
    },
  };
}

function createCollection(initial: readonly StateRow[]) {
  const collection = new MemoryCollection<StateValue>();
  const rows = collection.rows;
  for (const row of initial) rows.set(row.rowId, row);
  // The real Collection hides tombstones from get, but returns their exact
  // revisions on an absent-create conflict so a numeric put can resurrect.
  const tombstones = new Map<string, Readonly<{ rowId: string; revision: number }>>();
  const batches: StateMutation[][] = [];
  const gets: string[] = [];
  const queries: StateQueryInput[] = [];
  return {
    rows,
    tombstones,
    batches,
    gets,
    queries,
    identityTag: collection.identityTag.bind(collection),
    async get(rowId: string) {
      gets.push(rowId);
      return rows.get(rowId) ?? null;
    },
    async query(input: StateQueryInput) {
      queries.push(input);
      return collection.query({ ...input, limit: input.limit ?? rows.size });
    },
    async batch(operations: readonly StateMutation[]) {
      batches.push([...operations]);
      // The Account Data owner answers a conflict with the exact conflicting
      // rows, and `management.ts` iterates them. Publish them here so the
      // fake cannot silently exercise a shape the writer never receives.
      const conflicts = operations.flatMap((operation) => {
        const rowId = operation.kind === 'put' ? operation.value.id : operation.rowId;
        const current = rows.get(rowId) ?? tombstones.get(rowId);
        const matches = operation.expectedRevision === 'absent'
          ? current === undefined
          : current?.revision === operation.expectedRevision;
        return matches ? [] : [{ rowId, revision: current?.revision ?? 0, deleted: tombstones.has(rowId) }];
      });
      if (conflicts.length > 0) return { status: 'conflict' as const, conflicts };
      const results = operations.flatMap((operation) => {
        if (operation.kind !== 'put') return [];
        const revision = (rows.get(operation.value.id)?.revision ?? tombstones.get(operation.value.id)?.revision ?? 0) + 1;
        tombstones.delete(operation.value.id);
        rows.set(operation.value.id, { rowId: operation.value.id, revision, value: operation.value });
        return [{ rowId: operation.value.id, revision, deleted: false as const }];
      });
      // These cases never reread across a write, so the fake reports the same
      // stable change cursor its query pages publish.
      return { status: 'updated' as const, results, changeCursor: 1 };
    },
  };
}

function connectionRow(payloadOverrides: Readonly<Record<string, JsonValue>> = {}): StateRow {
  const authority = {
    providerPluginId: materialization.pluginId,
    providerContributionSelection: {
      contributionId: 'test-provider',
    },
    providerSetupInput: { source: 'test' },
    credentialRef: null,
    transportOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
    providerConnectionKey: 'connection-key-1',
    providerConfig: {},
    routingIdentityKey: 'r'.repeat(43),
    integrationPrincipal: { id: 'bot-1', label: 'Test bot' },
    authorityEpoch: 1,
  } as const satisfies ConversationConnectionFixtureAuthority;
  const connection = createCurrentConversationConnectionFixture({
    connectionId: 'connection-1',
    configurationRevision: 4,
    authority,
    createdAt: 1_000,
    updatedAt: 1_000,
    transport: { kind: 'socket' },
    overlapSafety: 'safe',
    replayContinuity: 'none',
    outboundTextLimit: { maximum: 4_000, unit: 'unicodeCodePoints' },
  });
  return {
    rowId: 'connection-1',
    revision: 4,
    value: {
      ...connection,
      payload: {
        ...connection.payload,
        ...payloadOverrides,
      },
    },
  };
}

function bindingRow(
  target: JsonValue,
  revision = 5,
  payloadOverrides: Readonly<Record<string, JsonValue>> = {},
): StateRow {
  const value = {
      id: 'binding-1',
      'record-kind': 'binding',
      v: 1,
      'connection-id': 'connection-1',
      'binding-id': 'binding-1',
      'created-at': 1_000,
      'updated-at': 1_000,
      payload: {
        endpoint: { kind: 'direct', audience: 'direct', id: 'chat-1', label: 'Alice' },
        target,
        allowedPrincipalIds: ['person-1'],
        allowBotSenders: false,
        inputMode: 'allAllowedMessages',
        inboundDebounceMs: 750,
        linkPreviewPolicy: 'suppress',
        senderFeedback: 'off',
        authorityEpoch: 1,
        enabled: false,
        deletionState: 'none',
        ...payloadOverrides,
      },
  };
  return {
    rowId: 'binding-1',
    revision,
    value: { ...value, ...withChannelStateSessionIdentity(value, value.payload.target) },
  };
}

function context(
  collection: ReturnType<typeof createCollection>,
  execute: ReturnType<typeof vi.fn>,
  executeAdmittedTargetedOperationWithExecutionOrigin: (action: unknown, input?: unknown) => Promise<unknown> = vi.fn(async (action: unknown) => {
    if (action === endpointResolveAction) {
      return {
        result: { kind: 'resolved' as const, candidates: [bindingResolutionEndpoint] },
        executionOrigin: {
          serverIdentityId: 'srv_account_one',
          materializationRef: materialization,
        },
      };
    }
    if (action === principalResolveAction) {
      return {
        result: { kind: 'resolved' as const, candidates: [bindingResolutionPrincipal] },
        executionOrigin: {
          serverIdentityId: 'srv_account_one',
          materializationRef: materialization,
        },
      };
    }
    throw new Error('Unexpected provider resolution Action.');
  }),
  readCurrent: () => Promise<unknown> = vi.fn(async () => ({
    occurrenceId: 'channels-occurrence-1',
    sourceCustody: channelsSourceCustody,
    contributions: [{
      contributor: {
        pluginId: materialization.pluginId,
        contributionId: 'test-provider',
        occurrenceId: 'provider-occurrence-1',
        sourceCustody: providerSourceCustody,
      },
      protocol: { id: 'happier.channels/providers', version: 1 },
      descriptor: { v: 1, displayName: 'Provider fixture', pullRequests: GITHUB_CHANNEL_PULL_REQUESTS },
      operations: {
        endpointResolve: endpointResolveAction,
        principalResolve: principalResolveAction,
      },
    }],
  })),
): PluginInvocationContext {
  return {
    invokedAtMs: 1_700_000_000_000,
    signal: new AbortController().signal,
    services: {
      actions: { execute, executeAdmittedTargetedOperationWithExecutionOrigin },
      storage: { account: { collection: () => collection } },
      targetedContributions: {
        observeForSelf() {
          return {
            dispose() {},
            async readCurrent() {
              return await readCurrent();
            },
          };
        },
      },
    },
  } as unknown as PluginInvocationContext;
}

describe('Channels target-persisting binding management', () => {
  it('updates an enabled binding through the contributed Action using retained senders', async () => {
    const target = {
      ...sessionTarget,
      policy: { ...sessionTarget.policy, approvals: { kind: 'enabled', maximumScope: 'request', principalIds: ['person-2'] } },
    };
    const collection = createCollection([connectionRow(), bindingRow(target, 5, {
      enabled: true, allowedPrincipalIds: ['person-1', 'person-2'],
    })]);
    const invocation = context(collection, vi.fn(async () => { throw new Error('Unexpected provider call'); }));
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: CHANNELS_PLUGIN, services: invocation.services });
    const caller = { surface: 'ui', sessionId: 'session-1' } as const;
    const update = (expectedRevision: number, revokedPrincipalIds: string[]) => kit.invokeAction(
      CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingUpdate, { bindingId: 'binding-1', expectedRevision, revokedPrincipalIds }, caller,
    );
    try {
      await expect(update(5, ['person-2'])).resolves.toMatchObject({ kind: 'updated', revision: 6 });
      await expect(update(6, ['person-3'])).rejects.toMatchObject({ code: 'channels_binding_update_principal_not_allowed' });
      await expect(update(6, ['person-1'])).rejects.toMatchObject({ code: 'channels_binding_update_audience_would_be_empty' });
      expect(collection.rows.get('binding-1')).toMatchObject({
        revision: 6, value: { payload: { enabled: true, allowedPrincipalIds: ['person-1'], target: sessionTarget } },
      });
    } finally { await kit.dispose(); }
  });

  it.each(['agent', 'mcp'] as const)('returns the association witness through the contributed Action to a %s caller', async (surface) => {
    const collection = createCollection([bindingRow(automationTarget)]);
    expect(PLUGIN_MANIFEST.contributes?.actions?.find((entry) => entry.id === 'binding/read-v1')?.surfaces).toContain(surface);
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: CHANNELS_PLUGIN,
      services: { storage: context(collection, vi.fn()).services.storage } });
    try {
      await expect(kit.invokeAction('binding/read-v1', { automationId: 'automation-1' }, { surface, sessionId: 'session-1' }))
        .resolves.toEqual({ kind: 'automationAssociation', automationId: 'automation-1', association: 'bound' });
      expect(collection.batches).toEqual([]);
    } finally { await kit.dispose(); }
  });
  it('reads exact Automation associations, including disabled and deleting bindings, without confusing display prefixes', async () => {
    const id = 'automation-with-a-long-common-prefix-one';
    const collection = createCollection([bindingRow({ ...automationTarget, automationId: id }, 5,
      { enabled: false, deletionState: 'finalizingDelete' })]);
    const invocation = context(collection, vi.fn());
    await expect(management.readConversationBindingForInvocation({ automationId: id }, invocation))
      .resolves.toEqual({ kind: 'automationAssociation', automationId: id, association: 'bound' });
    await expect(management.readConversationBindingForInvocation({ automationId: 'automation-with-a-long-common-prefix-two' }, invocation))
      .resolves.toEqual({ kind: 'automationAssociation', automationId: 'automation-with-a-long-common-prefix-two', association: 'absent' });
    expect(collection.batches).toEqual([]);
  });
  it('never reports association absence after an unavailable or corrupt binding read', async () => {
    const corrupt = createCollection([bindingRow(automationTarget, 5, { allowedPrincipalIds: [] })]);
    await expect(management.readConversationBindingForInvocation({ automationId: 'automation-1' }, context(corrupt, vi.fn())))
      .rejects.toMatchObject({ code: 'channels_binding_management_row_invalid' });
    // The host Account Collection reports unavailable E2EE material as this
    // typed failure, never as an empty query page or a corrupt Channels row.
    const keyUnavailable = new PluginError({
      code: 'plugin_account_storage_unavailable',
      message: 'Account encryption material is unavailable',
    });
    const unavailable = createCollection([]);
    unavailable.query = async () => { throw keyUnavailable; };
    await expect(management.readConversationBindingForInvocation({ automationId: 'automation-1' }, context(unavailable, vi.fn())))
      .rejects.toBe(keyUnavailable);
    expect(corrupt.batches).toEqual([]);
    expect(unavailable.batches).toEqual([]);
  });
  it.each<JsonValue>([
    { kind: 'list', sessionId: 'session-outside-scope' },
    { kind: 'removeTrigger', sessionId: 'session-outside-scope', triggerId: 'trigger-1' },
    { kind: 'attach', sessionId: 'session-outside-scope', pullRequest: { repository: 'acme/widgets', number: 7 } },
  ])('refuses direct PR $kind when the canonical Session reader denies the caller', async (request) => {
    const collection = createCollection([connectionRow()]);
    const denied = new Error('Canonical Session authorization denied');
    const invocation = context(collection, vi.fn(async () => { throw denied; }));
    await expect(management.manageSessionPullRequestBindingForInvocation(request, invocation)).rejects.toBe(denied);
    expect([...collection.rows.values()].filter((row) => row.value['record-kind'] === 'binding')).toHaveLength(0);
  });
  it('projects retained PR links from bindings and removes only trigger admission authority', async () => {
    const manage = Reflect.get(management, 'manageSessionPullRequestBindingForInvocation');
    const scopedTrigger = { sessionId: 'session-1', triggerId: 'trigger-1', triggerRevision: 0, triggerKind: 'prComment', principalPolicy: 'repositoryWriters', pullRequest: { repository: 'acme/widgets', number: 7 } } as const;
    const collection = createCollection([connectionRow(), bindingRow({ ...automationTarget, policy: { resultDelivery: 'none' }, scopedTrigger }, 5, { enabled: true, endpoint: { kind: 'githubPullRequest', audience: 'shared', id: 'pr-7', pullRequest: scopedTrigger.pullRequest } })]);
    const invocation = context(collection, vi.fn(async () => ({ ok: true, projection: 'externalShareableV1', sessionId: 'session-1', items: [], scannedThroughSeq: 0, hasMore: false })));
    await expect(manage({ kind: 'list', sessionId: 'session-1' }, invocation)).resolves.toEqual({ kind: 'links', sessionId: 'session-1', pullRequestLinks: [{ provider: 'github', repository: 'acme/widgets', number: 7, url: 'https://github.com/acme/widgets/pull/7' }] });
    await expect(manage({ kind: 'removeTrigger', sessionId: 'session-1', triggerId: 'trigger-1' }, invocation)).resolves.toEqual({ kind: 'removed' });
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({ enabled: false, target: { scopedTrigger } });
    await expect(manage({ kind: 'list', sessionId: 'session-1' }, invocation)).resolves.toMatchObject({ pullRequestLinks: [{ repository: 'acme/widgets', number: 7 }] });
  });
  it('retains scoped PR trigger correspondence and rejoins a lost binding-create response', async () => {
    const collection = createCollection([connectionRow()]);
    const scopedTrigger = {
      sessionId: 'session-1', triggerId: 'trigger-1', triggerRevision: 0, triggerKind: 'prComment',
      principalPolicy: 'repositoryWriters', pullRequest: { repository: 'acme/widgets', number: 7 },
    } as const;
    const input = { ...bindingCreateInput({ ...automationTarget, policy: { resultDelivery: 'none' }, scopedTrigger }), endpointSelection: { query: '#7', selected: { kind: 'githubPullRequest', audience: 'shared', id: 'pr-7' } } };
    const invocation = context(collection, vi.fn(async () => ({ kind: 'verified' })), async (action) => ({
      result: { kind: 'resolved', candidates: action === endpointResolveAction ? [{ kind: 'githubPullRequest', audience: 'shared', id: 'pr-7', pullRequest: scopedTrigger.pullRequest }] : [bindingResolutionPrincipal] },
      executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
    }));
    const first = await management.createConversationBindingForInvocation(input, invocation);
    expect(first).toMatchObject({ kind: 'created', binding: { target: { scopedTrigger } } });
    const second = await management.createConversationBindingForInvocation(input, invocation);
    expect(second).toMatchObject({ kind: 'created', binding: { id: first.kind === 'created' ? first.binding.id : '' } });
    expect([...collection.rows.values()].filter((row) => row.value['record-kind'] === 'binding')).toHaveLength(1);
  });
  it('keeps an unknown target typed unavailable through the exact binding read Action', async () => {
    const current = bindingRow(sessionTarget);
    const collection = createCollection([{ ...current, value: { ...current.value,
      payload: { ...current.value.payload, target: { kind: 'future-target' } } } }]);
    await expect(management.readConversationBindingForInvocation({ bindingId: current.rowId }, context(collection, vi.fn())))
      .rejects.toMatchObject({ code: 'channels_binding_target_unavailable', retryable: false });
    expect(collection.batches).toEqual([]);
  });

  it('reads the requested retained bindings and reports missing IDs in one collection query', async () => {
    const current = bindingRow(sessionTarget);
    const unrelated = connectionRow();
    const collection = createCollection([current, unrelated]);
    const invocation = context(collection, vi.fn());
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: CHANNELS_PLUGIN, services: invocation.services });
    try {
      await expect(kit.invokeAction('binding/batch-read-v1', {
        bindingIds: [current.rowId, 'binding-missing', current.rowId],
      }, { surface: 'ui' })).resolves.toEqual({
        kind: 'ready',
        bindings: {
          [current.rowId]: { kind: 'ready', revision: current.revision, binding: expect.objectContaining({ id: current.rowId }) },
          'binding-missing': { kind: 'notFound' },
        },
      });
      expect(collection.gets).toHaveLength(0);
      expect(collection.queries).toHaveLength(1);
    } finally {
      await kit.dispose();
    }
  });

  it('keeps an unknown target typed unavailable through the batched binding read Action', async () => {
    const current = bindingRow(sessionTarget);
    const collection = createCollection([{ ...current, value: { ...current.value,
      payload: { ...current.value.payload, target: { kind: 'future-target' } } } }]);
    await expect(management.readConversationBindingsBatchForInvocation({ bindingIds: [current.rowId] }, context(collection, vi.fn())))
      .rejects.toMatchObject({ code: 'channels_binding_target_unavailable', retryable: false });
    expect(collection.batches).toEqual([]);
  });

  it('reads only one exact retained binding, distinguishes absence, and fails corrupt rows closed', async () => {
    const read = Reflect.get(management, 'readConversationBindingForInvocation');
    expect(read).toEqual(expect.any(Function));
    if (typeof read !== 'function') return;

    const hidden = bindingRow(sessionTarget);
    const collection = createCollection([
      bindingRow(sessionTarget),
      {
        ...hidden,
        rowId: 'binding-2',
        value: {
          ...hidden.value,
          id: 'binding-2',
          'binding-id': 'binding-2',
          payload: {
            ...hidden.value.payload,
            endpoint: { kind: 'shared', audience: 'shared', id: 'private-room-2', label: 'Private room' },
          },
        },
      },
    ]);
    const execute = vi.fn();

    await expect(read({ bindingId: 'binding-1' }, context(collection, execute))).resolves.toMatchObject({
      kind: 'ready',
      revision: 5,
      binding: {
        id: 'binding-1',
        connectionId: 'connection-1',
        endpoint: { id: 'chat-1', audience: 'direct' },
        allowedPrincipalIds: ['person-1'],
        target: sessionTarget,
      },
    });
    expect(collection.gets).toEqual(['binding-1']);
    expect(collection.queries).toEqual([]);
    expect(collection.batches).toEqual([]);
    expect(execute).not.toHaveBeenCalled();

    const absent = createCollection([]);
    await expect(read({ bindingId: 'binding-1' }, context(absent, execute))).resolves.toEqual({ kind: 'notFound' });
    expect(absent.gets).toEqual(['binding-1']);
    expect(absent.batches).toEqual([]);

    const finalizing = createCollection([
      bindingRow(sessionTarget, 5, { deletionState: 'finalizingDelete' }),
    ]);
    await expect(read({ bindingId: 'binding-1' }, context(finalizing, execute))).resolves.toMatchObject({
      kind: 'ready',
      binding: { deletionState: 'finalizingDelete' },
    });
    expect(finalizing.batches).toEqual([]);

    const corrupt = createCollection([
      bindingRow(sessionTarget, 5, { allowedPrincipalIds: [] }),
    ]);
    await expect(read({ bindingId: 'binding-1' }, context(corrupt, execute))).rejects.toMatchObject({
      code: 'channels_binding_read_corrupt',
    });
    expect(corrupt.batches).toEqual([]);
  });

  it.each([false, true])('resolves an admitted audience and persists its frontier with poll bookkeeping during transcript read: %s', async bookkeeping => {
    const update = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const resolvedEndpoint = {
      kind: 'shared' as const,
      audience: 'shared' as const,
      id: 'external-room-2',
      label: 'External support room',
    };
    const resolvedPrincipal = {
      id: 'external-principal-2',
      kind: 'human' as const,
      label: 'External operator',
    };
    const resolve = vi.fn(async (action: unknown) => {
      if (action === endpointResolveAction) {
        return {
          result: { kind: 'resolved' as const, candidates: [resolvedEndpoint] },
          executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
        };
      }
      if (action === principalResolveAction) {
        return {
          result: { kind: 'resolved' as const, candidates: [resolvedPrincipal] },
          executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
        };
      }
      throw new Error('Unexpected external provider resolver.');
    });
    const execute = vi.fn(async (action: string, request: unknown) => {
      expect(action).toBe('session.transcript.get');
      expect(request).toMatchObject({ sessionId: 'session-2', projection: 'externalShareableV1' });
      if (bookkeeping) {
        const current = collection.rows.get('connection-1')!;
        collection.rows.set('connection-1', { ...current, revision: current.revision + 1,
          value: { ...current.value, payload: { ...current.value.payload, providerReadiness: { code: 'providerCredentialInvalid' } } } });
      }
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-2',
        scannedThroughSeq: 12,
        nextCursor: 'cursor-12',
        hasMore: false,
        items: [],
      };
    });
    const wideSessionTarget = {
      ...sessionTarget,
      policy: { ...sessionTarget.policy, permissionCeiling: 'yolo' },
    } as const;
    const collection = createCollection([connectionRow(), bindingRow(wideSessionTarget)]);

    await expect(update({
      bindingId: 'binding-1',
      expectedRevision: 5,
      audienceSelection: {
        expectedConnectionRevision: 4,
        endpointSelection: {
          query: 'external support',
          selected: { kind: 'shared', audience: 'shared', id: 'external-room-2' },
        },
        principalSelection: {
          query: 'external operator',
          selected: [{ id: 'external-principal-2', kind: 'human' }],
        },
      },
      target: {
        ...wideSessionTarget,
        sessionId: 'session-2',
      },
    }, context(collection, execute, resolve))).resolves.toMatchObject({
      kind: 'updated',
      bindingId: 'binding-1',
      authorityEpoch: 2,
    });

    expect(resolve).toHaveBeenCalledTimes(2);
    expect(collection.batches).toHaveLength(1);
    expect(collection.batches[0]).toEqual([
      { kind: 'assert', rowId: 'connection-1', expectedRevision: bookkeeping ? 5 : 4 },
      expect.objectContaining({
        kind: 'put',
        expectedRevision: 5,
        value: expect.objectContaining({
          id: 'binding-1',
          payload: expect.objectContaining({
            endpoint: resolvedEndpoint,
            allowedPrincipalIds: ['external-principal-2'],
            authorityEpoch: 2,
            target: expect.objectContaining({
              kind: 'session',
              sessionId: 'session-2',
              policy: expect.objectContaining({
                permissionCeiling: 'yolo',
                approvals: { kind: 'off' },
              }),
            }),
          }),
        }),
      }),
      expect.objectContaining({
        kind: 'put',
        expectedRevision: 'absent',
        value: expect.objectContaining({
          'record-kind': 'projection-frontier',
          payload: expect.objectContaining({ targetSessionId: 'session-2' }),
        }),
      }),
    ]);
  });

  it('returns stale with zero writes when a selected resolver candidate no longer matches', async () => {
    const update = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    const resolve = vi.fn(async (action: unknown) => {
      if (action !== endpointResolveAction) throw new Error('Principal resolution must not run after endpoint mismatch.');
      return {
        result: {
          kind: 'resolved' as const,
          candidates: [{ kind: 'direct' as const, audience: 'direct' as const, id: 'different-endpoint' }],
        },
        executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
      };
    });

    await expect(update({
      bindingId: 'binding-1',
      expectedRevision: 5,
      audienceSelection: {
        expectedConnectionRevision: 4,
        endpointSelection: {
          query: 'expected endpoint',
          selected: { kind: 'direct', audience: 'direct', id: 'missing-endpoint' },
        },
        principalSelection: {
          query: 'operator',
          selected: [{ id: 'person-1', kind: 'human' }],
        },
      },
    }, context(collection, vi.fn(), resolve))).resolves.toEqual({ kind: 'stale' });

    expect(resolve).toHaveBeenCalledTimes(1);
    expect(collection.batches).toEqual([]);
  });

  it('rejects repeated update principal identities before any resolver or binding write', async () => {
    const update = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    const resolve = vi.fn();
    await expect(update({
      bindingId: 'binding-1',
      expectedRevision: 5,
      allowBotSenders: true,
      audienceSelection: {
        expectedConnectionRevision: 4,
        endpointSelection: {
          query: 'Alice',
          selected: { kind: 'direct', audience: 'direct', id: 'chat-1' },
        },
        principalSelection: {
          query: 'person',
          selected: [
            { id: 'person-1', kind: 'human' },
            { id: 'person-1', kind: 'bot' },
          ],
        },
      },
    }, context(collection, vi.fn(), resolve))).rejects.toMatchObject({
      code: 'channels_binding_update_principal_selection_invalid',
    });
    expect(resolve).not.toHaveBeenCalled();
    expect(collection.batches).toEqual([]);
  });

  it('re-resolves the audience through the current same-ID provider after contribution replacement', async () => {
    const update = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const original = providerContributionSnapshot('provider-occurrence-1');
    const replacement = providerContributionSnapshot(
      'provider-occurrence-2',
      'channels-occurrence-2',
    );
    const readCurrent = vi.fn()
      .mockResolvedValueOnce(original.snapshot)
      .mockResolvedValue(replacement.snapshot);
    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    const resolve = vi.fn(async (action: unknown) => {
      const endpoint = action === original.endpointResolve || action === replacement.endpointResolve;
      if (!endpoint && action !== replacement.principalResolve) throw new Error('Expected a current admitted resolver.');
      return {
        result: {
          kind: 'resolved' as const,
          candidates: endpoint ? [bindingResolutionEndpoint] : [bindingResolutionPrincipal],
        },
        executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
      };
    });

    await expect(update({
      bindingId: 'binding-1',
      expectedRevision: 5,
      allowBotSenders: true,
      audienceSelection: {
        expectedConnectionRevision: 4,
        endpointSelection: {
          query: 'Alice',
          selected: { kind: 'direct', audience: 'direct', id: 'chat-1' },
        },
        principalSelection: {
          query: 'person',
          selected: [{ id: 'person-1', kind: 'human' }],
        },
      },
    }, context(collection, vi.fn(), resolve, readCurrent))).resolves.toMatchObject({ kind: 'updated' });

    expect(resolve.mock.calls.map(([action]) => action)).toEqual([
      original.endpointResolve, replacement.principalResolve,
    ]);
    expect(collection.batches).toHaveLength(1);
  });

  it('revalidates the binding connection after target verification before an audience mutation can reach storage', async () => {
    const update = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    const resolve = vi.fn(async (action: unknown) => {
      if (action === endpointResolveAction) {
        return {
          result: { kind: 'resolved' as const, candidates: [bindingResolutionEndpoint] },
          executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
        };
      }
      if (action === principalResolveAction) {
        return {
          result: { kind: 'resolved' as const, candidates: [bindingResolutionPrincipal] },
          executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
        };
      }
      throw new Error('Unexpected provider resolver.');
    });
    const execute = vi.fn(async (action: string) => {
      expect(action).toBe('automation.conversation.target.verify');
      const current = collection.rows.get('connection-1');
      if (current === undefined) throw new Error('Expected current connection row.');
      collection.rows.set('connection-1', { ...current, revision: current.revision + 1,
        value: { ...current.value, payload: { ...current.value.payload, configurationRevision: 5, } } });
      return { kind: 'verified' as const };
    });

    await expect(update({
      bindingId: 'binding-1',
      expectedRevision: 5,
      audienceSelection: {
        expectedConnectionRevision: 4,
        endpointSelection: {
          query: 'Alice',
          selected: { kind: 'direct', audience: 'direct', id: 'chat-1' },
        },
        principalSelection: {
          query: 'person',
          selected: [{ id: 'person-1', kind: 'human' }],
        },
      },
      target: automationTarget,
    }, context(collection, execute, resolve))).resolves.toEqual({ kind: 'stale' });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(collection.batches).toEqual([]);
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({ target: sessionTarget });
  });

  it('starts binding deletion with one finalizing CAS, while stale active revisions write nothing and finalizing retries rejoin', async () => {
    const remove = Reflect.get(management, 'deleteConversationBindingForInvocation');
    expect(remove).toEqual(expect.any(Function));
    if (typeof remove !== 'function') return;

    const execute = vi.fn();
    const prTarget = { ...sessionTarget, pullRequestLink: { repository: 'acme/widgets', number: 12 } };
    const linked = bindingRow(prTarget, 5, { enabled: true });
    const active = createCollection([
      connectionRow(),
      { ...linked, value: { ...linked.value, ...withChannelStateSessionIdentity(linked.value, prTarget) } },
    ]);
    await expect(remove({
      bindingId: 'binding-1',
      expectedRevision: 5,
    }, context(active, execute))).resolves.toEqual({ kind: 'deletionPending' });
    expect(active.batches).toEqual([[
      expect.objectContaining({
        kind: 'put',
        expectedRevision: 4,
        value: expect.objectContaining({ id: 'connection-1' }),
      }),
      expect.objectContaining({
        kind: 'put',
        expectedRevision: 5,
        value: expect.objectContaining({
          id: 'binding-1',
          'binding-id': 'binding-1',
          payload: expect.objectContaining({
            enabled: false,
            authorityEpoch: 2,
            deletionState: 'finalizingDelete',
          }),
        }),
      }),
    ]]);
    expect(active.rows.get('binding-1')?.value).not.toHaveProperty('pr-binding');
    expect(execute).not.toHaveBeenCalled();

    const stale = createCollection([connectionRow(), bindingRow(sessionTarget, 6)]);
    await expect(remove({
      bindingId: 'binding-1',
      expectedRevision: 5,
    }, context(stale, execute))).rejects.toMatchObject({
      code: 'channels_binding_delete_conflict',
      retryable: true,
    });
    expect(stale.batches).toEqual([]);

    const rejoining = createCollection([
      connectionRow(),
      bindingRow(sessionTarget, 6, {
        enabled: false,
        authorityEpoch: 2,
        deletionState: 'finalizingDelete',
      }),
    ]);
    await expect(remove({
      bindingId: 'binding-1',
      expectedRevision: 5,
    }, context(rejoining, execute))).resolves.toEqual({ kind: 'deletionPending' });
    expect(rejoining.batches).toEqual([]);

    const absent = createCollection([connectionRow()]);
    await expect(remove({
      bindingId: 'binding-1',
      expectedRevision: 5,
    }, context(absent, execute))).resolves.toEqual({ kind: 'deleted' });
    expect(absent.batches).toEqual([]);
  });

  it('persists the owner-chosen enabled approval policy on create', async () => {
    const create = Reflect.get(management, 'createConversationBindingForInvocation');
    expect(create).toEqual(expect.any(Function));
    if (typeof create !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const execute = vi.fn(async () => ({
      ok: true,
      projection: 'externalShareableV1',
      sessionId: 'session-1',
      scannedThroughSeq: 12,
      nextCursor: 'cursor-12',
      hasMore: false,
      items: [],
    }));

    await expect(create(
      { ...bindingCreateInput(approvalEnabledSessionTarget), enabled: true },
      context(collection, execute),
    )).resolves.toMatchObject({ kind: 'created' });

    // The persisted policy is the only chat-approval control, so the writer
    // stores the owner's exact ceiling instead of clamping it away.
    const created = [...collection.rows.values()].find(
      (row) => row.value['record-kind'] === 'binding',
    );
    expect(created?.value.payload).toMatchObject({
      target: {
        kind: 'session',
        policy: { approvals: { kind: 'enabled', maximumScope: 'request' } },
      },
    });
    expect(created?.value.payload).toMatchObject({ enabled: true });
    expect(collection.rows.get('connection-1')?.revision).toBe(5);
  });

  it('refuses to persist an incoming message policy the integration cannot deliver in a shared conversation', async () => {
    // Telegram's group privacy mode is the real case: the platform withholds
    // ordinary supergroup messages, so `allAllowedMessages` is a promise it
    // will silently never keep.
    const create = Reflect.get(management, 'createConversationBindingForInvocation');
    expect(create).toEqual(expect.any(Function));
    if (typeof create !== 'function') return;

    const sharedEndpoint = Object.freeze({
      kind: 'shared' as const,
      audience: 'shared' as const,
      id: 'room-1',
      label: 'Project room',
    });
    const collection = createCollection([connectionRow({
      sharedEndpointInputModes: ['directMentionsOnly', 'addressedMessages'],
    })]);
    const execute = vi.fn();
    const resolveShared = vi.fn(async (action: unknown) => ({
      result: action === endpointResolveAction
        ? { kind: 'resolved' as const, candidates: [sharedEndpoint] }
        : { kind: 'resolved' as const, candidates: [bindingResolutionPrincipal] },
      executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
    }));

    await expect(create({
      ...bindingCreateInput(sessionTarget),
      endpointSelection: {
        query: 'Project room',
        selected: { kind: 'shared' as const, audience: 'shared' as const, id: 'room-1' },
      },
      inputMode: 'allAllowedMessages',
    }, context(collection, execute, resolveShared))).rejects.toMatchObject({
      code: 'channels_binding_create_input_mode_unsupported',
      details: {
        inputMode: 'allAllowedMessages',
        deliverableInputModes: ['directMentionsOnly', 'addressedMessages'],
      },
    });
    expect(collection.batches).toHaveLength(0);
    expect([...collection.rows.keys()]).toEqual(['connection-1']);
  });

  it('persists a shared-conversation policy the integration proved it can deliver', async () => {
    const create = Reflect.get(management, 'createConversationBindingForInvocation');
    expect(create).toEqual(expect.any(Function));
    if (typeof create !== 'function') return;

    const sharedEndpoint = Object.freeze({
      kind: 'shared' as const,
      audience: 'shared' as const,
      id: 'room-1',
      label: 'Project room',
    });
    const collection = createCollection([connectionRow({
      sharedEndpointInputModes: ['directMentionsOnly', 'addressedMessages'],
    })]);
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.status.get') return { session: { id: 'session-1' } };
      expect(action).toBe('session.transcript.get');
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-1',
        scannedThroughSeq: 12,
        nextCursor: 'cursor-12',
        hasMore: false,
        items: [],
      };
    });
    const resolveShared = vi.fn(async (action: unknown) => ({
      result: action === endpointResolveAction
        ? { kind: 'resolved' as const, candidates: [sharedEndpoint] }
        : { kind: 'resolved' as const, candidates: [bindingResolutionPrincipal] },
      executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
    }));

    await expect(create({
      ...bindingCreateInput(sessionTarget),
      endpointSelection: {
        query: 'Project room',
        selected: { kind: 'shared' as const, audience: 'shared' as const, id: 'room-1' },
      },
      inputMode: 'addressedMessages',
    }, context(collection, execute, resolveShared))).resolves.toMatchObject({
      kind: 'created',
      binding: { inputMode: 'addressedMessages' },
    });
  });

  it('creates a Session target with its public no-history frontier in the same guarded binding batch', async () => {
    const create = Reflect.get(management, 'createConversationBindingForInvocation');
    expect(create).toEqual(expect.any(Function));
    if (typeof create !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const execute = vi.fn(async () => ({
      ok: true,
      projection: 'externalShareableV1',
      sessionId: 'session-1',
      scannedThroughSeq: 12,
      nextCursor: 'cursor-12',
      hasMore: false,
      items: [],
    }));

    await expect(create(
      bindingCreateInput(sessionTarget),
      context(collection, execute),
    )).resolves.toMatchObject({
      kind: 'created',
      binding: { target: { kind: 'session', sessionId: 'session-1' } },
    });

    expect(execute).toHaveBeenCalledWith(
      'session.transcript.get',
      {
        sessionId: 'session-1',
        projection: 'externalShareableV1',
        cursor: 'tail',
        limit: 100,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const frontier = collection.batches[0]?.find((operation) => (
      operation.kind === 'put'
      && operation.value['record-kind'] === 'projection-frontier'
    ));
    expect(frontier).toMatchObject({
      kind: 'put',
      expectedRevision: 'absent',
      value: {
        'binding-id': expect.any(String),
        payload: {
          targetSessionId: 'session-1',
          transcriptCursor: 'cursor-12',
          lastScannedSeq: 12,
          revision: 1,
        },
      },
    });
  });

  it('creates an Automation binding after current target verification without pinning its recipe', async () => {
    const create = Reflect.get(management, 'createConversationBindingForInvocation');
    expect(create).toEqual(expect.any(Function));
    if (typeof create !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const execute = vi.fn(async () => ({ kind: 'verified' as const }));
    const result = await create(
      bindingCreateInput(automationTarget),
      context(collection, execute),
    );

    // The exact binding named to the verifier is this create's own freshly
    // minted identity, not any id the caller could have known beforehand.
    const createdBindingId = (result as Readonly<{ binding: Readonly<{ id: string }> }>).binding.id;
    expect(execute).toHaveBeenCalledWith(
      'automation.conversation.target.verify',
      {
        automationId: 'automation-1',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result).toMatchObject({
      kind: 'created',
      binding: {
        target: {
          kind: 'automation',
          automationId: 'automation-1',
          policy: { resultDelivery: 'none' },
        },
      },
    });
    const row = [...collection.rows.values()].find((candidate) => candidate.rowId !== 'connection-1');
    expect(row?.value.payload).toMatchObject({
      target: {
        kind: 'automation',
        automationId: 'automation-1',
      },
    });
    expect((row?.value.payload as Readonly<Record<string, unknown>>).target).not.toHaveProperty('templateVersion');
  });

  it.each([
    {
      name: 'the connection configuration revision changes',
      expected: { kind: 'stale' },
      changeCurrentness(input: Readonly<{
        collection: ReturnType<typeof createCollection>;
        replaceProviderSnapshot: (snapshot: unknown) => void;
      }>) {
        const current = input.collection.rows.get('connection-1');
        if (current === undefined) throw new Error('Expected current connection row.');
        input.collection.rows.set('connection-1', { ...current, revision: current.revision + 1,
          value: { ...current.value, payload: { ...current.value.payload, configurationRevision: 5, } } });
      },
    },
    {
      name: 'the provider contribution retires',
      expected: { kind: 'unavailable', reason: 'providerUnavailable' },
      changeCurrentness(input: Readonly<{
        collection: ReturnType<typeof createCollection>;
        replaceProviderSnapshot: (snapshot: unknown) => void;
      }>) {
        input.replaceProviderSnapshot({
          occurrenceId: 'channels-occurrence-retired',
          sourceCustody: channelsSourceCustody,
          contributions: [],
        });
      },
    },
    {
      name: 'the provider target occurrence changes',
      expected: { kind: 'created' },
      changeCurrentness(input: Readonly<{
        collection: ReturnType<typeof createCollection>;
        replaceProviderSnapshot: (snapshot: unknown) => void;
      }>) {
        input.replaceProviderSnapshot(providerContributionSnapshot(
          'provider-occurrence-1',
          'channels-occurrence-2',
        ).snapshot);
      },
    },
  ] as const)('revalidates a binding when $name during Automation target verification', async ({
    expected,
    changeCurrentness,
  }) => {
    const create = Reflect.get(management, 'createConversationBindingForInvocation');
    expect(create).toEqual(expect.any(Function));
    if (typeof create !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const original = providerContributionSnapshot();
    let providerSnapshot: unknown = original.snapshot;
    const readCurrent = vi.fn(async () => providerSnapshot);
    const resolve = vi.fn(async (action: unknown) => {
      if ((action as typeof original.endpointResolve).identity.role === 'endpointResolve') {
        return {
          result: { kind: 'resolved' as const, candidates: [bindingResolutionEndpoint] },
          executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
        };
      }
      if ((action as typeof original.principalResolve).identity.role === 'principalResolve') {
        return {
          result: { kind: 'resolved' as const, candidates: [bindingResolutionPrincipal] },
          executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: materialization },
        };
      }
      throw new Error('Unexpected provider resolution Action.');
    });
    const execute = vi.fn(async (action: string) => {
      expect(action).toBe('automation.conversation.target.verify');
      changeCurrentness({
        collection,
        replaceProviderSnapshot(snapshot) {
          providerSnapshot = snapshot;
        },
      });
      return { kind: 'verified' as const };
    });

    await expect(create(
      bindingCreateInput(automationTarget),
      context(collection, execute, resolve, readCurrent),
    )).resolves.toMatchObject(expected);

    if (expected.kind === 'created') {
      expect(collection.batches).toHaveLength(1);
      expect([...collection.rows.values()].filter(row => row.value['record-kind'] === 'binding')).toHaveLength(1);
    } else {
      expect(execute).toHaveBeenCalledTimes(1);
      expect(collection.batches).toEqual([]);
      expect([...collection.rows.keys()]).toEqual(['connection-1']);
    }
  });

  it('persists final-result delivery after the Automation verifier accepts its Session target', async () => {
    const create = Reflect.get(management, 'createConversationBindingForInvocation');
    expect(create).toEqual(expect.any(Function));
    if (typeof create !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const execute = vi.fn(async () => ({ kind: 'verified' as const }));

    await expect(create(
      bindingCreateInput(finalResultAutomationTarget),
      context(collection, execute),
    )).resolves.toMatchObject({
      kind: 'created',
      binding: { target: { policy: { resultDelivery: 'finalResult' } } },
    });

    expect(execute).toHaveBeenCalledWith(
      'automation.conversation.target.verify',
      {
        automationId: 'automation-1',
        resultDelivery: 'finalResult',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(collection.batches).toHaveLength(1);
  });

  it('rejects an execution-run final-result target before saving a binding', async () => {
    const create = Reflect.get(management, 'createConversationBindingForInvocation');
    expect(create).toEqual(expect.any(Function));
    if (typeof create !== 'function') return;

    const collection = createCollection([connectionRow()]);
    // The verifier owns the Automation target type. This is its typed result
    // for an execution_run target that cannot produce a final result.
    const execute = vi.fn(async () => ({
      kind: 'notVerified' as const,
      reason: 'resultDeliveryUnsupported' as const,
    }));

    await expect(create(
      bindingCreateInput(finalResultAutomationTarget),
      context(collection, execute),
    )).resolves.toEqual({ kind: 'notVerified', reason: 'resultDeliveryUnsupported' });

    expect(execute).toHaveBeenCalledWith(
      'automation.conversation.target.verify',
      {
        automationId: 'automation-1',
        resultDelivery: 'finalResult',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(collection.batches).toEqual([]);
    expect([...collection.rows.keys()]).toEqual(['connection-1']);
  });

  it('rejects a repeated immutable principal ID across structurally distinct create selections before any Channel write', async () => {
    const create = Reflect.get(management, 'createConversationBindingForInvocation');
    expect(create).toEqual(expect.any(Function));
    if (typeof create !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const execute = vi.fn();
    await expect(create(
      {
        ...bindingCreateInput(sessionTarget, [
          { id: 'person-1', kind: 'human' },
          { id: 'person-1', kind: 'bot' },
        ]),
        allowBotSenders: true,
      },
      context(collection, execute),
    )).rejects.toMatchObject({
      code: 'channels_binding_create_principal_selection_invalid',
    });

    expect(execute).not.toHaveBeenCalled();
    expect(collection.batches).toHaveLength(0);
  });

  it('returns verifier feedback from create without creating a Channel row', async () => {
    const create = Reflect.get(management, 'createConversationBindingForInvocation');
    expect(create).toEqual(expect.any(Function));
    if (typeof create !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const execute = vi.fn(async () => ({ kind: 'notVerified' as const, reason: 'notFound' as const }));
    await expect(create(
      bindingCreateInput(automationTarget),
      context(collection, execute),
    )).resolves.toEqual({ kind: 'notVerified', reason: 'notFound' });

    expect(execute).toHaveBeenCalledWith(
      'automation.conversation.target.verify',
      {
        automationId: 'automation-1',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(collection.batches).toHaveLength(0);
    expect([...collection.rows.keys()]).toEqual(['connection-1']);
  });

  it('updates an Automation target after current target verification', async () => {
    const update = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    const execute = vi.fn(async () => ({ kind: 'verified' as const }));
    await expect(update({
      bindingId: 'binding-1',
      expectedRevision: 5,
      target: automationTarget,
    }, context(collection, execute))).resolves.toMatchObject({ kind: 'updated', bindingId: 'binding-1' });

    expect(execute).toHaveBeenCalledWith(
      'automation.conversation.target.verify',
      {
        automationId: 'automation-1',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({
      target: { kind: 'automation', automationId: 'automation-1' },
    });
  });

  it('persists final-result delivery through the Automation verifier before the canonical binding update', async () => {
    const mutate = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(mutate).toEqual(expect.any(Function));
    if (typeof mutate !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    const execute = vi.fn(async () => ({ kind: 'verified' as const }));

    await expect(mutate({
      bindingId: 'binding-1',
      expectedRevision: 5,
      target: finalResultAutomationTarget,
    }, context(collection, execute))).resolves.toMatchObject({ kind: 'updated', bindingId: 'binding-1' });

    expect(execute).toHaveBeenCalledWith(
      'automation.conversation.target.verify',
      {
        automationId: 'automation-1',
        resultDelivery: 'finalResult',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(collection.batches).toHaveLength(1);
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({
      target: retainedFinalResultAutomationTarget,
    });
  });

  it('rejects a retained UTF-8-overflow allowlist before an existing binding update can write it back', async () => {
    const update = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const collection = createCollection([
      connectionRow(),
      bindingRow(sessionTarget, 5, { allowedPrincipalIds: ['😀'.repeat(128)] }),
    ]);
    const execute = vi.fn();

    await expect(update({
      bindingId: 'binding-1',
      expectedRevision: 5,
      senderFeedback: 'eligibleRefusals',
    }, context(collection, execute))).rejects.toMatchObject({
      code: 'channels_binding_set_enabled_corrupt',
    });

    expect(execute).not.toHaveBeenCalled();
    expect(collection.batches).toHaveLength(0);
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({
      allowedPrincipalIds: ['😀'.repeat(128)],
      senderFeedback: 'off',
    });
  });

  it('persists an owner-enabled approval policy through the canonical binding update', async () => {
    const mutate = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(mutate).toEqual(expect.any(Function));
    if (typeof mutate !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    const execute = vi.fn();

    await expect(mutate({
      bindingId: 'binding-1',
      expectedRevision: 5,
      target: approvalEnabledSessionTarget,
    }, context(collection, execute))).resolves.toMatchObject({ kind: 'updated' });

    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({
      target: approvalEnabledSessionTarget,
    });
  });

  it('changes only the reply choice on a retained Session binding and reads it back', async () => {
    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    const invocation = context(collection, vi.fn());
    const askFirstTarget = {
      ...sessionTarget,
      policy: { ...sessionTarget.policy, replyMode: 'ask_first' },
    } as const;

    await expect(management.updateConversationBindingForInvocation({
      bindingId: 'binding-1', expectedRevision: 5, target: askFirstTarget,
    }, invocation)).resolves.toMatchObject({ kind: 'updated' });
    await expect(management.readConversationBindingManagementRows({
      collection, signal: invocation.signal,
    })).resolves.toMatchObject({ bindings: [{ bindingId: 'binding-1', replyMode: 'ask_first', revision: 6 }] });

    await expect(management.updateConversationBindingForInvocation({
      bindingId: 'binding-1', expectedRevision: 6, target: sessionTarget,
    }, invocation)).resolves.toMatchObject({ kind: 'updated' });
    const current = await management.readConversationBindingManagementRows({ collection, signal: invocation.signal });
    expect(current.bindings[0]).not.toHaveProperty('replyMode');
  });

  it('carries a retained enabled approval policy unchanged through an unrelated binding update', async () => {
    const update = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(approvalEnabledSessionTarget)]);
    const execute = vi.fn();

    await expect(update({
      bindingId: 'binding-1',
      expectedRevision: 5,
      senderFeedback: 'eligibleRefusals',
    }, context(collection, execute))).resolves.toMatchObject({ kind: 'updated' });

    // An unrelated field edit must neither reset nor widen the retained
    // approval ceiling: the target is carried, not rebuilt.
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({
      target: approvalEnabledSessionTarget,
      senderFeedback: 'eligibleRefusals',
    });
  });

  it('keeps a retained Automation binding disabled when only Account-local enablement is available', async () => {
    const setEnabled = Reflect.get(management, 'setConversationBindingEnabledInAccountCollection');
    expect(setEnabled).toEqual(expect.any(Function));
    if (typeof setEnabled !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(retainedFinalResultAutomationTarget)]);
    await expect(setEnabled({
      collection,
      bindingId: 'binding-1',
      expectedRevision: 5,
      enabled: true,
      signal: new AbortController().signal,
    })).rejects.toMatchObject({
      code: 'channels_binding_set_enabled_target_verification_required',
    });

    expect(collection.batches).toHaveLength(0);
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({
      target: retainedFinalResultAutomationTarget,
      enabled: false,
    });
  });

  it('revalidates a retained Automation target before the online enable Action persists it', async () => {
    const setEnabled = Reflect.get(management, 'setConversationBindingEnabledForInvocation');
    expect(setEnabled).toEqual(expect.any(Function));
    if (typeof setEnabled !== 'function') return;

    const collection = createCollection([
      connectionRow(),
      bindingRow(retainedFinalResultAutomationTarget),
    ]);
    const execute = vi.fn(async () => ({ kind: 'verified' as const }));

    await expect(setEnabled({
      bindingId: 'binding-1',
      expectedRevision: 5,
      enabled: true,
    }, context(collection, execute))).resolves.toMatchObject({
      kind: 'updated',
      bindingId: 'binding-1',
    });

    expect(execute).toHaveBeenCalledWith(
      'automation.conversation.target.verify',
      {
        automationId: retainedFinalResultAutomationTarget.automationId,
        resultDelivery: 'finalResult',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({
      target: retainedFinalResultAutomationTarget,
      enabled: true,
    });
  });

  it('leaves a retained Automation binding disabled when online revalidation rejects it', async () => {
    const setEnabled = Reflect.get(management, 'setConversationBindingEnabledForInvocation');
    expect(setEnabled).toEqual(expect.any(Function));
    if (typeof setEnabled !== 'function') return;

    const collection = createCollection([
      connectionRow(),
      bindingRow(retainedFinalResultAutomationTarget),
    ]);
    const execute = vi.fn(async () => ({
      kind: 'notVerified' as const,
      reason: 'resultDeliveryUnsupported' as const,
    }));

    await expect(setEnabled({
      bindingId: 'binding-1',
      expectedRevision: 5,
      enabled: true,
    }, context(collection, execute))).rejects.toMatchObject({
      code: 'channels_binding_set_enabled_target_not_verified',
    });
    expect(collection.batches).toHaveLength(0);
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({ enabled: false });
  });

  it.each(['bookkeeping', 'configuration'] as const)('guards an Automation update when %s changes during verification', async change => {
    const update = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    const execute = vi.fn(async () => {
      const current = collection.rows.get('connection-1');
      if (current === undefined) throw new Error('Expected current connection row.');
      collection.rows.set('connection-1', {
        ...current,
        revision: current.revision + 1,
        value: { ...current.value, payload: { ...current.value.payload,
          ...(change === 'configuration'
            ? { configurationRevision: 5, }
            : { providerReadiness: { code: 'providerCredentialInvalid' } }),
        } },
      });
      return { kind: 'verified' as const };
    });
    const result = update({
      bindingId: 'binding-1',
      expectedRevision: 5,
      target: automationTarget,
    }, context(collection, execute));
    if (change === 'configuration') {
      await expect(result).rejects.toMatchObject({
        code: 'channels_binding_update_conflict',
        retryable: true,
      });
      expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({ target: sessionTarget });
    } else {
      await expect(result).resolves.toMatchObject({ kind: 'updated' });
      expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({ target: automationTarget });
    }
  });

  it('leaves a target-bearing update entirely unwritten when the verifier rejects it', async () => {
    const update = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    const execute = vi.fn(async () => ({ kind: 'notVerified' as const, reason: 'notFound' as const }));
    await expect(update({
      bindingId: 'binding-1',
      expectedRevision: 5,
      target: automationTarget,
    }, context(collection, execute))).resolves.toEqual({
      kind: 'notVerified',
      reason: 'notFound',
    });

    expect(execute).toHaveBeenCalledWith(
      'automation.conversation.target.verify',
      {
        automationId: 'automation-1',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(collection.batches).toHaveLength(0);
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({ target: sessionTarget });
  });

  it('shares one direct Account Collection binding index with the 200-row page ceiling and safe management projection', async () => {
    const read = Reflect.get(management, 'readConversationBindingManagementRows');
    expect(read).toEqual(expect.any(Function));
    if (typeof read !== 'function') return;

    const bindings = Array.from({ length: 257 }, (_, index) => {
      const id = `binding-${String(index + 1).padStart(3, '0')}`;
      return {
        ...bindingRow(sessionTarget),
        rowId: id,
        revision: index + 1,
        value: {
          ...bindingRow(sessionTarget).value,
          id,
          'binding-id': id,
          payload: {
            ...bindingRow(sessionTarget).value.payload,
            endpoint: {
              kind: 'direct',
              audience: 'direct',
              id: `endpoint-private-${id}`,
              label: `Support ${id}`,
            },
          },
        },
      } satisfies StateRow;
    });
    const collection = createCollection([connectionRow(), ...bindings]);

    await expect(read({
      collection,
      signal: new AbortController().signal,
    })).resolves.toEqual(expect.objectContaining({
      bindings: expect.arrayContaining([
        expect.objectContaining({
          bindingId: 'binding-001',
          endpoint: { audience: 'direct', label: 'Support binding-001' },
          target: { kind: 'session', summary: 'session-1', sessionId: 'session-1' },
        }),
        expect.objectContaining({ bindingId: 'binding-257' }),
      ]),
    }));
    expect(collection.batches).toHaveLength(0);
    expect(collection.queries).toEqual([
      expect.objectContaining({
        index: 'by-kind',
        prefix: ['binding'],
        order: 'asc',
        limit: 200,
      }),
      expect.objectContaining({
        index: 'by-kind',
        prefix: ['binding'],
        order: 'asc',
        cursor: 'binding-200',
        limit: 200,
      }),
    ]);
  });

  it('shares one paginated direct Account Collection attention query with retry CAS facts', async () => {
    const read = Reflect.get(management, 'readConversationIngressAttentionPage');
    expect(read).toEqual(expect.any(Function));
    if (typeof read !== 'function') return;

    const query = vi.fn(async () => ({
      rows: [{
        rowId: 'A'.repeat(43),
        revision: 7,
        value: {
          id: 'A'.repeat(43),
          'record-kind': 'ingress-obligation',
          v: 1,
          'connection-id': 'connection-1',
          'binding-id': 'binding-1',
          terminal: false,
          attention: true,
          'created-at': 10,
          'updated-at': 20,
          payload: {
            occurrenceIds: ['occurrence-1'],
            censusId: 'B'.repeat(43),
            target: { kind: 'session' },
            sourceAuthority: {
              connectionAuthorityEpoch: 1,
              bindingRevision: 2,
              bindingAuthorityEpoch: 3,
            },
            lifecycle: { phase: 'blocked', attemptCount: 5, dueAt: null },
            disposition: null,
            nonAdmission: null,
          },
        },
      }],
      nextCursor: 'cursor-2',
      changeCursor: 1,
    }));

    await expect(read({
      collection: { query },
      cursor: 'cursor-1',
      limit: 500,
    })).resolves.toEqual({
      obligations: [{
        kind: 'blocked',
        obligationId: 'A'.repeat(43),
        revision: 7,
        connectionId: 'connection-1',
        bindingId: 'binding-1',
        attemptCount: 5,
        updatedAt: 20,
        recommendedRecovery: { action: { pluginId: 'happier.channels', localId: 'ingress/retry-v1' },
          input: { obligationId: 'A'.repeat(43), expectedRevision: 7 }, reason: 'ingressBlocked' },
      }],
      nextCursor: 'cursor-2',
    });
    expect(query).toHaveBeenCalledWith({
      index: 'by-attention',
      prefix: [true],
      order: 'asc',
      cursor: 'cursor-1',
      limit: 200,
    }, undefined);
  });

  it('projects connection-owned blocked Event obligations without requiring a binding id', async () => {
    const read = Reflect.get(management, 'readConversationIngressAttentionPage');
    expect(read).toEqual(expect.any(Function));
    if (typeof read !== 'function') return;

    const query = vi.fn(async () => ({
      rows: [{
        rowId: 'E'.repeat(43),
        revision: 4,
        value: {
          id: 'E'.repeat(43),
          'record-kind': 'ingress-obligation',
          v: 1,
          'connection-id': 'connection-1',
          terminal: false,
          attention: true,
          'created-at': 10,
          'updated-at': 30,
          payload: {
            occurrenceIds: ['occurrence-1'],
            censusId: 'C'.repeat(43),
            target: { kind: 'event', candidate: {} },
            sourceAuthority: {
              connectionAuthorityEpoch: 1,
              bindingRevision: null,
              bindingAuthorityEpoch: null,
            },
            lifecycle: { phase: 'blocked', attemptCount: 3, dueAt: null },
            disposition: null,
            nonAdmission: null,
          },
        },
      }],
      changeCursor: 1,
    }));

    await expect(read({ collection: { query } })).resolves.toEqual({
      obligations: [{
        kind: 'blocked',
        obligationId: 'E'.repeat(43),
        revision: 4,
        connectionId: 'connection-1',
        attemptCount: 3,
        updatedAt: 30,
        recommendedRecovery: { action: { pluginId: 'happier.channels', localId: 'ingress/retry-v1' },
          input: { obligationId: 'E'.repeat(43), expectedRevision: 4 }, reason: 'ingressBlocked' },
      }],
    });
  });

  it('pages terminal ingress attention without turning a recorded refusal into a retry candidate', async () => {
    const read = Reflect.get(management, 'readConversationIngressAttentionPage');
    expect(read).toEqual(expect.any(Function));
    if (typeof read !== 'function') return;

    const query = vi.fn(async () => ({
      rows: [{
        rowId: 'T'.repeat(43),
        revision: 8,
        value: {
          id: 'T'.repeat(43),
          'record-kind': 'ingress-obligation',
          v: 1,
          'connection-id': 'connection-1',
          'binding-id': 'binding-1',
          terminal: true,
          attention: true,
          'created-at': 10,
          'updated-at': 21,
          payload: {
            occurrenceIds: ['occurrence-1'],
            censusId: 'B'.repeat(43),
            target: null,
            sourceAuthority: {
              connectionAuthorityEpoch: 1,
              bindingRevision: 2,
              bindingAuthorityEpoch: 3,
            },
            lifecycle: { phase: 'terminal', attemptCount: 0, dueAt: null },
            disposition: 'rejected',
            nonAdmission: { reason: 'messageTooLarge', senderFeedbackEligible: true },
          },
        },
      }],
      changeCursor: 1,
    }));

    await expect(read({ collection: { query } })).resolves.toEqual({
      obligations: [{
        kind: 'terminal',
        obligationId: 'T'.repeat(43),
        revision: 8,
        connectionId: 'connection-1',
        bindingId: 'binding-1',
        updatedAt: 21,
        category: 'informational',
        reason: 'messageTooLarge',
      }],
    });
  });

  it('projects the closed recoverable category for terminal rows whose frozen reason is an availability fact', async () => {
    const read = Reflect.get(management, 'readConversationIngressAttentionPage');
    expect(read).toEqual(expect.any(Function));
    if (typeof read !== 'function') return;

    const query = vi.fn(async () => ({
      rows: [{
        rowId: 'R'.repeat(43),
        revision: 9,
        value: {
          id: 'R'.repeat(43),
          'record-kind': 'ingress-obligation',
          v: 1,
          'connection-id': 'connection-1',
          'binding-id': 'binding-1',
          terminal: true,
          attention: true,
          'created-at': 10,
          'updated-at': 22,
          payload: {
            occurrenceIds: ['occurrence-1'],
            censusId: 'B'.repeat(43),
            target: null,
            sourceAuthority: {
              connectionAuthorityEpoch: 1,
              bindingRevision: 2,
              bindingAuthorityEpoch: 3,
            },
            lifecycle: { phase: 'terminal', attemptCount: 1, dueAt: null },
            disposition: 'rejected',
            nonAdmission: { reason: 'targetUnavailable', senderFeedbackEligible: false },
          },
        },
      }],
      changeCursor: 1,
    }));

    await expect(read({ collection: { query } })).resolves.toEqual({
      obligations: [{
        kind: 'terminal',
        obligationId: 'R'.repeat(43),
        revision: 9,
        connectionId: 'connection-1',
        bindingId: 'binding-1',
        updatedAt: 22,
        category: 'recoverable',
        reason: 'targetUnavailable',
        recommendedRecovery: { action: { pluginId: 'happier.channels', localId: 'binding/read-v1' },
          input: { bindingId: 'binding-1' }, reason: 'targetUnavailable' },
      }],
    });
  });

  it('shares the guarded Account-local binding enablement CAS with the online Action owner', async () => {
    const setEnabled = Reflect.get(management, 'setConversationBindingEnabledInAccountCollection');
    expect(setEnabled).toEqual(expect.any(Function));
    if (typeof setEnabled !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    await expect(setEnabled({
      collection,
      bindingId: 'binding-1',
      expectedRevision: 5,
      enabled: true,
      signal: new AbortController().signal,
    })).resolves.toEqual({
      kind: 'updated',
      bindingId: 'binding-1',
      revision: 6,
      authorityEpoch: 2,
    });
    expect(collection.batches).toEqual([[
      expect.objectContaining({
        kind: 'put',
        expectedRevision: 4,
        value: expect.objectContaining({ id: 'connection-1' }),
      }),
      expect.objectContaining({
        kind: 'put',
        expectedRevision: 5,
        value: expect.objectContaining({
          id: 'binding-1',
          'binding-id': 'binding-1',
          payload: expect.objectContaining({
            enabled: true,
            authorityEpoch: 2,
          }),
        }),
      }),
    ]]);
  });

  it('refuses to enable a retained shared binding whose resulting policy exceeds the connection capability', async () => {
    const setEnabled = Reflect.get(management, 'setConversationBindingEnabledInAccountCollection');
    expect(setEnabled).toEqual(expect.any(Function));
    if (typeof setEnabled !== 'function') return;

    const collection = createCollection([
      connectionRow({
        sharedEndpointInputModes: ['directMentionsOnly', 'addressedMessages'],
      }),
      bindingRow(sessionTarget, 5, {
        endpoint: { kind: 'shared', audience: 'shared', id: 'room-1', label: 'Project room' },
        inputMode: 'allAllowedMessages',
        enabled: false,
      }),
    ]);

    await expect(setEnabled({
      collection,
      bindingId: 'binding-1',
      expectedRevision: 5,
      enabled: true,
      signal: new AbortController().signal,
    })).rejects.toMatchObject({
      code: 'channels_binding_set_enabled_input_mode_unsupported',
    });
    expect(collection.batches).toEqual([]);
  });

  it('validates the complete resulting enabled policy through the online binding update owner', async () => {
    const update = Reflect.get(management, 'updateConversationBindingForInvocation');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const collection = createCollection([
      connectionRow({
        sharedEndpointInputModes: ['directMentionsOnly', 'addressedMessages'],
      }),
      bindingRow(sessionTarget, 5, {
        endpoint: { kind: 'shared', audience: 'shared', id: 'room-1', label: 'Project room' },
        inputMode: 'allAllowedMessages',
        enabled: false,
      }),
    ]);

    await expect(update({
      bindingId: 'binding-1',
      expectedRevision: 5,
      enabled: true,
    }, context(collection, vi.fn()))).rejects.toMatchObject({
      code: 'channels_binding_update_input_mode_unsupported',
    });
    expect(collection.batches).toEqual([]);
  });

  it('generalizes the offline Account-local writer only across locally decidable binding policy', async () => {
    const update = Reflect.get(management, 'updateConversationBindingPolicyInAccountCollection');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(sessionTarget)]);
    await expect(update({
      collection,
      bindingId: 'binding-1',
      expectedRevision: 5,
      allowBotSenders: true,
      inputMode: 'addressedMessages',
      inboundDebounceMs: 1_500,
      linkPreviewPolicy: 'providerDefault',
      senderFeedback: 'eligibleRefusals',
      enabled: true,
      signal: new AbortController().signal,
    })).resolves.toEqual({
      kind: 'updated',
      bindingId: 'binding-1',
      revision: 6,
      authorityEpoch: 2,
      binding: expect.objectContaining({
        id: 'binding-1',
        authorityEpoch: 2,
        enabled: true,
        inboundDebounceMs: 1_500,
      }),
    });

    expect(collection.batches).toEqual([[
      expect.objectContaining({
        kind: 'put',
        expectedRevision: 4,
        value: expect.objectContaining({ id: 'connection-1' }),
      }),
      expect.objectContaining({
        kind: 'put',
        expectedRevision: 5,
        value: expect.objectContaining({
          id: 'binding-1',
          payload: expect.objectContaining({
            allowBotSenders: true,
            inputMode: 'addressedMessages',
            inboundDebounceMs: 1_500,
            linkPreviewPolicy: 'providerDefault',
            senderFeedback: 'eligibleRefusals',
            enabled: true,
            authorityEpoch: 2,
            endpoint: bindingResolutionEndpoint,
            allowedPrincipalIds: ['person-1'],
            target: sessionTarget,
          }),
        }),
      }),
    ]]);
  });

  it('does not let Account-local enablement reopen a finalizing direct binding delete', async () => {
    const setEnabled = Reflect.get(management, 'setConversationBindingEnabledInAccountCollection');
    expect(setEnabled).toEqual(expect.any(Function));
    if (typeof setEnabled !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(sessionTarget, 5, {
      enabled: false,
      authorityEpoch: 2,
      deletionState: 'finalizingDelete',
    })]);

    await expect(setEnabled({
      collection,
      bindingId: 'binding-1',
      expectedRevision: 5,
      enabled: true,
      signal: new AbortController().signal,
    })).rejects.toMatchObject({
      code: 'channels_binding_set_enabled_delete_in_progress',
      retryable: false,
    });
    expect(collection.batches).toEqual([]);
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({
      enabled: false,
      authorityEpoch: 2,
      deletionState: 'finalizingDelete',
    });
  });

  it('carries a retained enabled approval policy unchanged through Account-local enablement', async () => {
    const setEnabled = Reflect.get(management, 'setConversationBindingEnabledInAccountCollection');
    expect(setEnabled).toEqual(expect.any(Function));
    if (typeof setEnabled !== 'function') return;

    const collection = createCollection([connectionRow(), bindingRow(approvalEnabledSessionTarget)]);
    await expect(setEnabled({
      collection,
      bindingId: 'binding-1',
      expectedRevision: 5,
      enabled: true,
      signal: new AbortController().signal,
    })).resolves.toMatchObject({ kind: 'updated', bindingId: 'binding-1', revision: 6 });

    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({
      target: approvalEnabledSessionTarget,
      enabled: true,
    });
  });

  it('shares the guarded Account-local connection policy CAS with the online Action owner', async () => {
    const update = Reflect.get(management, 'updateConversationConnectionInAccountCollection');
    expect(update).toEqual(expect.any(Function));
    if (typeof update !== 'function') return;

    const collection = createCollection([connectionRow()]);
    await expect(update({
      collection,
      connectionId: 'connection-1',
      expectedRevision: 4,
      enabled: false,
      signal: new AbortController().signal,
    })).resolves.toEqual({
      kind: 'updated',
      connectionId: 'connection-1',
      revision: 5,
      authorityEpoch: 2,
    });
    expect(collection.batches).toEqual([[
      expect.objectContaining({
        kind: 'put',
        expectedRevision: 4,
        value: expect.objectContaining({
          id: 'connection-1',
          'connection-id': 'connection-1',
          payload: expect.objectContaining({
            enabled: false,
            authorityEpoch: 2,
            historyGap: null,
            pollFailure: null,
          }),
        }),
      }),
    ]]);
  });
});
