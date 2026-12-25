import type {
  JsonValue,
  PluginInvocationContext,
  PluginServices,
  TargetedContributionSnapshot,
  TargetedContributionsService,
} from '@happier-dev/plugin-sdk';
import type { TargetedContributionPointRef } from '@happier-dev/plugin-sdk/contributions';
import type { PluginCollectionQuery } from '@happier-dev/plugin-sdk/collections';
import { compareCanonicalConversationResolutionCandidatesV1, ConversationPairingCreateResultV1Schema, type ConversationResolvedEndpointV1 } from '@happier-dev/channels-protocol/v1';
import { describe, expect, it, vi } from 'vitest';

import { computePluginWebhookPairingCodeDigestV1 } from '@happier-dev/plugin-sdk/webhooks';
import { projectConversationConnectionManagementRow, type ChannelStateRow } from './accountLocalBindingPolicy.js';
import { classifyConversationCommand } from './commands.js';
import {
  deriveConversationCheckpointRowId,
  runConversationCheckpointedPollForInvocation,
} from './ingress.js';
import * as management from './management.js';
import { createConversationPairingManager } from './pairing.js';
import {
  createCurrentConversationConnectionFixture,
  type ConversationConnectionFixtureAuthority,
} from './testkit/currentConnectionFixture.js';

import { MemoryCollection } from './testkit/memoryCollection.js';
type StateValue = Readonly<Record<string, unknown>>
  & Readonly<{ id: string; payload: Readonly<Record<string, unknown>> }>;
type StateRow = Readonly<{ rowId: string; revision: number; value: StateValue }>;
type StateMutation =
  | Readonly<{ kind: 'assert'; rowId: string; expectedRevision: number }>
  | Readonly<{ kind: 'put'; value: StateValue; expectedRevision: number | 'absent' }>;

const materialization = {
  machineId: 'machine-1',
  materializationId: 'materialization-1',
  pluginId: 'happier.channel.test',
} as const;

const checkpointedPollAction = Object.freeze({
  identity: Object.freeze({
    target: Object.freeze({ pluginId: 'happier.channels' }),
    point: Object.freeze({
      pointId: 'providers',
      protocol: Object.freeze({ id: 'happier.channels/providers', version: 1 }),
    }),
    contributor: Object.freeze({
      pluginId: materialization.pluginId,
      contributionId: 'checkpointed-poll-test-provider',
      immutableGenerationId: 'checkpointed-poll-test-generation',
    }),
    role: 'observationsPoll',
  }),
});

const pairingConnectionAuthority = {
  providerPluginId: materialization.pluginId,
  providerContributionSelection: {
    contributionId: 'pairing-test-provider',
  },
  providerSetupInput: { source: 'pairing-test' },
  credentialRef: null,
  transportOrigin: { serverIdentityId: 'srv_pairing_test', materializationRef: materialization },
  providerConnectionKey: 'connection-key-1',
  providerConfig: {},
  routingIdentityKey: 'r'.repeat(43),
  integrationPrincipal: { id: 'bot-1', label: 'Test bot' },
  authorityEpoch: 1,
} as const satisfies ConversationConnectionFixtureAuthority;

const checkpointedPollConnectionAuthority = {
  ...pairingConnectionAuthority,
  providerContributionSelection: {
    contributionId: 'checkpointed-poll-test-provider',
  },
} as const satisfies ConversationConnectionFixtureAuthority;

/** The generic host has already admitted this provider contribution. */
function targetedCheckpointedPollContribution(): TargetedContributionsService {
  return Object.freeze({
    observeForSelf<TContribution>(
      _point: TargetedContributionPointRef<TContribution>,
      _options: Readonly<{ onInvalidated: () => void }>,
    ) {
      return Object.freeze({
        dispose() {},
        async readCurrent(): Promise<TargetedContributionSnapshot<TContribution>> {
          return {
            occurrenceId: 'channels-test-occurrence',
            sourceCustody: { kind: 'development', registeredRootId: 'channels-test-root' },
            contributions: [{
              contributor: {
                pluginId: materialization.pluginId,
                contributionId: 'checkpointed-poll-test-provider',
                occurrenceId: 'checkpointed-poll-test-occurrence',
                sourceCustody: { kind: 'managed', immutableGenerationId: 'checkpointed-poll-test-generation', installSource: 'npm' },
              },
              protocol: { id: 'happier.channels/providers', version: 1 },
              operations: {
                observationsPoll: checkpointedPollAction,
                endpointResolve: checkpointedPollEndpointResolve,
              },
            }] as unknown as readonly TContribution[],
          };
        },
      });
    },
  });
}

const target = {
  kind: 'session',
  sessionId: 'session-1',
  policy: {
    deliveryMode: 'repliesOnly',
    permissionCeiling: 'read-only',
    approvals: { kind: 'off' },
    newSession: { kind: 'off' },
  },
} as const;

const approvalEnabledTarget = {
  ...target,
  policy: {
    ...target.policy,
    approvals: { kind: 'enabled', maximumScope: 'request' },
  },
} as const;

const newSessionPrincipalOutsidePairingAllowlistTarget = {
  ...target,
  policy: {
    ...target.policy,
    newSession: {
      kind: 'enabled',
      principalIds: ['person-2'],
      recipe: { agentId: 'agent-1' },
    },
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

let nextTestCensusId = 0;

function completePreBindingMessage(
  manager: ReturnType<typeof createConversationPairingManager>,
  input: Omit<Parameters<ReturnType<typeof createConversationPairingManager>['preparePreBindingMessage']>[0], 'censusId'>,
) {
  const prepared = manager.preparePreBindingMessage({
    ...input,
    censusId: `pairing-management-census-${++nextTestCensusId}`,
  });
  return prepared.kind === 'reserved'
    ? manager.commitPreBindingMessage(prepared)
    : prepared;
}

/**
 * The direct conversation these cases pair into by default. Pairing proves the
 * human through a private message, but the destination it binds is whichever
 * endpoint the owner selected, so both are named separately here.
 */
const directDestinationEndpoint = {
  kind: 'direct',
  audience: 'direct',
  id: 'chat-1',
  label: 'Alice',
} as const;

const sharedDestinationEndpoint = {
  kind: 'shared',
  audience: 'shared',
  id: 'group-9',
  label: 'Ops room',
} as const;

function endpointSelectionFor(
  endpoint: ConversationResolvedEndpointV1,
) {
  return {
    query: endpoint.label ?? endpoint.id,
    selected: { kind: endpoint.kind, audience: endpoint.audience, id: endpoint.id,
      ...(endpoint.parentId === undefined ? {} : { parentId: endpoint.parentId }) },
  } as const;
}

const directEndpointSelection = endpointSelectionFor(directDestinationEndpoint);

function pairingEndpointResolveAction(contributionId: string, immutableGenerationId: string) {
  return Object.freeze({
    identity: Object.freeze({
      target: Object.freeze({ pluginId: 'happier.channels' }),
      point: Object.freeze({
        pointId: 'providers',
        protocol: Object.freeze({ id: 'happier.channels/providers', version: 1 }),
      }),
      contributor: Object.freeze({
        pluginId: materialization.pluginId,
        contributionId,
        immutableGenerationId,
      }),
      role: 'endpointResolve',
    }),
  });
}

const pairingEndpointResolve = pairingEndpointResolveAction(
  pairingConnectionAuthority.providerContributionSelection.contributionId,
  'pairing-test-generation',
);
const checkpointedPollEndpointResolve = pairingEndpointResolveAction(
  checkpointedPollConnectionAuthority.providerContributionSelection.contributionId,
  'checkpointed-poll-test-generation',
);

/** The pairing connection's own admitted provider, exposing endpoint resolution. */
function targetedPairingContribution(readOccurrenceId = () => 'checkpointed-poll-test-occurrence'): TargetedContributionsService {
  return Object.freeze({
    observeForSelf<TContribution>(
      _point: TargetedContributionPointRef<TContribution>,
      _options: Readonly<{ onInvalidated: () => void }>,
    ) {
      return Object.freeze({
        dispose() {},
        async readCurrent(): Promise<TargetedContributionSnapshot<TContribution>> {
          return {
            occurrenceId: 'channels-test-occurrence',
            sourceCustody: { kind: 'development', registeredRootId: 'channels-test-root' },
            contributions: [{
              contributor: {
                pluginId: materialization.pluginId,
                ...pairingConnectionAuthority.providerContributionSelection,
                occurrenceId: readOccurrenceId(),
                sourceCustody: { kind: 'managed', immutableGenerationId: 'checkpointed-poll-test-generation', installSource: 'npm' },
              },
              protocol: { id: 'happier.channels/providers', version: 1 },
              operations: { endpointResolve: pairingEndpointResolve },
            }] as unknown as readonly TContribution[],
          };
        },
      });
    },
  });
}

/** Resolves whichever destination endpoints a case declares as current. */
function endpointResolutionExecutor(
  candidates: readonly ConversationResolvedEndpointV1[],
) {
  return vi.fn(async (
    action: unknown,
    _input: JsonValue,
    _executionOptions: Readonly<{ signal: AbortSignal }>,
  ) => {
    if (action !== pairingEndpointResolve && action !== checkpointedPollEndpointResolve) {
      throw new Error('Unexpected provider resolution Action.');
    }
    return {
      result: { kind: 'resolved' as const, candidates: [...candidates].sort(compareCanonicalConversationResolutionCandidatesV1) },
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
    };
  });
}

/**
 * The one mounted invocation context these pairing-management cases execute
 * against. Building it here keeps every case on the complete
 * `PluginInvocationContext` the host actually supplies, rather than a
 * per-case partial literal no compiler ever checked.
 */
function pairingManagementContext(input: Readonly<{
  collection: ReturnType<typeof createCollection>;
  actions?: Readonly<Record<string, unknown>>;
  targetedContributions?: TargetedContributionsService;
  endpointCandidates?: readonly ConversationResolvedEndpointV1[];
}>): PluginInvocationContext {
  return {
    invokedAtMs: 1_700_000_000_000,
    plugin: { id: 'happier.channels', version: '0.0.0' },
    contribution: {
      id: 'pairing-management',
      qualifiedId: 'happier.channels/actions/pairing-management',
    },
    surface: 'plugin',
    signal: new AbortController().signal,
    // This fixture crosses only the Account-storage, Action-execution, and
    // targeted-contribution host boundaries.
    services: {
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), diagnostic: vi.fn() },
      actions: {
        getCurrentExecutionRouting: async () => ({ serverIdentityId: 'srv_pairing_test', machineId: 'machine-1', pluginId: 'happier.channels' }),
        executeAdmittedTargetedOperationWithExecutionOrigin: endpointResolutionExecutor(
          input.endpointCandidates ?? [directDestinationEndpoint],
        ),
        ...input.actions,
      },
      storage: { account: { collection: () => input.collection } },
      targetedContributions: input.targetedContributions ?? targetedPairingContribution(),
    } as unknown as PluginServices,
  };
}

function createCollection(initial: readonly StateRow[]) {
  const collection = new MemoryCollection<StateValue>();
  const rows = collection.rows;
  for (const row of initial) rows.set(row.rowId, row);
  const batches: StateMutation[][] = [];
  let loseNextUpdatedBatchResponse = false;
  return {
    rows,
    batches,
    loseNextUpdatedBatchResponse() {
      loseNextUpdatedBatchResponse = true;
    },
    async get(rowId: string) {
      return rows.get(rowId) ?? null;
    },
    async query(request: PluginCollectionQuery) {
      return collection.query(request);
    },
    async batch(operations: readonly StateMutation[]) {
      batches.push([...operations]);
      for (const operation of operations) {
        const rowId = operation.kind === 'put' ? operation.value.id : operation.rowId;
        const current = rows.get(rowId);
        const matches = operation.expectedRevision === 'absent'
          ? current === undefined
          : current?.revision === operation.expectedRevision;
        if (!matches) return { status: 'conflict' as const, results: [] };
      }
      const results = operations.flatMap((operation) => {
        if (operation.kind !== 'put') return [];
        const revision = (rows.get(operation.value.id)?.revision ?? 0) + 1;
        rows.set(operation.value.id, { rowId: operation.value.id, revision, value: operation.value });
        return [{ rowId: operation.value.id, revision, deleted: false as const }];
      });
      if (loseNextUpdatedBatchResponse) {
        loseNextUpdatedBatchResponse = false;
        throw new Error('simulated response loss after commit');
      }
      return { status: 'updated' as const, results };
    },
  };
}

function connectionRow(
  transport: Parameters<typeof createCurrentConversationConnectionFixture>[0]['transport'] = { kind: 'socket' },
): StateRow {
  const connection = createCurrentConversationConnectionFixture({
    connectionId: 'connection-1',
    configurationRevision: 4,
    authority: pairingConnectionAuthority,
    createdAt: 1_000,
    updatedAt: 1_000,
    transport,
    overlapSafety: 'safe',
    replayContinuity: 'none',
    outboundTextLimit: { maximum: 4_000, unit: 'unicodeCodePoints' },
    pairingDeepLinkTemplate: 'https://example.test/pair?token={{token}}',
  });
  return {
    rowId: 'connection-1',
    revision: 4,
    value: connection,
  };
}

function checkpointedPullConnectionRow(): StateRow {
  const connection = createCurrentConversationConnectionFixture({
    connectionId: 'connection-1',
    configurationRevision: 4,
    authority: checkpointedPollConnectionAuthority,
    createdAt: 1_000,
    updatedAt: 1_000,
    transport: { kind: 'checkpointedPull' },
    overlapSafety: 'safe',
    replayContinuity: 'checkpointed',
    outboundTextLimit: { maximum: 4_000, unit: 'unicodeCodePoints' },
    pairingDeepLinkTemplate: 'https://example.test/pair?token={{token}}',
  });
  return {
    rowId: 'connection-1',
    revision: 4,
    value: connection,
  };
}

describe('Channels pairing management writer', () => {
  it('rejoins the same Discussion pairing after its committed response is lost', async () => {
    const collection = createCollection([connectionRow()]);
    const discussionTarget = { kind: 'discussion', discussionId: 'discussion-1', policy: { deliveryMode: 'repliesOnly' } } as const;
    const context = pairingManagementContext({ collection, actions: { execute: vi.fn(async () => ({
      v: 1, serverId: 'home-1', discussionId: 'discussion-1', messages: [], messageSeq: 0,
      hasMoreOlder: false, incomplete: false,
    })) } });
    const manager = createConversationPairingManager({ generationId: 'generation-1', now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]), createId: kind => `${kind}-1` });
    try {
      const handlers = management.createConversationPairingManagementHandlers(manager);
      const challenge = await handlers.create({ connectionId: 'connection-1', expectedConnectionRevision: 4,
        pairingRequestId: 'discussion-pair', endpointSelection: directEndpointSelection, target: discussionTarget }, context);
      if (challenge.kind !== 'created') throw new Error('Expected pairing challenge');
      const proposal = completePreBindingMessage(manager, { connectionId: 'connection-1',
        executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
        endpoint: directDestinationEndpoint, actor: { principalId: 'actual-human', kind: 'human', isIntegrationSelf: false },
        contentProvenance: 'original', command: classifyConversationCommand(`/pair ${challenge.manualToken}`) });
      if (proposal.kind !== 'matched') throw new Error('Expected pairing proposal');
      const finalizeInput = { generationId: challenge.generationId, proposalId: proposal.proposalId,
        connectionId: 'connection-1', finalizeIdempotencyKey: 'discussion-finalize' };
      collection.loseNextUpdatedBatchResponse();
      await expect(handlers.finalize(finalizeInput, context)).resolves.toEqual({ kind: 'retryableFailure' });
      await expect(handlers.finalize(finalizeInput, context)).resolves.toMatchObject({ kind: 'rejoined',
        binding: { id: 'binding-1', target: discussionTarget, allowedPrincipalIds: ['actual-human'] } });
      expect([...collection.rows.values()].filter(row => row.value['record-kind'] === 'binding')).toHaveLength(1);
    } finally { manager.dispose(); }
  });

  it('reads only the exact live challenge with one Account row read and no inventory query, then refuses expiry', async () => {
    let now = 1_000;
    const collection = createCollection([connectionRow()]);
    const context = pairingManagementContext({ collection });
    const manager = createConversationPairingManager({ generationId: 'generation-1', now: () => now,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]), createId: kind => `${kind}-1` });
    const handlers = management.createConversationPairingManagementHandlers(manager);
    const challenge = await handlers.create({ connectionId: 'connection-1', expectedConnectionRevision: 4,
      pairingRequestId: 'read-request', endpointSelection: directEndpointSelection, target }, context);
    if (challenge.kind !== 'created') throw new Error('Expected pairing challenge');
    const readInput = { connectionId: 'connection-1', generationId: challenge.generationId, challengeId: challenge.challengeId };
    const get = vi.spyOn(collection, 'get');
    const query = vi.spyOn(collection, 'query');
    expect(await handlers.read(readInput, context)).toMatchObject({ kind: 'ready', pairing: {
      challenges: [{ challengeId: challenge.challengeId, expiresAt: challenge.expiresAt }], proposals: [],
    } });
    expect(get).toHaveBeenCalledTimes(1);
    expect(query).not.toHaveBeenCalled();
    expect(await handlers.read({ ...readInput, challengeId: 'another-challenge' }, context)).toEqual({ kind: 'unavailable' });
    now = challenge.expiresAt;
    expect(await handlers.read(readInput, context)).toEqual({ kind: 'unavailable' });
    expect(manager.readManagementProjection().challenges).toEqual([]);
    manager.dispose();
  });

  const proofTopic = { kind: 'thread', audience: 'shared', id: 'group-9:7', parentId: 'group-9', label: 'Proof topic' } as const;
  const routerTarget = {
    kind: 'threadRouter',
    principalGroups: [{ id: 'owner', principalIds: [] }],
    routes: [{ id: 'owner-route', when: { group: 'owner', forwarded: 'any' }, recipe: { agentId: 'codex' }, policy: target.policy }],
  } as const;

  it.each([true, false])('keeps a shared-destination parent router paused with only the proved principal (shared proof: %s)', async sharedProof => {
    const collection = createCollection([connectionRow()]);
    const context = pairingManagementContext({ collection, endpointCandidates: [sharedDestinationEndpoint, proofTopic] });
    const manager = createConversationPairingManager({ generationId: 'generation-1', now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]), createId: kind => `${kind}-1` });
    const handlers = management.createConversationPairingManagementHandlers(manager);
    const challenge = await handlers.create({ connectionId: 'connection-1', expectedConnectionRevision: 4,
      pairingRequestId: 'router-pair', endpointSelection: endpointSelectionFor(sharedDestinationEndpoint),
      ...(sharedProof ? { proofEndpointSelection: endpointSelectionFor(proofTopic) } : {}), target: routerTarget }, context);
    if (challenge.kind !== 'created') throw new Error('Expected pairing challenge');
    expect(ConversationPairingCreateResultV1Schema.parse(challenge)).toEqual(challenge);
    if (sharedProof) expect(challenge).toMatchObject({ proofEndpoint: proofTopic, deepLinkUrl: null });
    const proposal = completePreBindingMessage(manager, { connectionId: 'connection-1',
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
      endpoint: sharedProof ? proofTopic : directDestinationEndpoint,
      actor: { principalId: 'actual-human', kind: 'human', isIntegrationSelf: false },
      contentProvenance: 'original', command: classifyConversationCommand(`/pair ${challenge.manualToken}`) });
    if (proposal.kind !== 'matched') throw new Error('Expected pairing proposal');
    const finalizeInput = { generationId: challenge.generationId, proposalId: proposal.proposalId,
      connectionId: 'connection-1',  finalizeIdempotencyKey: 'router-finalize' };
    collection.loseNextUpdatedBatchResponse();
    await expect(handlers.finalize(finalizeInput, context)).resolves.toEqual({ kind: 'retryableFailure' });
    const result = await handlers.finalize(finalizeInput, context);
    expect(result).toMatchObject({ kind: 'rejoined', binding: { endpoint: sharedDestinationEndpoint,
      target: { ...routerTarget, principalGroups: [{ id: 'owner', principalIds: ['actual-human'] }] },
      allowedPrincipalIds: ['actual-human'], enabled: false, inputMode: 'directMentionsOnly' } });
    expect([...collection.rows.values()].filter(row => row.value['record-kind'] === 'binding')).toHaveLength(1);
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({ enabled: false, allowedPrincipalIds: ['actual-human'] });
  });

  it.each([
    { principalGroups: [{ id: 'owner', principalIds: ['injected'] }] },
    { principalGroups: [{ id: 'owner', principalIds: [] }, { id: 'other', principalIds: [] }] },
  ])('rejects caller-injected members or multiple bootstrap groups: $principalGroups', async ({ principalGroups }) => {
    const collection = createCollection([connectionRow()]);
    const context = pairingManagementContext({ collection });
    const manager = createConversationPairingManager({ generationId: 'generation-1', now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]), createId: kind => `${kind}-1` });
    await expect(management.createConversationPairingManagementHandlers(manager).create({
      connectionId: 'connection-1', expectedConnectionRevision: 4, pairingRequestId: 'injected-router',
      endpointSelection: directEndpointSelection, target: { ...routerTarget, principalGroups },
    }, context)).rejects.toMatchObject({ code: 'channels_pairing_router_bootstrap_invalid' });
    expect(manager.readManagementProjection()).toMatchObject({ challenges: [], proposals: [] });
    expect(collection.batches).toHaveLength(0);
  });

  it.each([directDestinationEndpoint, { ...proofTopic, parentId: 'another-parent' }])('refuses a proof selection outside the selected shared destination: %j', async proofEndpoint => {
    const collection = createCollection([connectionRow()]);
    const context = pairingManagementContext({ collection, endpointCandidates: [sharedDestinationEndpoint, proofEndpoint] });
    const manager = createConversationPairingManager({ generationId: 'generation-1', now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]), createId: kind => `${kind}-1` });
    await expect(management.createConversationPairingManagementHandlers(manager).create({
      connectionId: 'connection-1', expectedConnectionRevision: 4, pairingRequestId: 'wrong-proof',
      endpointSelection: endpointSelectionFor(sharedDestinationEndpoint), proofEndpointSelection: endpointSelectionFor(proofEndpoint),
      target: routerTarget,
    }, context)).rejects.toMatchObject({ code: 'channels_pairing_proof_endpoint_mismatch' });
    expect(manager.readManagementProjection().challenges).toHaveLength(0);
  });

  it('retains the exact shared proof endpoint across same-ID provider replacement', async () => {
    const collection = createCollection([connectionRow()]);
    let providerReads = 0;
    const context = pairingManagementContext({ collection,
      endpointCandidates: [sharedDestinationEndpoint],
      targetedContributions: targetedPairingContribution(() => ++providerReads <= 2 ? 'original' : 'replacement'),
    });
    const manager = createConversationPairingManager({ generationId: 'generation-1', now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]), createId: kind => `${kind}-1` });
    await expect(management.createConversationPairingManagementHandlers(manager).create({
      connectionId: 'connection-1', expectedConnectionRevision: 4, pairingRequestId: 'replaced-provider',
      endpointSelection: endpointSelectionFor(sharedDestinationEndpoint), proofEndpointSelection: endpointSelectionFor(sharedDestinationEndpoint), target,
    }, context)).resolves.toMatchObject({ kind: 'created' });
    expect(manager.readManagementProjection().challenges).toHaveLength(1);
  });

  it.each([
    { policy: { ...target.policy, approvals: { kind: 'enabled', maximumScope: 'request', principalIds: ['unproved'] } } },
    { recipe: { agentId: 'codex', attestedContext: { externalPrincipalId: 'unproved' } } },
    { when: { group: 'missing', forwarded: 'any' } },
  ] as const)('revalidates bootstrap route authority and recipes before persistence: %j', async routeOverride => {
    const collection = createCollection([connectionRow()]);
    const context = pairingManagementContext({ collection, endpointCandidates: [sharedDestinationEndpoint] });
    const manager = createConversationPairingManager({ generationId: 'generation-1', now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]), createId: kind => `${kind}-1` });
    const handlers = management.createConversationPairingManagementHandlers(manager);
    const challenge = await handlers.create({ connectionId: 'connection-1', expectedConnectionRevision: 4,
      pairingRequestId: 'invalid-route', endpointSelection: endpointSelectionFor(sharedDestinationEndpoint),
      target: { ...routerTarget, routes: [{ ...routerTarget.routes[0], ...routeOverride }] } }, context);
    if (challenge.kind !== 'created') throw new Error('Expected pairing challenge');
    const proposal = completePreBindingMessage(manager, { connectionId: 'connection-1',
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin), endpoint: directDestinationEndpoint,
      actor: { principalId: 'actual-human', kind: 'human', isIntegrationSelf: false }, contentProvenance: 'original',
      command: classifyConversationCommand(`/pair ${challenge.manualToken}`) });
    if (proposal.kind !== 'matched') throw new Error('Expected pairing proposal');
    const finalization = handlers.finalize({ generationId: challenge.generationId, proposalId: proposal.proposalId,
      connectionId: 'connection-1',  finalizeIdempotencyKey: 'invalid-finalize' }, context);
    if ('when' in routeOverride) await expect(finalization).resolves.toEqual({ kind: 'retryableFailure' });
    else await expect(finalization).rejects.toMatchObject({ code: 'channels_binding_create_corrupt' });
    expect([...collection.rows.values()].filter(row => row.value['record-kind'] === 'binding')).toHaveLength(0);
    expect(manager.readManagementProjection().proposals).toMatchObject([{ state: 'proposed', principalId: 'actual-human' }]);
  });
  it('returns the strict created handoff from the public pairing create Action', async () => {
    const createHandlers = Reflect.get(management, 'createConversationPairingManagementHandlers');
    expect(createHandlers).toEqual(expect.any(Function));
    if (typeof createHandlers !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const context = pairingManagementContext({
      collection,
      actions: { execute: vi.fn(async () => ({ kind: 'verified' as const })) },
    });
    const manager = createConversationPairingManager({
      generationId: 'generation-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]),
      createId: (kind) => `${kind}-1`,
    });
    const handlers = createHandlers(manager);

    const result = await handlers.create({
      connectionId: 'connection-1',
      expectedConnectionRevision: 4,
      pairingRequestId: 'pairing-request-1',
      endpointSelection: directEndpointSelection,
      target,
    }, context);

    expect(ConversationPairingCreateResultV1Schema.parse(result)).toEqual({
      kind: 'created',
      generationId: 'generation-1',
      challengeId: 'challenge-1',
      expiresAt: 601_000,

      destinationLabel: 'Test bot',
      manualToken: '00000001',
      deepLinkUrl: 'https://example.test/pair?token=00000001',
    });
  });

  it('links the private chat the code comes from when no conversation was chosen, and names the Home endpoint that must admit it', async () => {
    const row = connectionRow({
      kind: 'durablePush',
      webhookContributionRef: { pluginId: materialization.pluginId, localId: 'updates' },
      webhookEndpointId: 'whe_pairing_test',
      webhookSourceInstanceId: 'source-1',
    });
    expect(projectConversationConnectionManagementRow(row as ChannelStateRow)).toMatchObject({ privateChatPairing: 'required' });
    expect(projectConversationConnectionManagementRow(connectionRow() as ChannelStateRow)).toMatchObject({ privateChatPairing: 'available' });
    const collection = createCollection([row]);
    const context = pairingManagementContext({
      collection,
      actions: { execute: vi.fn(async () => ({ kind: 'verified' as const })) },
      endpointCandidates: [],
    });
    const manager = createConversationPairingManager({
      generationId: 'generation-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]),
      createId: (kind) => `${kind}-1`,
    });
    const handlers = management.createConversationPairingManagementHandlers(manager);
    const input = { connectionId: 'connection-1', expectedConnectionRevision: 4, pairingRequestId: 'pairing-request-1' };
    await expect(handlers.create({ ...input, target: { kind: 'threadRouter', principalGroups: [{ id: 'senders', principalIds: [] }], routes: [] } }, context))
      .rejects.toMatchObject({ code: 'channels_pairing_endpoint_unavailable' });

    const webhookPairing = { webhookEndpointId: 'whe_pairing_test', codeDigest: computePluginWebhookPairingCodeDigestV1('00000001') };
    const challenge = await handlers.create({ ...input, target: automationTarget }, context);
    expect(ConversationPairingCreateResultV1Schema.parse(challenge)).toMatchObject({ manualToken: '00000001', webhookPairing });
    await expect(handlers.create({ ...input, target: automationTarget }, context)).resolves.toEqual(challenge);
    expect(manager.readManagementProjection().challenges).toMatchObject([{ webhookPairing }]);

    const message = {
      connectionId: 'connection-1',
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
      actor: { principalId: 'person-1', kind: 'human' as const, isIntegrationSelf: false },
      contentProvenance: 'original' as const,
      command: classifyConversationCommand('/start 00000001'),
    };
    expect(completePreBindingMessage(manager, { ...message, endpoint: sharedDestinationEndpoint }).kind).toBe('silent');
    const proposal = completePreBindingMessage(manager, { ...message, endpoint: directDestinationEndpoint });
    if (proposal.kind !== 'matched') throw new Error('Expected a pairing proposal.');
    await expect(handlers.finalize({
      generationId: 'generation-1', proposalId: proposal.proposalId, connectionId: 'connection-1', finalizeIdempotencyKey: 'finalize-1',
    }, context)).resolves.toMatchObject({
      kind: 'created', binding: { enabled: true, endpoint: directDestinationEndpoint, allowedPrincipalIds: ['person-1'] },
    });
  });

  it('enables a private-DM binding after pairing revalidates the Automation target', async () => {
    const createHandlers = Reflect.get(management, 'createConversationPairingManagementHandlers');
    expect(createHandlers).toEqual(expect.any(Function));
    if (typeof createHandlers !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const execute = vi.fn(async () => ({ kind: 'verified' as const }));
    const context = pairingManagementContext({ collection, actions: { execute } });
    const manager = createConversationPairingManager({
      generationId: 'generation-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]),
      createId: (kind) => `${kind}-1`,
    });
    const handlers = createHandlers(manager);
    const challenge = await handlers.create({
      connectionId: 'connection-1',
      expectedConnectionRevision: 4,
      pairingRequestId: 'pairing-request-1',
      endpointSelection: directEndpointSelection,
      target: finalResultAutomationTarget,
    }, context);
    if (!('manualToken' in challenge)) throw new Error('Expected a verified pairing challenge.');
    const proposal = completePreBindingMessage(manager, {
      connectionId: 'connection-1',
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
      endpoint: { kind: 'direct', audience: 'direct', id: 'chat-1', label: 'Alice' },
      actor: { principalId: 'person-1', kind: 'human', isIntegrationSelf: false },
      contentProvenance: 'original',
      command: classifyConversationCommand(`/pair ${challenge.manualToken}`),
    });
    if (proposal.kind !== 'matched') throw new Error('Expected a pairing proposal.');

    await expect(handlers.finalize({
      generationId: challenge.generationId,
      proposalId: proposal.proposalId,
      connectionId: 'connection-1',

      finalizeIdempotencyKey: 'finalize-1',
    }, context)).resolves.toMatchObject({
      kind: 'created',
      binding: {
        enabled: true,
        target: {
          kind: 'automation',
          automationId: 'automation-1',
          policy: { resultDelivery: 'finalResult' },
        },
      },
    });

    expect(execute).toHaveBeenNthCalledWith(
      1,
      'automation.conversation.target.verify',
      {
        automationId: 'automation-1',
        // Early pairing feedback runs before the proposal mints a binding id.
        resultDelivery: 'finalResult',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(execute).toHaveBeenNthCalledWith(
      2,
      'automation.conversation.target.verify',
      {
        automationId: 'automation-1',
        resultDelivery: 'finalResult',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(collection.batches).toHaveLength(1);
    expect(collection.rows.get('binding-1')?.value).toMatchObject({
      payload: {
        target: {
          kind: 'automation',
          automationId: 'automation-1',
          policy: { resultDelivery: 'finalResult' },
        },
      },
    });
  });

  it('retries the current poll failure after bookkeeping and recovers a lost write response', async () => {
    const retry = Reflect.get(management, 'retryConversationConnectionPollForInvocation');
    expect(retry).toEqual(expect.any(Function));
    if (typeof retry !== 'function') return;

    const initial = checkpointedPullConnectionRow();
    const collection = createCollection([{
      ...initial,
      revision: initial.revision + 1,
      value: {
        ...initial.value,
        payload: {
          ...initial.value.payload,
          pollFailure: {
            phase: 'blocked',
            attemptCount: 2,
            retryNotBeforeMs: null,
            evidence: { kind: 'provider', reason: 'credentialInvalid' },
          },
        },
      },
    }]);
    const context = pairingManagementContext({ collection });
    collection.loseNextUpdatedBatchResponse();

    await expect(retry({
      connectionId: 'connection-1',
    }, context)).resolves.toEqual({
      kind: 'retryScheduled',
      connectionId: 'connection-1',
      revision: 4,
      authorityEpoch: 1,
    });

    expect(collection.batches).toHaveLength(1);
    expect(collection.rows.get('connection-1')).toMatchObject({
      revision: 6,
      value: { payload: { pollFailure: { phase: 'retryDue', retryNotBeforeMs: 0, attemptCount: 2,
        evidence: { kind: 'provider', reason: 'credentialInvalid' } } } },
    });
    await expect(retry({
      connectionId: 'connection-1',
    }, context)).resolves.toMatchObject({ kind: 'retryScheduled', revision: 4 });
    expect(collection.batches).toHaveLength(1);
    await expect(management.updateConversationConnectionForInvocation({
      connectionId: 'connection-1', expectedRevision: 4, enabled: true,
    }, context)).resolves.toMatchObject({ kind: 'unchanged', revision: 4 });
    await expect(retry({ connectionId: 'connection-1' }, context))
      .resolves.toMatchObject({ kind: 'retryScheduled', revision: 4 });
    expect(collection.batches).toHaveLength(1);
  });

  it('retries the current connection generation without a caller version witness', async () => {
    const retry = Reflect.get(management, 'retryConversationConnectionPollForInvocation');
    expect(retry).toEqual(expect.any(Function));
    if (typeof retry !== 'function') return;

    const initial = checkpointedPullConnectionRow();
    const collection = createCollection([{
      ...initial,
      value: {
        ...initial.value,
        payload: {
          ...initial.value.payload,
          pollFailure: {
            phase: 'blocked',
            attemptCount: 1,
            retryNotBeforeMs: null,
            evidence: { kind: 'provider', reason: 'permissionMissing' },
          },
        },
      },
    }]);
    const context = pairingManagementContext({ collection });

    await expect(retry({
      connectionId: 'connection-1',
    }, context)).resolves.toMatchObject({ kind: 'retryScheduled', authorityEpoch: 1 });

    expect(collection.batches).toHaveLength(1);
    expect(collection.rows.get('connection-1')?.value.payload.pollFailure).toMatchObject({
      phase: 'retryDue', evidence: { kind: 'provider', reason: 'permissionMissing' },
    });
  });

  it('rejects a pairing target whose /new principal is outside the pairing binding allowlist without consuming its proposal', async () => {
    const createHandlers = Reflect.get(management, 'createConversationPairingManagementHandlers');
    expect(createHandlers).toEqual(expect.any(Function));
    if (typeof createHandlers !== 'function') return;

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
    const context = pairingManagementContext({ collection, actions: { execute } });
    const manager = createConversationPairingManager({
      generationId: 'generation-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]),
      createId: (kind) => `${kind}-1`,
    });
    const handlers = createHandlers(manager);
    const challenge = await handlers.create({
      connectionId: 'connection-1',
      expectedConnectionRevision: 4,
      pairingRequestId: 'pairing-request-1',
      endpointSelection: directEndpointSelection,
      target: newSessionPrincipalOutsidePairingAllowlistTarget,
    }, context);
    if (challenge.kind !== 'created') throw new Error('Expected a created pairing challenge.');
    const proposal = completePreBindingMessage(manager, {
      connectionId: 'connection-1',
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
      endpoint: { kind: 'direct', audience: 'direct', id: 'chat-1', label: 'Alice' },
      actor: { principalId: 'person-1', kind: 'human', isIntegrationSelf: false },
      contentProvenance: 'original',
      command: classifyConversationCommand(`/pair ${challenge.manualToken}`),
    });
    if (proposal.kind !== 'matched') throw new Error('Expected a pairing proposal.');

    await expect(handlers.finalize({
      generationId: challenge.generationId,
      proposalId: proposal.proposalId,
      connectionId: 'connection-1',

      finalizeIdempotencyKey: 'finalize-1',
    }, context)).rejects.toMatchObject({ code: 'channels_binding_create_corrupt' });

    expect(execute).not.toHaveBeenCalled();
    expect(collection.batches).toHaveLength(0);
    expect(collection.rows.has('binding-1')).toBe(false);
    await expect(handlers.cancel({
      generationId: challenge.generationId,
      proposalId: proposal.proposalId,
    }, context)).resolves.toEqual({ kind: 'cancelled' });
  });

  it('refuses to cancel a pairing item whose connection the current Account no longer owns', async () => {
    const createHandlers = Reflect.get(management, 'createConversationPairingManagementHandlers');
    expect(createHandlers).toEqual(expect.any(Function));
    if (typeof createHandlers !== 'function') return;

    const ownerCollection = createCollection([connectionRow()]);
    const ownerContext = pairingManagementContext({ collection: ownerCollection });
    const manager = createConversationPairingManager({
      generationId: 'generation-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]),
      createId: (kind) => `${kind}-1`,
    });
    const handlers = createHandlers(manager);
    const challenge = await handlers.create({
      connectionId: 'connection-1',
      expectedConnectionRevision: 4,
      pairingRequestId: 'pairing-request-1',
      endpointSelection: directEndpointSelection,
      target,
    }, ownerContext);
    if (challenge.kind !== 'created') throw new Error('Expected a created pairing challenge.');

    // The pairing manager belongs to the plugin generation, which outlives an
    // Account change; this is the same manager reached through another
    // Account's storage scope, which does not own that connection row.
    const otherAccountContext = pairingManagementContext({ collection: createCollection([]) });
    await expect(handlers.cancel({
      generationId: challenge.generationId,
      challengeId: challenge.challengeId,
    }, otherAccountContext)).resolves.toEqual({ kind: 'notCancelled', reason: 'unavailable' });

    // Positive twin: the owning Account can still cancel the very same item.
    await expect(handlers.cancel({
      generationId: challenge.generationId,
      challengeId: challenge.challengeId,
    }, ownerContext)).resolves.toEqual({ kind: 'cancelled' });
  });

  it('persists the owner-chosen enabled approval policy through pairing finalization', async () => {
    const createHandlers = Reflect.get(management, 'createConversationPairingManagementHandlers');
    expect(createHandlers).toEqual(expect.any(Function));
    if (typeof createHandlers !== 'function') return;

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
    const context = pairingManagementContext({ collection, actions: { execute } });
    const manager = createConversationPairingManager({
      generationId: 'generation-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]),
      createId: (kind) => `${kind}-1`,
    });
    const handlers = createHandlers(manager);
    const challenge = await handlers.create({
      connectionId: 'connection-1',
      expectedConnectionRevision: 4,
      pairingRequestId: 'pairing-request-1',
      endpointSelection: directEndpointSelection,
      target: approvalEnabledTarget,
    }, context);
    if (challenge.kind !== 'created') throw new Error('Expected a created pairing challenge.');
    const proposal = completePreBindingMessage(manager, {
      connectionId: 'connection-1',
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
      endpoint: { kind: 'direct', audience: 'direct', id: 'chat-1', label: 'Alice' },
      actor: { principalId: 'person-1', kind: 'human', isIntegrationSelf: false },
      contentProvenance: 'original',
      command: classifyConversationCommand(`/pair ${challenge.manualToken}`),
    });
    if (proposal.kind !== 'matched') throw new Error('Expected a pairing proposal.');

    await expect(handlers.finalize({
      generationId: challenge.generationId,
      proposalId: proposal.proposalId,
      connectionId: 'connection-1',

      finalizeIdempotencyKey: 'finalize-1',
    }, context)).resolves.toMatchObject({ kind: 'created' });

    // Pairing finalization is a binding writer like any other: it stores the
    // owner's exact approval ceiling rather than clamping it.
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({
      target: {
        kind: 'session',
        policy: { approvals: { kind: 'enabled', maximumScope: 'request' } },
      },
    });
  });

  it('requires the first poll baseline but not dismissal of a later history-gap notice for pairing', async () => {
    const createHandlers = Reflect.get(management, 'createConversationPairingManagementHandlers');
    expect(createHandlers).toEqual(expect.any(Function));
    if (typeof createHandlers !== 'function') return;

    const connection = checkpointedPullConnectionRow();
    const collection = createCollection([connection]);
    const resolveEndpoint = endpointResolutionExecutor([directDestinationEndpoint]);
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async (
      operation: unknown,
      input: JsonValue,
      executionOptions: Readonly<{ signal: AbortSignal }>,
    ) => (
      operation === checkpointedPollEndpointResolve
        ? await resolveEndpoint(operation, input, executionOptions)
        : {
          result: { kind: 'checkpointOnly', checkpointAfterBatch: { offset: '43' } },
          executionOrigin: pairingConnectionAuthority.transportOrigin,
        }
    ));
    const context = pairingManagementContext({
      collection,
      actions: { execute: vi.fn(), executeAdmittedTargetedOperationWithExecutionOrigin },
      targetedContributions: targetedCheckpointedPollContribution(),
    });
    const manager = createConversationPairingManager({
      generationId: 'generation-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]),
      createId: (kind) => `${kind}-1`,
    });
    const handlers = createHandlers(manager);
    const createInput = {
      connectionId: 'connection-1',
      expectedConnectionRevision: 4,
      pairingRequestId: 'pairing-request-1',
      endpointSelection: directEndpointSelection,
      target,
    } as const;

    await expect(handlers.create(createInput, context)).rejects.toMatchObject({
      code: 'channels_pairing_connection_baseline_pending',
      retryable: true,
    });

    const pollResult = await runConversationCheckpointedPollForInvocation({
      connectionId: 'connection-1',
      waitMs: 0,
    }, context);
    expect(collection.rows.get('connection-1')?.value.payload.pollFailure).toBeNull();
    expect(pollResult).toMatchObject({
      kind: 'committed',
      connectionId: 'connection-1',
      authorityEpoch: 1,
    });
    expect(executeAdmittedTargetedOperationWithExecutionOrigin.mock.calls[0]?.[1]).toMatchObject({ checkpoint: null });

    const checkpointId = await deriveConversationCheckpointRowId({
      connectionId: 'connection-1',
      routingIdentityKey: 'r'.repeat(43),
    });
    expect(collection.rows.get(checkpointId)?.value).toMatchObject({
      payload: { opaqueToken: { offset: '43' } },
    });

    const baselineConnection = collection.rows.get('connection-1');
    if (baselineConnection === undefined) throw new Error('Expected the current baseline connection.');
    const expectedConnectionRevision = baselineConnection.value.payload.configurationRevision;
    if (typeof expectedConnectionRevision !== 'number') throw new Error('Expected the current connection configuration revision.');
    collection.rows.set('connection-1', { ...baselineConnection, revision: baselineConnection.revision + 1,
      value: { ...baselineConnection.value, payload: { ...baselineConnection.value.payload,
        historyGap: { reportedAt: 1_000, reason: 'providerHistoryUnavailable' } } } });

    await expect(handlers.create({ ...createInput, expectedConnectionRevision }, context)).resolves.toMatchObject({
      generationId: 'generation-1',
      challengeId: 'challenge-1',
      manualToken: '00000001',
    });
    expect(collection.rows.get('connection-1')?.value.payload.historyGap).toMatchObject({ reason: 'providerHistoryUnavailable' });
  });

  it.each(['none', 'bookkeeping', 'configuration', 'authority'] as const)('preserves the selected shared destination through non-authority connection edits during pairing: %s', async change => {
    const createHandlers = Reflect.get(management, 'createConversationPairingManagementHandlers');
    expect(createHandlers).toEqual(expect.any(Function));
    if (typeof createHandlers !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const context = pairingManagementContext({
      collection,
      endpointCandidates: [directDestinationEndpoint, sharedDestinationEndpoint],
      actions: {
        execute: vi.fn(async () => {
          if (change !== 'none') {
            const current = collection.rows.get('connection-1')!;
            collection.rows.set('connection-1', { ...current, revision: current.revision + 1,
              value: { ...current.value, payload: { ...current.value.payload,
                ...(change === 'authority'
                  ? { configurationRevision: 5, authorityEpoch: 2 }
                  : change === 'configuration'
                  ? { configurationRevision: 5, }
                  : { providerReadiness: { code: 'providerCredentialInvalid' } }),
              } } });
          }
          return {
          ok: true,
          projection: 'externalShareableV1' as const,
          sessionId: 'session-1',
          scannedThroughSeq: 12,
          nextCursor: 'cursor-12',
          hasMore: false,
          items: [],
        }; }),
      },
    });
    const manager = createConversationPairingManager({
      generationId: 'generation-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]),
      createId: (kind) => `${kind}-1`,
    });
    const handlers = createHandlers(manager);
    const challenge = await handlers.create({
      connectionId: 'connection-1',
      expectedConnectionRevision: 4,
      pairingRequestId: 'pairing-request-1',
      endpointSelection: endpointSelectionFor(sharedDestinationEndpoint),
      target,
    }, context);
    if (challenge.kind !== 'created') throw new Error('Expected a created pairing challenge.');

    // The proof itself must remain a private message: a shared endpoint can
    // never carry the token, so the group is bound only by owner selection.
    expect(manager.preparePreBindingMessage({
      censusId: 'shared-proof-census',
      connectionId: 'connection-1',
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
      endpoint: sharedDestinationEndpoint,
      actor: { principalId: 'person-1', kind: 'human', isIntegrationSelf: false },
      contentProvenance: 'original',
      command: classifyConversationCommand(`/pair ${challenge.manualToken}`),
    })).toEqual({ kind: 'silent', ownerReason: 'ineligibleCaller' });

    const proposal = completePreBindingMessage(manager, {
      connectionId: 'connection-1',
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
      endpoint: directDestinationEndpoint,
      actor: { principalId: 'person-1', kind: 'human', isIntegrationSelf: false },
      contentProvenance: 'original',
      command: classifyConversationCommand(`/pair ${challenge.manualToken}`),
    });
    if (proposal.kind !== 'matched') throw new Error('Expected a pairing proposal.');

    // The owner still sees which private conversation proved the person.
    expect(manager.readManagementProjection().proposals).toEqual([
      expect.objectContaining({ endpointLabel: 'Alice' }),
    ]);

    const result = await handlers.finalize({
      generationId: challenge.generationId,
      proposalId: proposal.proposalId,
      connectionId: 'connection-1',

      finalizeIdempotencyKey: 'finalize-1',
    }, context);
    if (change === 'authority') {
      expect(result).toEqual({ kind: 'staleConnectionRevision' });
      expect(collection.rows.has('binding-1')).toBe(false);
      return;
    }
    expect(result).toMatchObject({
      kind: 'created',
      binding: {
        endpoint: sharedDestinationEndpoint,
        allowedPrincipalIds: ['person-1'],
        // A shared destination cannot promise every message; the canonical
        // omitted-field owner already answers that for a shared audience.
        inputMode: 'directMentionsOnly',
        enabled: false,
      },
    });
    expect(collection.rows.get('binding-1')?.value.payload).toMatchObject({
      endpoint: sharedDestinationEndpoint,
      allowedPrincipalIds: ['person-1'],
    });
  });

  it('creates one enabled private-DM Session binding from the authenticated proposal facts', async () => {
    const createHandlers = Reflect.get(management, 'createConversationPairingManagementHandlers');
    expect(createHandlers).toEqual(expect.any(Function));
    if (typeof createHandlers !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const execute = vi.fn(async () => ({
      ok: true,
      projection: 'externalShareableV1' as const,
      sessionId: 'session-1',
      scannedThroughSeq: 12,
      nextCursor: 'cursor-12',
      hasMore: false,
      items: [],
    }));
    const context = pairingManagementContext({ collection, actions: { execute } });
    const manager = createConversationPairingManager({
      generationId: 'generation-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]),
      createId: (kind) => `${kind}-1`,
    });
    const handlers = createHandlers(manager);
    const challenge = await handlers.create({
      connectionId: 'connection-1',
      expectedConnectionRevision: 4,
      pairingRequestId: 'pairing-request-1',
      endpointSelection: directEndpointSelection,
      target,
    }, context);
    if (challenge.kind !== 'created') throw new Error('Expected a created pairing challenge.');
    const proposal = completePreBindingMessage(manager, {
      connectionId: 'connection-1',
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
      endpoint: { kind: 'direct', audience: 'direct', id: 'chat-1', label: 'Alice' },
      actor: { principalId: 'person-1', kind: 'human', isIntegrationSelf: false },
      contentProvenance: 'original',
      command: classifyConversationCommand(`/pair ${challenge.manualToken}`),
    });
    if (proposal.kind !== 'matched') throw new Error('Expected a pairing proposal.');

    await expect(handlers.finalize({
      generationId: challenge.generationId,
      proposalId: proposal.proposalId,
      connectionId: 'connection-1',

      finalizeIdempotencyKey: 'finalize-1',
    }, context)).resolves.toEqual({
      kind: 'created',
      binding: {
        v: 1,
        id: 'binding-1',
        connectionId: 'connection-1',
        endpoint: { kind: 'direct', audience: 'direct', id: 'chat-1', label: 'Alice' },
        target,
        allowedPrincipalIds: ['person-1'],
        allowBotSenders: false,
        inputMode: 'allAllowedMessages',
        inboundDebounceMs: 750,
        linkPreviewPolicy: 'suppress',
        senderFeedback: 'eligibleRefusals',
        authorityEpoch: 1,
        enabled: true,
        deletionState: 'none',
        createdAt: expect.any(Number),
        updatedAt: expect.any(Number),
      },
    });
    expect(collection.rows.get('binding-1')?.value).toMatchObject({
      id: 'binding-1',
      'record-kind': 'binding',
      'connection-id': 'connection-1',
      'binding-id': 'binding-1',
      payload: { target, enabled: true, deletionState: 'none' },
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
    expect(collection.rows.get('projection-frontier:binding-1')?.value).toMatchObject({
      'record-kind': 'projection-frontier',
      'binding-id': 'binding-1',
      payload: {
        targetSessionId: 'session-1',
        transcriptCursor: 'cursor-12',
        lastScannedSeq: 12,
        revision: 1,
      },
    });
  });

  it('treats early Automation verification as feedback only and rechecks before pairing persistence', async () => {
    const createHandlers = Reflect.get(management, 'createConversationPairingManagementHandlers');
    expect(createHandlers).toEqual(expect.any(Function));
    if (typeof createHandlers !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const execute = vi.fn()
      .mockResolvedValueOnce({ kind: 'verified' })
      .mockResolvedValueOnce({ kind: 'notVerified', reason: 'notFound' });
    const context = pairingManagementContext({ collection, actions: { execute } });
    const manager = createConversationPairingManager({
      generationId: 'generation-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]),
      createId: (kind) => `${kind}-1`,
    });
    const handlers = createHandlers(manager);
    const challenge = await handlers.create({
      connectionId: 'connection-1',
      expectedConnectionRevision: 4,
      pairingRequestId: 'pairing-request-1',
      endpointSelection: directEndpointSelection,
      target: automationTarget,
    }, context);
    if (!('manualToken' in challenge)) throw new Error('Expected a verified pairing challenge.');
    const proposal = completePreBindingMessage(manager, {
      connectionId: 'connection-1',
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
      endpoint: { kind: 'direct', audience: 'direct', id: 'chat-1', label: 'Alice' },
      actor: { principalId: 'person-1', kind: 'human', isIntegrationSelf: false },
      contentProvenance: 'original',
      command: classifyConversationCommand(`/pair ${challenge.manualToken}`),
    });
    if (proposal.kind !== 'matched') throw new Error('Expected a pairing proposal.');

    await expect(handlers.finalize({
      generationId: challenge.generationId,
      proposalId: proposal.proposalId,
      connectionId: 'connection-1',

      finalizeIdempotencyKey: 'finalize-1',
    }, context)).resolves.toEqual({ kind: 'notVerified', reason: 'notFound' });

    expect(execute).toHaveBeenNthCalledWith(
      1,
      'automation.conversation.target.verify',
      {
        automationId: 'automation-1',
        // Early pairing feedback runs before the proposal mints a binding id.
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(execute).toHaveBeenNthCalledWith(
      2,
      'automation.conversation.target.verify',
      {
        automationId: 'automation-1',
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(collection.batches).toHaveLength(0);
    expect(collection.rows.has('binding-1')).toBe(false);
  });

  it('rejoins a committed Automation pairing after response loss even when current verification later fails', async () => {
    const createHandlers = Reflect.get(management, 'createConversationPairingManagementHandlers');
    expect(createHandlers).toEqual(expect.any(Function));
    if (typeof createHandlers !== 'function') return;

    const collection = createCollection([connectionRow()]);
    const execute = vi.fn()
      .mockResolvedValueOnce({ kind: 'verified' })
      .mockResolvedValueOnce({ kind: 'verified' })
      .mockResolvedValueOnce({ kind: 'notVerified', reason: 'notFound' });
    const context = pairingManagementContext({ collection, actions: { execute } });
    const manager = createConversationPairingManager({
      generationId: 'generation-1',
      now: () => 1_000,
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]),
      createId: (kind) => `${kind}-1`,
    });
    const handlers = createHandlers(manager);
    const challenge = await handlers.create({
      connectionId: 'connection-1',
      expectedConnectionRevision: 4,
      pairingRequestId: 'pairing-request-1',
      endpointSelection: directEndpointSelection,
      target: automationTarget,
    }, context);
    if (!('manualToken' in challenge)) throw new Error('Expected a verified pairing challenge.');
    const proposal = completePreBindingMessage(manager, {
      connectionId: 'connection-1',
      executionOrigin: getPluginMachineExecutionRouting(pairingConnectionAuthority.transportOrigin),
      endpoint: { kind: 'direct', audience: 'direct', id: 'chat-1', label: 'Alice' },
      actor: { principalId: 'person-1', kind: 'human', isIntegrationSelf: false },
      contentProvenance: 'original',
      command: classifyConversationCommand(`/pair ${challenge.manualToken}`),
    });
    if (proposal.kind !== 'matched') throw new Error('Expected a pairing proposal.');
    const finalizeInput = {
      generationId: challenge.generationId,
      proposalId: proposal.proposalId,
      connectionId: 'connection-1',

      finalizeIdempotencyKey: 'finalize-1',
    } as const;
    collection.loseNextUpdatedBatchResponse();

    await expect(handlers.finalize(finalizeInput, context)).resolves.toEqual({ kind: 'retryableFailure' });
    await expect(handlers.finalize(finalizeInput, context)).resolves.toMatchObject({
      kind: 'rejoined',
      binding: {
        id: 'binding-1',
        target: { kind: 'automation', automationId: 'automation-1' },
      },
    });

    expect(execute).toHaveBeenCalledTimes(3);
    expect(collection.rows.get('binding-1')?.value).toMatchObject({
      payload: {
        target: { kind: 'automation', automationId: 'automation-1' },
      },
    });
  });
});
import { getPluginMachineExecutionRouting } from "@happier-dev/plugin-sdk/actions";
