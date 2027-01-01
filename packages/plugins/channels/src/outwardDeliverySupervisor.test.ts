import { definePlugin, PluginError } from '@happier-dev/plugin-sdk';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ConversationProvidersContributionProtocolV1, SEND_CHANNEL_ANSWER_ACTION_ID, SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { ConversationDeliveryContentV1Schema, ConversationDeliveryInputV1Schema } from '@happier-dev/channels-protocol/v1';
import type { ConversationDeliveryInputV1, ConversationDeliveryResultV1, ConversationEndpointIdentityV1 } from '@happier-dev/channels-protocol/v1';
import type {
  PluginInvocationContext,
  PluginServices,
  TargetedContributionSnapshot,
  TargetedContributionsService,
} from '@happier-dev/plugin-sdk';
import type { TargetedContributionPointRef } from '@happier-dev/plugin-sdk/contributions';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { SessionEvent } from '@happier-dev/plugin-sdk/sessions';
import type { PluginActionInputById, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { HostEventEnvelope, HostEvents } from '@happier-dev/plugin-sdk/events';
import { getPluginMachineExecutionRouting, type PluginMachineExecutionRoutingV1 } from '@happier-dev/plugin-sdk/actions';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/plugin-sdk/collections';
import { describe, expect, it, vi } from 'vitest';

import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_DELIVERIES_INDEX_ID,
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_INDEX_ID,
} from './collections.js';
import {
  createConversationOutwardDeliveryCollectionStore,
  createConversationOutwardDeliveryCollectionScanner,
  readConversationPermissionWaitMediationSource,
  settleConversationOutwardDeliveriesForBindingDeletion,
  settleConversationOutwardDeliveriesForConnectionDeletion,
  type ConversationOutwardDeliveryObligation,
} from './outwardDelivery.js';
import {
  createConversationOutwardDeliverySupervisor,
  runConversationOutwardDeliveryCycle,
} from './outwardDeliverySupervisor.js';
import { deleteConversationBindingForInvocation, finalizeConversationConnectionDeletesForInvocation } from './management.js';
import { deliverConversationAutomationResultForInvocation } from './automationResultDelivery.js';
import { startConversationForInvocation } from './conversationStart.js';
import { isChannelStateJsonRecord } from './accountLocalBindingPolicy.js';
import { resolveConversationDeliveryForInvocation } from './management.js';
import {
  importHmacSha256Key,
  signLengthPrefixedUtf8HmacSha256Base64Url,
  tryDecodeBase64Url,
} from './privateRowIdentity.js';
import {
  createConversationSessionProjectionFrontierRow,
  createConversationSessionProjectionFrontierRowId,
} from './sessionProjection.js';
import { createConversationDiscussionProjectionFrontierRow } from './discussionProjection.js';
import { deriveConversationSessionRotationRowId } from './ingress.js';
import {
  createCurrentConversationConnectionFixture,
  type ConversationConnectionFixtureAuthority,
} from './testkit/currentConnectionFixture.js';
import { createChannelsJourneyFixture } from './testkit/channelsJourney.js';
import { withChannelStateDeleteFinalizationDueAt, withChannelStateSessionIdentity } from './collectionMigrations.js';
import { activate } from './activate.js';
import { PLUGIN_MANIFEST } from './manifest.js';
import { requireChannelsAccountStorage } from './requiredAccountStorage.js';

const endpoint = {
  kind: 'direct' as const,
  audience: 'direct' as const,
  id: 'chat-1',
};

const providerTransportOrigin = {
  serverIdentityId: 'srv_account_one',
  materializationRef: {
    pluginId: 'example.channel.provider',
    machineId: 'machine-1',
    materializationId: 'provider-1',
  },
} as const;

function admittedProviderOperation(role: string) {
  return Object.freeze({
    identity: Object.freeze({
      target: Object.freeze({ pluginId: 'happier.channels' }),
      point: Object.freeze({
        pointId: 'providers',
        protocol: Object.freeze({ id: 'happier.channels/providers', version: 1 }),
      }),
      contributor: Object.freeze({
        pluginId: providerTransportOrigin.materializationRef.pluginId,
        contributionId: 'delivery-test-provider',
        immutableGenerationId: 'delivery-test-generation',
      }),
      role,
    }),
  });
}

const providerDeliveryAction = admittedProviderOperation('messageDeliver');
const providerDeliveryReconcileAction = admittedProviderOperation('deliveryReconcile');

/** The generic host has already admitted this provider contribution. */
function targetedProviderDeliveryContributions(sessionStatus = false): TargetedContributionsService {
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
                pluginId: providerTransportOrigin.materializationRef.pluginId,
                contributionId: 'delivery-test-provider',
                occurrenceId: 'delivery-test-occurrence',
                sourceCustody: { kind: 'managed', immutableGenerationId: 'delivery-test-generation', installSource: 'npm' },
              },
              protocol: { id: 'happier.channels/providers', version: 1 },
              descriptor: { displayName: 'Telegram' },
              operations: {
                messageDeliver: providerDeliveryAction,
                deliveryReconcile: providerDeliveryReconcileAction,
                ...(sessionStatus ? { sessionStatus: admittedProviderOperation('sessionStatus') } : {}),
              },
            }] as unknown as readonly TContribution[],
          };
        },
      });
    },
  });
}

const sessionTarget = {
  kind: 'session' as const,
  sessionId: 'session-1',
  policy: {
    deliveryMode: 'mirrorSession' as const,
    permissionCeiling: 'read-only' as const,
    approvals: { kind: 'off' as const },
    newSession: { kind: 'off' as const },
  },
};

function pendingPermissionRequest(input: Readonly<{
  requestId: string;
  turnId: string;
  createdAtMs: number;
  allowedScopes: readonly ('request' | 'session')[];
}>) {
  return {
    kind: 'permission' as const,
    ...input,
    agentRequestSummary: {
      kind: 'permission' as const,
      toolLabel: 'Bash',
      title: 'Run a command',
      detail: 'Command: git',
    },
  };
}

function emptyPendingPermissionPage() {
  return { requests: [], truncated: false, nextCursor: null } as const;
}

import { MemoryCollection, type StoredRow } from './testkit/memoryCollection.js';
function deliveryConnectionAuthority(input: Readonly<{
  providerConnectionKey: string;
  providerConfig: Readonly<{ account: string }>;
  routingIdentityKey: string;
  integrationPrincipal: Readonly<{ id: string }>;
  authorityEpoch: number;
}>): ConversationConnectionFixtureAuthority {
  return {
    providerPluginId: providerTransportOrigin.materializationRef.pluginId,
    providerContributionSelection: {
      contributionId: 'delivery-test-provider',
    },
    providerSetupInput: { source: 'test' },
    credentialRef: null,
    transportOrigin: providerTransportOrigin,
    providerConnectionKey: input.providerConnectionKey,
    providerConfig: input.providerConfig,
    routingIdentityKey: input.routingIdentityKey,
    integrationPrincipal: input.integrationPrincipal,
    authorityEpoch: input.authorityEpoch,
  };
}

function connectionRow() {
  return createCurrentConversationConnectionFixture({
    connectionId: 'connection-1',
    authority: deliveryConnectionAuthority({
      providerConnectionKey: 'provider-connection-1',
      providerConfig: { account: 'account-1' },
      routingIdentityKey: 'a'.repeat(43),
      integrationPrincipal: { id: 'provider:principal-1' },
      authorityEpoch: 4,
    }),
    transport: { kind: 'checkpointedPull' },
    overlapSafety: 'safe',
    replayContinuity: 'checkpointed',
    outboundTextLimit: { maximum: 4_096, unit: 'unicodeCodePoints' },
  });
}

function bindingRow() {
  return {
    id: 'binding-1',
    'record-kind': 'binding',
    v: 1,
    'connection-id': 'connection-1',
    'binding-id': 'binding-1',
    'session-id': 'session-1',
    'created-at': 0,
    'updated-at': 0,
    payload: {
      authorityEpoch: 7,
      enabled: true,
      deletionState: 'none',
      endpoint,
      target: sessionTarget,
      allowedPrincipalIds: ['principal-1'],
      allowBotSenders: false,
      inputMode: 'allAllowedMessages',
      inboundDebounceMs: 0,
      linkPreviewPolicy: 'suppress',
      senderFeedback: 'off',
    },
  };
}

function approvalBindingRow() {
  const binding = bindingRow();
  return {
    ...binding,
    payload: {
      ...binding.payload,
      target: {
        ...sessionTarget,
        policy: {
          ...sessionTarget.policy,
          approvals: {
            kind: 'enabled' as const,
            maximumScope: 'session' as const,
            principalIds: ['principal-1'],
          },
        },
      },
    },
  };
}

const FINALIZING_CONNECTION_ID = 'connection-finalizing';
const FINALIZING_BINDING_ID = 'binding-finalizing';
const FINALIZING_ROUTING_IDENTITY_KEY = 'a'.repeat(43);
const FINALIZING_CONNECTION_IDENTITY_KEY = 'b'.repeat(43);
const BINDING_DELETE_CONNECTION_ID = 'connection-binding-delete';
const BINDING_DELETE_BINDING_ID = 'binding-binding-delete';

function finalizingConnectionRow() {
  return createCurrentConversationConnectionFixture({
    connectionId: FINALIZING_CONNECTION_ID,
    authority: deliveryConnectionAuthority({
      providerConnectionKey: 'provider-connection-finalizing',
      providerConfig: { account: 'account-finalizing' },
      routingIdentityKey: FINALIZING_ROUTING_IDENTITY_KEY,
      integrationPrincipal: { id: 'provider:principal-finalizing' },
      authorityEpoch: 5,
    }),
    createdAt: 0,
    updatedAt: 0,
    transport: { kind: 'checkpointedPull' },
    overlapSafety: 'safe',
    replayContinuity: 'checkpointed',
    outboundTextLimit: { maximum: 4_096, unit: 'unicodeCodePoints' },
    enabled: false,
    deletionState: 'finalizingDelete',
  });
}

function finalizingBindingRow(bindingId = FINALIZING_BINDING_ID) {
  return {
    id: bindingId,
    'record-kind': 'binding',
    v: 1,
    'connection-id': FINALIZING_CONNECTION_ID,
    'binding-id': bindingId,
    'created-at': 0,
    'updated-at': 0,
    payload: {
      authorityEpoch: 7,
      enabled: true,
      deletionState: 'none',
      endpoint,
      target: sessionTarget,
      allowedPrincipalIds: ['principal-1'],
      allowBotSenders: false,
      inputMode: 'allAllowedMessages',
      inboundDebounceMs: 0,
      linkPreviewPolicy: 'suppress',
      senderFeedback: 'off',
    },
  };
}

function bindingDeleteConnectionRow() {
  return createCurrentConversationConnectionFixture({
    connectionId: BINDING_DELETE_CONNECTION_ID,
    authority: deliveryConnectionAuthority({
      providerConnectionKey: 'provider-connection-binding-delete',
      providerConfig: { account: 'account-binding-delete' },
      routingIdentityKey: 'c'.repeat(43),
      integrationPrincipal: { id: 'provider:principal-binding-delete' },
      authorityEpoch: 4,
    }),
    createdAt: 0,
    updatedAt: 0,
    transport: { kind: 'checkpointedPull' },
    overlapSafety: 'safe',
    replayContinuity: 'checkpointed',
    outboundTextLimit: { maximum: 4_096, unit: 'unicodeCodePoints' },
  });
}

function finalizingBindingDeleteRow() {
  const binding = finalizingBindingRow(BINDING_DELETE_BINDING_ID);
  const value = {
    ...binding,
    'connection-id': BINDING_DELETE_CONNECTION_ID,
    payload: {
      ...binding.payload,
      enabled: false,
      deletionState: 'finalizingDelete',
    },
  };
  return { ...withChannelStateDeleteFinalizationDueAt(value), ...value };
}

function bindingDeleteIngressObligationRow() {
  const observationShell = ingressObservationShell('poll:binding-delete-ingress', 'message-binding-delete');
  return {
    id: 'binding-delete-ingress-obligation',
    'record-kind': 'ingress-obligation',
    v: 1,
    'connection-id': BINDING_DELETE_CONNECTION_ID,
    'binding-id': BINDING_DELETE_BINDING_ID,
    terminal: false,
    attention: false,
    'due-at': 0,
    'created-at': 0,
    'updated-at': 0,
    payload: {
      occurrenceIds: ['poll:binding-delete-ingress'],
      normalizedIngress: { kind: 'fullText', observation: {
        ...observationShell, message: { ...observationShell.message, text: 'Pending ingress evidence.' },
      } },
      observationShell,
      target: null,
      sourceAuthority: {
        connectionAuthorityEpoch: 4,
        bindingRevision: 1,
        bindingAuthorityEpoch: 7,
      },
      lifecycle: { phase: 'ready', attemptCount: 0, dueAt: 0 },
      disposition: null,
      nonAdmission: null,
    },
  };
}

function bindingDeleteOutwardObligation(bindingId: string, deliveryKey: string): ConversationOutwardDeliveryObligation {
  return {
    connectionId: BINDING_DELETE_CONNECTION_ID,
    bindingId,
    routeAuthority: {
      connectionAuthorityEpoch: 4,
      bindingRevision: 1,
      bindingAuthorityEpoch: 7,
    },
    source: {
      kind: 'sessionProjection',
      sessionId: 'session-1',
      semanticItemId: deliveryKey,
    },
    endpoint,
    content: { text: 'unattempted direct-delete body' },
    deliveryKey,

    linkPreviewPolicy: 'suppress',
  };
}

const FINALIZING_INGRESS_CENSUS_ID = 'a'.repeat(43);
// 17 relation pairs plus connection/reservation/census forces a second 32-row page.
const FINALIZING_INGRESS_RELATION_COUNT = 17;

function ingressObservationShell(occurrenceId: string, messageId: string, replyEndpoint: ConversationEndpointIdentityV1 = endpoint) {
  return {
    v: 1 as const, occurrenceId, occurredAt: 0, transport: { kind: 'poll' as const }, endpoint: replyEndpoint,
    actor: { principalId: 'principal-finalizing', kind: 'human' as const, isIntegrationSelf: false },
    message: { id: messageId, revision: '1', addressingEvidence: 'none' as const,
      contentProvenance: 'original' as const, providerTimestamp: 0 },
  };
}

function finalizingIngressCensusRow(bindingIds: readonly string[]) {
  return {
    id: FINALIZING_INGRESS_CENSUS_ID,
    'record-kind': 'ingress-census',
    v: 1,
    'connection-id': FINALIZING_CONNECTION_ID,
    'created-at': 0,
    'updated-at': 0,
    payload: {
      normalizedIngress: {
        kind: 'fullText',
        observation: {
          v: 1,
          occurrenceId: 'poll:finalizing-census',
          occurredAt: 0,
          transport: { kind: 'poll' },
          endpoint,
          actor: {
            principalId: 'principal-finalizing',
            kind: 'human',
            isIntegrationSelf: false,
          },
          message: {
            id: 'message-finalizing-census',
            revision: '1',
            text: 'Retained ingress evidence.',
            addressingEvidence: 'none',
            contentProvenance: 'original',
            providerTimestamp: 0,
          },
        },
      },
      phase: 'prepared',
      connectionAuthorityEpoch: 5,
      matchedBindings: bindingIds.map((bindingId) => ({
        bindingId,
        bindingRevision: 1,
        bindingAuthorityEpoch: 7,
      })),
    },
  };
}

function finalizingIngressObligationRow(input: Readonly<{
  bindingId: string;
  ordinal: number;
  phase: 'blocked' | 'attempting' | 'terminal';
}>) {
  const terminal = input.phase === 'terminal';
  const dueAt = input.phase === 'attempting' ? 10 : null;
  const observationShell = ingressObservationShell(`poll:finalizing:${input.ordinal}`, `message-finalizing:${input.ordinal}`);
  return {
    id: `z${String(input.ordinal).padStart(42, '0')}`,
    'record-kind': 'ingress-obligation',
    v: 1,
    'connection-id': FINALIZING_CONNECTION_ID,
    'binding-id': input.bindingId,
    terminal,
    attention: input.phase === 'blocked',
    ...(dueAt === null ? {} : { 'due-at': dueAt }),
    'created-at': 0,
    'updated-at': 0,
    payload: {
      occurrenceIds: [`poll:finalizing:${input.ordinal}`],
      normalizedIngress: terminal ? null : { kind: 'fullText', observation: {
        ...observationShell, message: { ...observationShell.message, text: 'Retained ingress evidence.' },
      } },
      observationShell,
      target: null,
      sourceAuthority: {
        connectionAuthorityEpoch: 5,
        bindingRevision: 1,
        bindingAuthorityEpoch: 7,
      },
      lifecycle: { phase: input.phase, attemptCount: 1, dueAt },
      disposition: terminal ? 'connectionDeleted' : null,
      nonAdmission: null,
    },
  };
}

async function finalizingReservationRow() {
  const subtle = globalThis.crypto?.subtle;
  const bytes = tryDecodeBase64Url(FINALIZING_CONNECTION_IDENTITY_KEY);
  if (subtle === undefined || bytes === null) throw new Error('Expected test HMAC support.');
  const key = await importHmacSha256Key(subtle, bytes);
  const id = await signLengthPrefixedUtf8HmacSha256Base64Url({
    subtle,
    key,
    parts: [
      'channels:connection-reservation:v1',
      'example.channel.provider',
      'provider-connection-finalizing',
    ],
  });
  return {
    id,
    'record-kind': 'connection-reservation',
    v: 1,
    'connection-id': FINALIZING_CONNECTION_ID,
    'created-at': 0,
    'updated-at': 0,
    payload: {
      providerPluginId: 'example.channel.provider',
      providerConnectionKey: 'provider-connection-finalizing',
      integrationPrincipalId: 'provider:principal-finalizing',
    },
  };
}

function finalizingOutwardObligation(): ConversationOutwardDeliveryObligation {
  return {
    connectionId: FINALIZING_CONNECTION_ID,
    bindingId: FINALIZING_BINDING_ID,
    routeAuthority: {
      connectionAuthorityEpoch: 5,
      bindingRevision: 1,
      bindingAuthorityEpoch: 7,
    },
    source: {
      kind: 'sessionProjection',
      sessionId: 'session-1',
      semanticItemId: 'semantic-finalizing',
    },
    endpoint,
    content: { text: 'unattempted retained body' },
    deliveryKey: 'channels:delivery:v1:finalizing-custody',

    linkPreviewPolicy: 'suppress',
  };
}

function backgroundContext(input: Readonly<{
  state: MemoryCollection;
  deliveries: MemoryCollection;
  execute: ReturnType<typeof vi.fn>;
  executeAdmittedTargetedOperationWithExecutionOrigin: ReturnType<typeof vi.fn>;
  logger?: Pick<PluginInvocationContext['services']['logger'], 'warn'> & Partial<Pick<PluginInvocationContext['services']['logger'], 'info'>>;
  collection?: (definition: Readonly<{ id: string }>) => MemoryCollection | undefined;
  targetedContributions?: TargetedContributionsService;
  reportAutomationReplyDelivered?: (input: Readonly<{ runId: string; handoffId: string }>) => Promise<void>;
  watchSession?: (listener: (event?: SessionEvent) => void, sessionId: string) => { dispose(): void };
  executionRouting?: PluginMachineExecutionRoutingV1 | null;
}>): BackgroundServiceContext {
  input.deliveries.bindSiblingCollection(CHANNEL_STATE_COLLECTION.id, input.state);
  const collections = new Map<string, MemoryCollection>([
    [CHANNEL_STATE_COLLECTION.id, input.state],
    [CHANNEL_DELIVERIES_COLLECTION.id, input.deliveries],
  ]);
  return {
    plugin: { id: 'happier.channels', version: '0.0.0' },
    contribution: {
      id: 'outward-delivery-supervisor',
      qualifiedId: 'happier.channels/backgroundServices/outward-delivery-supervisor',
    },
    surface: 'background',
    invokedAtMs: 1_700_000_000_000,
    signal: new AbortController().signal,
    services: {
      sessions: { get: async (sessionId: string) => ({
        watch: (listener: (event: SessionEvent) => void) => input.watchSession?.((event = {
          kind: 'message', sequence: 1,
          message: { version: 1, messageId: 'changed', sender: 'agent', parts: [{ kind: 'text', text: 'changed' }] },
        }) => listener(event), sessionId) ?? { dispose() {} },
      }) },
      storage: {
        account: {
          collection: input.collection ?? ((definition: Readonly<{ id: string }>) => collections.get(definition.id)),
        },
      },
      actions: {
        getCurrentExecutionRouting: async () => input.executionRouting === undefined
          ? { ...getPluginMachineExecutionRouting(providerTransportOrigin), pluginId: 'happier.channels' }
          : input.executionRouting,
        execute: input.execute,
        executeAdmittedTargetedOperationWithExecutionOrigin: input.executeAdmittedTargetedOperationWithExecutionOrigin,
      },
      targetedContributions: input.targetedContributions ?? targetedProviderDeliveryContributions(),
      reportAutomationReplyDelivered: input.reportAutomationReplyDelivered,
      logger: { info: vi.fn(), ...input.logger, warn: input.logger?.warn ?? vi.fn() },
    } as unknown as PluginInvocationContext['services'],
  };
}

async function seedProjectionState(state: MemoryCollection): Promise<void> {
  await state.put(connectionRow(), { expectedRevision: 'absent' });
  await state.put(bindingRow(), { expectedRevision: 'absent' });
  await state.put(createConversationSessionProjectionFrontierRow({
    bindingId: 'binding-1',
    targetSessionId: 'session-1',
    transcriptCursor: null,
    lastScannedSeq: 0,
    revision: 1,
    now: 0,
  }), { expectedRevision: 'absent' });
}

async function seedDiscussionProjectionState(state: MemoryCollection): Promise<void> {
  await state.put(connectionRow(), { expectedRevision: 'absent' });
  const binding = bindingRow();
  const { 'session-id': _sessionId, ...row } = binding;
  await state.put({ ...row, payload: { ...binding.payload, target: {
    kind: 'discussion', discussionId: 'discussion-1', policy: { deliveryMode: 'repliesOnly' },
  } } }, { expectedRevision: 'absent' });
  await state.put(createConversationDiscussionProjectionFrontierRow({ bindingId: 'binding-1',
    targetDiscussionId: 'discussion-1', lastScannedSeq: 1, now: 0 }), { expectedRevision: 'absent' });
  const obligationId = 'a'.repeat(43);
  await state.put({ id: obligationId, 'record-kind': 'ingress-obligation', v: 1,
    'created-at': 0, 'updated-at': 0, attention: false,
    'connection-id': 'connection-1', 'binding-id': 'binding-1', terminal: true,
    payload: { occurrenceIds: ['discussion-origin'], normalizedIngress: null, eventCandidate: null,
      observationShell: { v: 1, occurrenceId: 'discussion-origin', occurredAt: 0, transport: { kind: 'poll' }, endpoint,
        actor: { principalId: 'principal-1', kind: 'human', isIntegrationSelf: false },
        message: { id: 'external-message-1', providerTimestamp: 0, addressingEvidence: 'none', contentProvenance: 'original' } },
      target: { kind: 'discussion', discussionId: 'discussion-1', localId: `channels:9:binding-1:${obligationId}`, providerPluginId: 'example.channel.provider' },
      sourceAuthority: { connectionAuthorityEpoch: 4 }, lifecycle: { phase: 'terminal', attemptCount: 1, dueAt: null },
      disposition: 'admitted', nonAdmission: null } }, { expectedRevision: 'absent' });

}

type DiscussionMessage = PluginActionResultById['discussion.read']['messages'][number];
function discussionMessage(id: string, seq: number, text: string, options: Readonly<{
  localId?: string; replyTo?: string;
}> = {}): DiscussionMessage {
  return { id, discussionId: 'discussion-1', seq, localId: options.localId ?? null,
    authorAccountId: 'human-1', accountActor: null, producerV1: null, mentionedAccountIds: [], createdAt: seq,
    messageRef: { kind: 'discussion', discussion: { serverId: 'srv_account_one', discussionId: 'discussion-1' }, messageId: id },
    content: { v: 1, parts: [{ t: 'text', text }] },
    ...(options.replyTo === undefined ? {} : { replyTarget: { kind: 'message', messageId: options.replyTo } }),
  };
}

async function seedFinalizingIngressRelations(input: Readonly<{
  state: MemoryCollection;
  finalObligationPhase: 'blocked' | 'attempting' | 'terminal';
}>): Promise<Readonly<{
  bindingIds: readonly string[];
  finalObligationId: string;
  reservationId: string;
}>> {
  const bindingIds = Array.from(
    { length: FINALIZING_INGRESS_RELATION_COUNT },
    (_unused, ordinal) => `binding-finalizing-${String(ordinal).padStart(2, '0')}`,
  );
  const reservation = await finalizingReservationRow();
  await input.state.put({
    id: 'connection-identity-key',
    'record-kind': 'connection-identity-key',
    v: 1,
    'created-at': 0,
    'updated-at': 0,
    payload: { connectionIdentityKey: FINALIZING_CONNECTION_IDENTITY_KEY },
  }, { expectedRevision: 'absent' });
  await input.state.put(finalizingConnectionRow(), { expectedRevision: 'absent' });
  await input.state.put(reservation, { expectedRevision: 'absent' });
  await input.state.put(finalizingIngressCensusRow(bindingIds), { expectedRevision: 'absent' });
  let finalObligationId = '';
  for (const [ordinal, bindingId] of bindingIds.entries()) {
    await input.state.put(finalizingBindingRow(bindingId), { expectedRevision: 'absent' });
    const obligation = finalizingIngressObligationRow({
      bindingId,
      ordinal,
      phase: ordinal === bindingIds.length - 1 ? input.finalObligationPhase : 'terminal',
    });
    if (ordinal === bindingIds.length - 1) finalObligationId = obligation.id;
    await input.state.put(obligation, {
      expectedRevision: 'absent',
    });
  }
  return { bindingIds, finalObligationId, reservationId: reservation.id };
}

function outwardObligation(): Extract<ConversationOutwardDeliveryObligation, Readonly<{ bindingId: string }>> {
  return {
    connectionId: 'connection-1',
    bindingId: 'binding-1',
    routeAuthority: {
      connectionAuthorityEpoch: 4,
      bindingRevision: 1,
      bindingAuthorityEpoch: 7,
    },
    source: {
      kind: 'sessionProjection',
      sessionId: 'session-1',
      semanticItemId: 'semantic-stale',
    },
    endpoint,
    content: { text: 'retained body' },
    deliveryKey: 'channels:delivery:v1:stale-custody',

    linkPreviewPolicy: 'suppress',
  };
}

function heldAutomationOutwardObligation(): ConversationOutwardDeliveryObligation {
  return {
    ...outwardObligation(),
    source: {
      kind: 'automationResult',
      automationRunId: 'run-1',
      resultId: 'handoff-1',
      automationId: 'automation-1',
      resultDelivery: 'finalResult',
    },
  };
}

function retireableControlOutwardObligation(controlId: string): ConversationOutwardDeliveryObligation {
  return {
    ...outwardObligation(),
    source: { kind: 'controlResponse', controlId, controlKind: 'recovery' },
    deliveryKey: `channels:control-response:v1:${controlId}`,
  };
}

function permissionWaitOutwardObligation(): ConversationOutwardDeliveryObligation {
  return {
    ...outwardObligation(),
    source: {
      kind: 'permissionWait',
      sessionId: 'session-1',
      turnId: 'turn-1',
      requestId: 'permission-request-1',
    },
    content: { text: 'This Session is waiting for an approval in Happier. '
      + 'Reply /allow permission-request-1 or /deny permission-request-1.' },
    deliveryKey: 'channels:permission-wait:v1:turn-1:permission-request-1',
  };
}

describe('Channels outward-delivery supervisor', () => {
  it('holds automatic Session text only for ask-first bindings', async () => {
    const runScenario = async (replyMode?: 'ask_first') => {
      const state = new MemoryCollection();
      const deliveries = new MemoryCollection();
      await seedProjectionState(state);
      if (replyMode !== undefined) {
        const binding = bindingRow();
        await state.put({ ...binding, payload: { ...binding.payload,
          target: { ...sessionTarget, policy: { ...sessionTarget.policy, replyMode } },
        } }, { expectedRevision: 1 });
      }
      const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
        ? emptyPendingPermissionPage()
        : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
          scannedThroughSeq: 2, nextCursor: '2', hasMore: false, items: [
            { kind: 'userText', sessionId: 'session-1', seq: 1, itemId: 'session-action', localId: 'session-action-local',
              text: 'Automation wrote into the Session', origin: { v: 1, producer: 'sessionAction', actor: 'owner' } },
            { kind: 'userText', sessionId: 'session-1', seq: 2, itemId: 'happier-app', localId: 'happier-app-local',
              text: 'A person typed this', origin: { v: 1, producer: 'happierApp', actor: 'owner' } },
          ] });
      const effects: ConversationDeliveryInputV1[] = [];
      const deliver = vi.fn(async (_operation: unknown, input: ConversationDeliveryInputV1) => {
        effects.push(ConversationDeliveryInputV1Schema.parse(input));
        return { result: { kind: 'delivered', providerMessageIds: ['sent'] }, executionOrigin: providerTransportOrigin };
      });
      await runConversationOutwardDeliveryCycle({
        context: backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver }),
        now: () => 100,
      });
      return { effects, deliver };
    };
    const askFirst = await runScenario('ask_first');
    expect(askFirst.deliver).toHaveBeenCalledTimes(1);
    expect(askFirst.effects.map(effect => effect.content.text)).toEqual(['A person typed this']);
    const automatic = await runScenario();
    expect(automatic.deliver).toHaveBeenCalledTimes(2);
    expect(automatic.effects.map(effect => effect.content.text)).toEqual([
      'Automation wrote into the Session', 'A person typed this',
    ]);
  });

  it.each([
    { kind: 'after a person reviewed it', sentence: undefined },
    { kind: 'under the Session’s Allow', sentence: 'Answers about delivery can go out without asking.' },
  ])('sends only the final Session answer once $kind and refuses a changed binding', async ({ sentence }) => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const binding = bindingRow();
    const namedEndpoint = { ...endpoint, label: 'Customer conversation' };
    await state.put({ ...binding, payload: { ...binding.payload, endpoint: namedEndpoint,
      target: { ...sessionTarget, policy: { ...sessionTarget.policy, replyMode: 'ask_first' as const } },
    } }, { expectedRevision: 1 });
    const connection = connectionRow();
    await state.put({ ...connection, payload: { ...connection.payload,
      integrationPrincipal: { ...connection.payload.integrationPrincipal, label: 'Support sending account' },
    } }, { expectedRevision: 1 });
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage() : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 0, nextCursor: '0', hasMore: false, items: [] });
    const effects: ConversationDeliveryInputV1[] = [];
    const deliver = vi.fn(async (_operation: unknown, input: ConversationDeliveryInputV1) => {
      effects.push(ConversationDeliveryInputV1Schema.parse(input));
      return { result: { kind: 'delivered', providerMessageIds: ['sent-answer'] },
        executionOrigin: providerTransportOrigin };
    });
    const options = { state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver };
    const background = backgroundContext(options);
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate }, services: background.services });
    try {
      const run = kit.registration('actions', SEND_CHANNEL_ANSWER_ACTION_ID);
      expect(run).toBeDefined();
      if (!run) throw new Error('Expected the registered Session answer Action');
      const { prepareSessionAnswerForInvocation } = await import('./sessionAnswer.js');
      const context = { ...background, contribution: { id: SEND_CHANNEL_ANSWER_ACTION_ID, qualifiedId: SEND_CHANNEL_ANSWER_ACTION_REF },
        surface: 'agent', agentCaller: true, requesterAccount: { accountId: 'requester', displayName: 'Nora' },
        session: { id: 'session-1' }, requesterSessionId: 'session-1',
        invocationId: 'retained-approval-1' } satisfies PluginInvocationContext;
      const draft = { text: 'Original draft' };
      await expect(prepareSessionAnswerForInvocation({ ...draft, destination: 'elsewhere' }, context)).rejects.toThrow();
      await expect(prepareSessionAnswerForInvocation({ ...draft, files: [] }, context)).rejects.toThrow();
      const prepared = await prepareSessionAnswerForInvocation(draft, context);
      expect(prepared.preview).toEqual({ from: { accountName: 'Support sending account', ownerName: 'Nora' },
        to: { conversationName: 'Customer conversation' }, question: null, channel: 'example.channel.provider', text: draft.text });
      const approved = { ...context, actionPreparation: prepared.retained, sessionAnswerConsentSentence: sentence };
      const answer = { text: 'Edited answer' };

      const accepted = await run(answer, approved);
      expect(accepted).toMatchObject({ kind: 'accepted' });
      if (sentence === undefined) expect(accepted).not.toHaveProperty('answer.consentSentence');
      else expect(accepted).toMatchObject({ answer: { consentSentence: sentence } });
      expect(await run(answer, approved)).toEqual(accepted);
      expect(deliveries.rows.size).toBe(1);
      expect(effects).toHaveLength(0);

      await runConversationOutwardDeliveryCycle({ context: background, now: () => Date.now() });
      expect(await run(answer, { ...approved, signal: new AbortController().signal })).toEqual(accepted);

      await state.put({ ...binding, payload: { ...binding.payload, endpoint: { ...endpoint, id: 'other-chat' } } },
        { expectedRevision: 2 });
      await expect(run(answer, { ...approved, invocationId: 'another-pending-approval' }))
        .rejects.toMatchObject({ code: 'channels_session_answer_binding_changed' });
      await runConversationOutwardDeliveryCycle({ context: backgroundContext(options), now: () => Date.now() });
      expect(deliveries.rows.size).toBe(1);
      expect(effects).toHaveLength(1);
      expect(effects[0]).toMatchObject({ endpoint, content: { text: 'Edited answer' } });
    } finally {
      await kit.dispose();
    }
  });

  it('uses the channel name when the sending account has neither a label nor an id', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const connection = connectionRow();
    const { integrationPrincipal: _principal, ...payload } = connection.payload;
    await state.put({ ...connection, payload }, { expectedRevision: 1 });
    const background = backgroundContext({ state, deliveries, execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() });
    const { prepareSessionAnswerForInvocation } = await import('./sessionAnswer.js');
    const context = { ...background, surface: 'agent', requesterSessionId: 'session-1',
      requesterAccount: { accountId: 'requester', displayName: 'Nora' }, session: { id: 'session-1' } } satisfies PluginInvocationContext;
    await expect(prepareSessionAnswerForInvocation({ text: 'Reply' }, context)).resolves.toMatchObject({
      preview: { from: { accountName: 'Telegram', ownerName: 'Nora' } },
    });
  });

  it('requires an authenticated calling Session before preparing an answer to a binding', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const background = backgroundContext({ state, deliveries, execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() });
    const { prepareSessionAnswerForInvocation } = await import('./sessionAnswer.js');
    const context = { ...background, surface: 'agent', agentCaller: true,
      requesterAccount: { accountId: 'requester' }, session: { id: 'session-1' } } satisfies PluginInvocationContext;
    const answer = { text: 'Cannot send', bindingId: 'binding-1' };
    await expect(prepareSessionAnswerForInvocation(answer, context))
      .rejects.toMatchObject({ code: 'channels_session_answer_binding_unavailable' });
    await expect(prepareSessionAnswerForInvocation(answer, { ...context, requesterSessionId: 'another-session' }))
      .rejects.toMatchObject({ code: 'channels_session_answer_binding_unavailable' });
    await expect(prepareSessionAnswerForInvocation(answer, { ...context, session: { id: 'another-session' }, requesterSessionId: 'another-session' }))
      .rejects.toMatchObject({ code: 'channels_session_answer_binding_unavailable' });
    expect(deliveries.rows.size).toBe(0);
  });

  it('suppresses waiting text, a kept start result, and later final replies at custody across restart', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const deliver = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['sent'] }, executionOrigin: providerTransportOrigin,
    }));
    const published = [
      { kind: 'assistantText', sessionId: 'session-1', seq: 1, itemId: 'kept-start-result', turnId: 'first-turn',
        final: 'completed', text: 'First result of the kept Bot start', consumedInputs: [] },
      { kind: 'assistantText', sessionId: 'session-1', seq: 2, itemId: 'fresh-answer', turnId: 'fresh-turn',
        final: 'completed', text: 'New unapproved body', consumedInputs: [] },
    ];
    const execute = vi.fn(async (action: string, input: { cursor?: string }) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage()
      : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 2, nextCursor: '2', hasMore: false,
        items: published.filter(item => item.seq > Number(input.cursor ?? 0)) },
    );
    const options = { state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver };
    const previousContext = backgroundContext(options);
    const account = requireChannelsAccountStorage(previousContext);
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: account.collection(CHANNEL_STATE_COLLECTION),
      deliveriesCollection: account.collection(CHANNEL_DELIVERIES_COLLECTION),
      signal: previousContext.signal,
    });
    const waiting = await store.ensure(outwardObligation());
    if (waiting.kind !== 'created') throw new Error('Expected waiting assistant reply custody');

    const binding = bindingRow();
    await state.put({ ...binding, payload: { ...binding.payload,
      target: { ...sessionTarget, policy: { ...sessionTarget.policy, replyMode: 'ask_first' as const } },
    } }, { expectedRevision: 1 });
    await runConversationOutwardDeliveryCycle({ context: backgroundContext(options), now: () => Date.now() });

    expect(deliver).not.toHaveBeenCalled();
    expect(deliveries.rows.get(waiting.record.custodyId)?.value.payload)
      .toMatchObject({ state: 'notSent', reason: 'policySuppressed' });
    expect([...deliveries.rows.values()].map(({ value }) => value.payload))
      .toEqual(expect.arrayContaining(published.map(item => expect.objectContaining({
        state: 'notSent', reason: 'policySuppressed', source: expect.objectContaining({ semanticItemId: item.itemId }),
      }))));
    expect([...state.rows.values()].find((row) => row.value['record-kind'] === 'projection-frontier')?.value.payload)
      .toMatchObject({ lastScannedSeq: 2 });

    await state.put(binding, { expectedRevision: 2 });
    await runConversationOutwardDeliveryCycle({ context: backgroundContext(options), now: () => Date.now() });
    expect(deliver).not.toHaveBeenCalled();
    expect(deliveries.rows.size).toBe(3);
  });

  it('only drives computer-owned custody after restarting with retained encrypted deliveries', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never, deliveriesCollection: deliveries as never,
      signal: new AbortController().signal, now: () => 1,
    });
    const retained: StoredRow[] = [];
    for (const phase of ['ready', 'attempting', 'retryDue'] as const) {
      const { bindingId: _bindingId, ...bound } = outwardObligation();
      const foreign = await store.ensure({
        ...bound,
        routeAuthority: { connectionAuthorityEpoch: 4 },
        source: { kind: 'automationResult', resultDelivery: 'finalResult', automationId: 'schedule', automationRunId: phase, resultId: phase },
        deliveryKey: phase,
      });
      if (foreign.kind !== 'created') throw new Error('Expected retained Home custody');
      if (phase !== 'ready') {
        expect(await store.compareAndSwap({
          custodyId: foreign.record.custodyId, expectedRevision: foreign.record.revision,
          custody: {
            ...foreign.record.custody, state: phase, attemptCount: 1,
            ...(phase === 'attempting' ? { attemptId: 'original' } : { retryNotBefore: 80_000 }),
          },
        })).toMatchObject({ kind: 'updated' });
      }
      const row = deliveries.rows.get(foreign.record.custodyId)!;
      const marked = { ...row, keyCopyNotAccountMade: true };
      deliveries.rows.set(foreign.record.custodyId, marked);
      retained.push(deliveries.rows.get(foreign.record.custodyId)!);
    }

    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage() : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 0, nextCursor: '0', hasMore: false, items: [] });
    const deliver = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['account-send'] },
      executionOrigin: providerTransportOrigin,
    }));
    const options = { state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver };
    const cycle = await runConversationOutwardDeliveryCycle({ context: backgroundContext(options), now: () => 40_000 });
    expect(deliver).not.toHaveBeenCalled();
    expect(cycle.hasPendingRetainedDeliveries).toBeUndefined();
    expect(cycle.nextWakeAt).toBeUndefined();

    const own = await store.ensure(outwardObligation());
    if (own.kind !== 'created') throw new Error('Expected retained computer custody');
    await runConversationOutwardDeliveryCycle({ context: backgroundContext(options), now: () => 90_000 });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(await deliveries.get(own.record.custodyId)).toMatchObject({ value: { payload: { state: 'delivered' } } });
    for (const row of retained) expect(deliveries.rows.get(row.rowId)).toEqual(row);
  });

  it.each([false, true, undefined])('gates empty-turn continuation on exact tool evidence (%s)', async toolsRan => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const threadEndpoint = { kind: 'thread', audience: 'shared', id: 'thread-1', parentId: endpoint.id } as const;
    const retained = finalizingIngressObligationRow({ bindingId: 'binding-1', ordinal: 1, phase: 'terminal' });
    await state.put({ ...retained, 'connection-id': 'connection-1', payload: { ...retained.payload,
      normalizedIngress: null, observationShell: ingressObservationShell('poll:finalizing:1', 'M1', threadEndpoint),
      sourceAuthority: { ...retained.payload.sourceAuthority, connectionAuthorityEpoch: 4 },
      disposition: 'admitted', sessionInput: { sessionId: 'session-1', localId: 'L1', projectedReplySeq: null },
    } }, { expectedRevision: 'absent' });
    const execute = vi.fn(async (action: string, args: { cursor?: string }) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (args.cursor === '1' && toolsRan === false) {
        return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 2,
          nextCursor: '2', hasMore: false, items: [{
            kind: 'userText', sessionId: 'session-1', seq: 2, itemId: 'user-2', localId: 'retry-input', text: 'Continuation',
            origin: { v: 1, producer: 'pluginSession', actor: 'collaborator', sourceAuthority: {
              mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-1', sourceRevisionOrEpoch: '4:7',
            } }, completedWithoutReply: { turnId: 'retry-turn', toolsRan: false },
          }] };
      }
      return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 1,
        nextCursor: '1', hasMore: false, items: args.cursor === '1' ? [] : [{
          kind: 'userText', sessionId: 'session-1', seq: 1, itemId: 'user-1', localId: 'L1', text: 'Original question',
          origin: { v: 1, producer: 'pluginSession', actor: 'collaborator',
            sourceAuthority: { mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-1', sourceRevisionOrEpoch: '4:7' } },
          ...(toolsRan === undefined ? {} : { completedWithoutReply: { turnId: 'empty-turn', toolsRan } }),
        }] };
    });
    const send = vi.fn(async (_request: unknown) => ({ status: 'accepted', localId: 'retry-input' }));
    const base = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() });
    const context = { ...base, services: { ...base.services,
      sessions: { get: async () => ({ send }) } as unknown as PluginServices['sessions'],
    } };
    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    await runConversationOutwardDeliveryCycle({ context, now: () => 101 });
    if (toolsRan === false) {
      expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        idempotencyKey: expect.any(String),
        source: expect.objectContaining({ requestedPermissionCeiling: 'read-only', remoteApprovalMaxScope: 'off',
          recovery: { kind: 'emptyReply', turnId: 'empty-turn', originalLocalId: 'L1' } }),
      }), expect.anything());
      const aliased = [...state.rows.values()].find(row => row.rowId === retained.id);
      expect(aliased?.value.payload).toMatchObject({ sessionInput: { localId: 'L1', emptyReplyLocalId: 'retry-input' } });
    } else {
      expect(send).not.toHaveBeenCalled();
    }
  });

  it('composes accepted input, long work, approval wait, completion, failure-idle and stop into content-free native status', async () => {
    vi.useFakeTimers();
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    let changed: (event?: SessionEvent) => void = () => {};
    let permission = false;
    let fastReply = false;
    let finishFastReply = () => {};
    const fastReplyFinished = new Promise<void>(resolve => { finishFastReply = resolve; });
    const inputOrigin = { v: 1, producer: 'pluginSession', actor: 'collaborator', sourceAuthority: {
      mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-1',
    } } as const;
    const statuses: Array<{ status: string; providerMessageId?: string }> = [];
    const logger = { warn: vi.fn() };
    const execute = vi.fn(async (action: string, request: { cursor?: string }) => {
      if (action === 'session.permission.remote.pending.list') return {
        requests: permission ? [pendingPermissionRequest({ requestId: 'request', turnId: 'turn', createdAtMs: 1, allowedScopes: ['request'] })] : [],
        truncated: false, nextCursor: null,
      };
      if (fastReply) return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 3,
        nextCursor: '3', hasMore: false, items: request.cursor === '3' ? [] : [
          { kind: 'userText', sessionId: 'session-1', seq: 2, itemId: 'fast-input', localId: 'fast-input', text: 'PRIVATE /secret/path', origin: inputOrigin },
          { kind: 'assistantText', sessionId: 'session-1', seq: 3, itemId: 'fast-reply', turnId: 'fast-turn',
            final: 'completed', text: 'PRIVATE answer', consumedInputs: [{ localId: 'fast-input', origin: inputOrigin }] },
        ] };
      return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 1,
        nextCursor: '1', hasMore: false, items: request.cursor === '1' ? [] : [{
          kind: 'userText', sessionId: 'session-1', seq: 1, itemId: 'accepted', localId: 'input', text: 'PRIVATE /secret/path',
          origin: inputOrigin,
        }] };
    });
    const native = vi.fn(async (operation: { identity: { role: string } }, request: { status?: string; providerMessageId?: string }) => {
      if (operation.identity.role === 'sessionStatus' && request.status) statuses.push({ status: request.status,
        ...(request.providerMessageId === undefined ? {} : { providerMessageId: request.providerMessageId }) });
      if (fastReply && request.status === 'idle') finishFastReply();
      return { result: { kind: 'delivered', providerMessageIds: ['status-message'] }, executionOrigin: providerTransportOrigin };
    });
    const context = { ...backgroundContext({ state, deliveries, execute, logger,
      executeAdmittedTargetedOperationWithExecutionOrigin: native,
      targetedContributions: targetedProviderDeliveryContributions(true),
      watchSession: listener => { changed = listener; return { dispose() {} }; },
    }), signal: generation.signal };
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run(context);
    const activity = async (status: 'active' | 'idle' | 'stopped') => {
      changed({ kind: 'activity', sequence: 1, activity: { state: status, observedAtMs: Date.now() } });
      await vi.advanceTimersByTimeAsync(0);
    };
    try {
      await vi.advanceTimersByTimeAsync(0);
      await activity('idle');
      expect(statuses.map(item => item.status)).toEqual(['received']);
      await activity('active');
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(statuses.map(item => item.status)).toEqual(['received', 'working']);
      permission = true; changed(); await vi.advanceTimersByTimeAsync(0);
      expect(statuses.at(-1)?.status).toBe('waitingForApproval');
      permission = false; changed(); await vi.advanceTimersByTimeAsync(0);
      await activity('idle');
      await activity('active'); await activity('idle');
      await activity('active'); await activity('stopped');
      expect(statuses.map(item => item.status)).toEqual(['received', 'working', 'waitingForApproval',
        'working', 'idle', 'working', 'idle', 'working', 'idle']);
      fastReply = true; changed(); await vi.advanceTimersByTimeAsync(0);
      await fastReplyFinished;
      expect(statuses.slice(-2).map(item => item.status), JSON.stringify(logger.warn.mock.calls)).toEqual(['received', 'idle']);
      expect(statuses.slice(1).every(item => item.providerMessageId === 'status-message')).toBe(true);
      const statusRequests = native.mock.calls.filter(([operation]) => operation.identity.role === 'sessionStatus').map(([, request]) => request);
      expect(JSON.stringify(statusRequests)).not.toContain('PRIVATE');
      expect(JSON.stringify(statusRequests)).not.toContain('/secret/path');
    } finally {
      generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers();
    }
  });
  it.each(['channel-state', 'channel-deliveries'] as const)(
    'settles collection_update_required for %s without later reads, writes or warning loops', async collectionId => {
      vi.useFakeTimers();
      const generation = new AbortController();
      const state = new MemoryCollection();
      const deliveries = new MemoryCollection();
      await seedProjectionState(state);
      const blocked = collectionId === 'channel-state' ? state : deliveries;
      const reads = vi.spyOn(blocked, 'query').mockRejectedValue(new PluginError({
        code: 'collection_update_required', retryable: false, message: 'private transport detail',
      }));
      const otherReads = vi.spyOn(collectionId === 'channel-state' ? deliveries : state, 'query');
      const writes = [vi.spyOn(state, 'put'), vi.spyOn(state, 'batch'),
        vi.spyOn(deliveries, 'put'), vi.spyOn(deliveries, 'batch')];
      const logger = { warn: vi.fn() };
      const execute = vi.fn(async () => emptyPendingPermissionPage());
      const supervisor = createConversationOutwardDeliverySupervisor();
      const context = { ...backgroundContext({ state, deliveries, logger, execute,
        executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() }), signal: generation.signal };
      const running = supervisor.run(context);
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(reads).toHaveBeenCalledTimes(1);
        const initialOtherReads = otherReads.mock.calls.length;
        for (let pass = 0; pass < 100; pass += 1) {
          state.resetObservation(); deliveries.resetObservation();
          await vi.advanceTimersByTimeAsync(1_000);
        }
        expect(reads).toHaveBeenCalledTimes(1);
        expect(otherReads).toHaveBeenCalledTimes(initialOtherReads);
        for (const write of writes) expect(write).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(logger.warn.mock.calls).toEqual([['[Channels] Account Collection requires an update', {
          kind: 'updateRequired', code: 'collection_update_required', collectionId,
          retryable: false, recovery: 'updateHappierOnThisMachine',
        }]]);
        await running;
        await supervisor.run(context);
        expect(reads).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledTimes(1);
      } finally {
        generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers();
      }
    },
  );

  it('leaves a final unclaimed when the connection moves during the transcript read', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const read = vi.spyOn(state, 'get');
    let bindingReadsBeforeTranscript = 0;
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      bindingReadsBeforeTranscript = read.mock.calls.filter(([id]) => id === 'binding-1').length;
      const connection = connectionRow();
      await state.put({ ...connection, payload: { ...connection.payload, authorityEpoch: 5,
        transportOrigin: { serverIdentityId: providerTransportOrigin.serverIdentityId, machineId: 'replacement-machine' },
      } }, { expectedRevision: 1 });
      return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 1, nextCursor: '1', hasMore: false,
        items: [{ kind: 'assistantText', sessionId: 'session-1', seq: 1, itemId: 'moving-final', turnId: 'moving-turn',
          final: 'completed', text: 'Final after transfer', consumedInputs: [] }] };
    });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: ['wrong-runtime'] }, executionOrigin: providerTransportOrigin }));
    await runConversationOutwardDeliveryCycle({ context: backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver }), now: () => 100 });
    // Full discovery passes the queried binding row to permission mediation and transcript admission without an extra state.get.
    expect(bindingReadsBeforeTranscript).toBe(0);
    expect(deliveries.rows.size).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
    expect(state.rows.get(createConversationSessionProjectionFrontierRowId('binding-1'))?.value.payload).toMatchObject({ lastScannedSeq: 0 });
  });
  it.each(['relink', 'presentation edit'] as const)('admits a captured Session page only from its original frontier after %s during the transcript read', async change => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    let changed = false;
    const execute = vi.fn(async (action: string, input: unknown) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (!changed) {
        changed = true;
        if (change === 'relink') {
          await deleteConversationBindingForInvocation({ bindingId: 'binding-1', expectedRevision: 1 }, context as never);
          await finalizeConversationConnectionDeletesForInvocation(context);
          const binding = state.rows.get('binding-1');
          const frontierId = createConversationSessionProjectionFrontierRowId('binding-1');
          const frontier = state.rows.get(frontierId);
          if (binding?.deleted !== true || frontier?.deleted !== true) throw new Error('Expected finalized binding artifacts.');
          // Data retains both tombstone revisions when the same binding is reattached.
          await state.batch([
            { kind: 'put', expectedRevision: binding.revision, value: {
              ...bindingRow(), payload: { ...bindingRow().payload, authorityEpoch: 1 },
            } },
            { kind: 'put', expectedRevision: frontier.revision, value: createConversationSessionProjectionFrontierRow({
              bindingId: 'binding-1', targetSessionId: 'session-1', transcriptCursor: '1', lastScannedSeq: 1, revision: 1, now: 100,
            }) },
          ]);
        } else {
          await state.put({ ...bindingRow(), payload: { ...bindingRow().payload, linkPreviewPolicy: 'providerDefault' } }, { expectedRevision: 1 });
        }
      }
      const caughtUp = isChannelStateJsonRecord(input) && input.cursor === '1';
      return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 1, nextCursor: '1', hasMore: false,
        items: caughtUp ? [] : [{ kind: 'assistantText', sessionId: 'session-1', seq: 1, itemId: 'captured-before-change', turnId: 'turn-1',
          final: 'completed', text: 'Captured before binding change', consumedInputs: [] }] };
    });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: ['captured-page'] }, executionOrigin: providerTransportOrigin }));
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    expect(deliver).toHaveBeenCalledTimes(change === 'relink' ? 0 : 1);
    expect(deliveries.rows.size).toBe(change === 'relink' ? 0 : 1);
    // A harmless edit may lose the progress CAS; its next wake rejoins custody
    // and advances the preserved frontier without another provider delivery.
    await runConversationOutwardDeliveryCycle({ context, now: () => 101 });
    expect(deliver).toHaveBeenCalledTimes(change === 'relink' ? 0 : 1);
    expect(state.rows.get(createConversationSessionProjectionFrontierRowId('binding-1'))?.value.payload).toMatchObject({ lastScannedSeq: 1 });
  });

  it('refuses foreign manual resolution and terminal retention without mutating custody', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: new AbortController().signal, now: () => 1 });
    const created = await store.ensure(outwardObligation());
    if (created.kind !== 'created') throw new Error('Expected custody');
    const unknown = await store.compareAndSwap({ custodyId: created.record.custodyId, expectedRevision: created.record.revision,
      custody: { state: 'outcomeUnknown', attemptCount: 1, providerMessageIds: [] } });
    if (unknown.kind !== 'updated') throw new Error('Expected ambiguous custody');
    const foreign = backgroundContext({ state, deliveries, execute: vi.fn(), executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
      executionRouting: { ...getPluginMachineExecutionRouting(providerTransportOrigin), pluginId: 'happier.channels', machineId: 'foreign-machine' } });
    const request = { custodyId: unknown.record.custodyId, expectedRevision: unknown.record.revision, resolution: 'discarded' };
    const before = structuredClone([...deliveries.rows]);
    await expect(resolveConversationDeliveryForInvocation(request, foreign)).rejects.toMatchObject({ code: 'channels_delivery_resolve_unavailable' });
    expect([...deliveries.rows]).toEqual(before);
    const placed = backgroundContext({ state, deliveries, execute: vi.fn(), executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() });
    await expect(resolveConversationDeliveryForInvocation(request, placed)).resolves.toMatchObject({ kind: 'resolved' });
    const sibling = await store.ensure(retireableControlOutwardObligation('same-connection-retention'));
    if (sibling.kind !== 'created') throw new Error('Expected sibling custody');
    await store.compareAndSwap({ custodyId: sibling.record.custodyId, expectedRevision: sibling.record.revision,
      custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['sibling-receipt'] } });
    const settled = structuredClone([...deliveries.rows]);
    const expiry = Date.now() + 30 * 24 * 60 * 60 * 1_000;
    const connectionReads = vi.spyOn(state, 'get');
    await runConversationOutwardDeliveryCycle({ context: foreign, now: () => expiry });
    expect([...deliveries.rows]).toEqual(settled);
    expect(connectionReads.mock.calls.filter(([id]) => id === 'connection-1')).toHaveLength(1);
    connectionReads.mockClear();
    await runConversationOutwardDeliveryCycle({ context: placed, now: () => expiry });
    expect(connectionReads.mock.calls.filter(([id]) => id === 'connection-1')).toHaveLength(1);
    expect(await deliveries.get(created.record.custodyId)).toBeNull();
    expect(await deliveries.get(sibling.record.custodyId)).toBeNull();
  });
  it.each(['final', 'permission', 'final without a message to answer'] as const)('routes an external plugin %s through the public host stamp and real Channels journey exactly once', async output => {
    const pluginId = 'acme.installed.conversation';
    const origin = { serverIdentityId: 'srv_plugin_testkit', materializationRef: {
      pluginId, machineId: 'external-machine', materializationId: 'installed-external-provider',
    } } as const;
    const operations = ConversationProvidersContributionProtocolV1.operations;
    const send = vi.fn(async () => ({ status: 200, finalUrl: 'https://external.example/send', headers: {}, body: new Uint8Array() }));
    const plugin = definePlugin({ id: pluginId, version: '1.0.0', actions: {
      setup: { title: 'Setup', surfaces: ['plugin'], dangerLevel: 'safe', run() { throw new Error('Existing connection needs no setup'); } },
      test: { title: 'Test', surfaces: ['plugin'], dangerLevel: 'safe', run() { throw new Error('Existing connection needs no retest'); } },
      send: { title: 'Send', surfaces: ['plugin'], dangerLevel: 'writesRemote',
        inputSchema: operations.messageDeliver.declaration.input.schema.jsonSchema,
        resultSchema: operations.messageDeliver.declaration.resultSchema.jsonSchema,
        async run(_input, context) {
          await context.services.http.request({ method: 'POST', url: 'https://external.example/send', redirect: 'error' });
          return { kind: 'delivered', providerMessageIds: ['external-receipt'] };
        } },
    }, contributesTo: { 'happier.channels': { providers: { external: ConversationProvidersContributionProtocolV1.contribute({
      descriptor: { v: 1, displayName: 'External test', ...(output === 'final without a message to answer' ? { answersOnly: true as const } : {}) }, operations: {
      setup: operations.setup.bind('setup'), connectionTest: operations.connectionTest.bind('test'), messageDeliver: operations.messageDeliver.bind('send'),
    } }) } } } });
    const provider = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
      resolveCurrentPluginMaterializationRef: () => origin.materializationRef,
      services: { http: createPluginHttpFixture({ request: send, async openWebSocket() { throw new Error('No socket'); } }) } });
    const connection = createCurrentConversationConnectionFixture({ connectionId: 'connection-1', authority: {
      ...deliveryConnectionAuthority({ providerConnectionKey: 'external-connection', providerConfig: { account: 'external' },
        routingIdentityKey: 'a'.repeat(43), integrationPrincipal: { id: 'external-principal' }, authorityEpoch: 4 }),
      providerPluginId: pluginId, providerContributionSelection: { contributionId: 'external' }, transportOrigin: origin,
    } });
    const actions = { execute: async (action: string) => action === 'session.permission.remote.pending.list'
      ? output === 'permission'
        ? { requests: [pendingPermissionRequest({ requestId: 'external-request', turnId: 'external-turn',
          createdAtMs: 100, allowedScopes: ['request'] })], truncated: false, nextCursor: null }
        : emptyPendingPermissionPage()
      : output === 'permission'
        ? { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
          scannedThroughSeq: 0, hasMore: true, items: [] }
        : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 1, nextCursor: '1', hasMore: false, items: [{ kind: 'assistantText', sessionId: 'session-1', seq: 1,
          itemId: 'external-final', turnId: 'external-turn', final: 'completed', text: 'Final answer', consumedInputs: [] }] },
    } as unknown as PluginServices['actions'];
    const sessions = { get: async () => ({ watch: () => ({ dispose() {} }) }) } as unknown as PluginServices['sessions'];
    const common = { provider, providerManifest: plugin.manifest, connection, binding: output === 'permission' ? approvalBindingRow() : bindingRow(),
      actions, sessions, resolveCurrentProviderExecutionOrigin: () => origin };
    const placed = await createChannelsJourneyFixture(common);
    const foreign = await createChannelsJourneyFixture({ ...common, state: placed.state, deliveries: placed.deliveries,
      resolveCurrentPluginMaterializationRef: () => ({ pluginId: 'happier.channels', machineId: 'foreign-machine', materializationId: 'foreign-core' }) });
    try {
      await placed.state.put(createConversationSessionProjectionFrontierRow({ bindingId: 'binding-1', targetSessionId: 'session-1',
        transcriptCursor: null, lastScannedSeq: 0, revision: 1, now: 0 }), { expectedRevision: 'absent' });
      const before = structuredClone([...placed.state.rows]);
      await foreign.outward();
      expect([...placed.state.rows]).toEqual(before);
      expect(placed.deliveries.rows.size).toBe(0);
      expect(send).not.toHaveBeenCalled();
      await placed.outward();
      if (output === 'final without a message to answer') {
        // A mailbox has no addressee until somebody writes: nothing is sent and nobody is alarmed.
        expect(send).not.toHaveBeenCalled();
        expect([...placed.deliveries.rows.values()].map(({ value }) => value.payload))
          .toEqual([expect.objectContaining({ state: 'notSent', reason: 'policySuppressed' })]);
        return;
      }
      expect(send).toHaveBeenCalledOnce();
      await foreign.outward();
      await placed.outward();
      expect(send).toHaveBeenCalledOnce();
      expect([...placed.deliveries.rows.values()]).toMatchObject([{ value: { payload: { state: 'delivered', attemptCount: 1 } } }]);
    } finally { await foreign.dispose(); await placed.dispose(); await provider.dispose(); }
  });
  it.each(['machine', 'home', 'unavailable', 'unsupported'] as const)('leaves foreign %s custody and projection untouched until the placed runtime runs', async (foreign) => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: new AbortController().signal, now: () => 1 });
    const ready = await store.ensure(outwardObligation());
    const attempting = await store.ensure({ ...outwardObligation(), source: {
      kind: 'sessionProjection', sessionId: 'session-1', semanticItemId: 'stale-attempt',
    }, deliveryKey: 'stale-attempt' });
    if (ready.kind !== 'created' || attempting.kind !== 'created') throw new Error('Expected retained custody');
    const started = await store.compareAndSwap({ custodyId: attempting.record.custodyId, expectedRevision: attempting.record.revision,
      custody: { ...attempting.record.custody, state: 'attempting', attemptCount: 1, attemptId: 'original-attempt' } });
    expect(started.kind).toBe('updated');
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage() : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 1, nextCursor: '1', hasMore: false, items: [{ kind: 'assistantText', sessionId: 'session-1',
          seq: 1, itemId: 'projected-final', turnId: 'turn-final', final: 'completed', text: 'Fresh final', consumedInputs: [] }] });
    const deliver = vi.fn(async (operation: typeof providerDeliveryAction) => ({
      result: { kind: 'delivered', providerMessageIds: [operation === providerDeliveryReconcileAction ? 'reconciled' : 'sent'] },
      executionOrigin: providerTransportOrigin,
    }));
    const routing = { ...getPluginMachineExecutionRouting(providerTransportOrigin), pluginId: 'happier.channels' };
    const foreignContext = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver,
      executionRouting: foreign === 'unavailable' ? null : { ...routing,
        ...(foreign === 'machine' ? { machineId: 'another-machine' } : { serverIdentityId: 'srv_another_home' }) } });
    if (foreign === 'unsupported') Reflect.deleteProperty(foreignContext.services.actions, 'getCurrentExecutionRouting');
    const originalCustody = structuredClone([...deliveries.rows]);
    const originalState = structuredClone([...state.rows]);
    await runConversationOutwardDeliveryCycle({ context: foreignContext, now: () => 40_000 });
    expect([...deliveries.rows]).toEqual(originalCustody);
    expect([...state.rows]).toEqual(originalState);
    expect(execute).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    expect(foreignContext.services.logger.warn).not.toHaveBeenCalled();
    expect(foreignContext.services.logger.info).not.toHaveBeenCalled();
    const placed = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    await runConversationOutwardDeliveryCycle({ context: placed, now: () => 40_001 });
    await runConversationOutwardDeliveryCycle({ context: placed, now: () => 40_002 });
    expect(deliver.mock.calls.filter(([operation]) => operation === providerDeliveryAction)).toHaveLength(2);
    expect(deliver.mock.calls.filter(([operation]) => operation === providerDeliveryReconcileAction)).toHaveLength(1);
    expect([...deliveries.rows.values()]).toHaveLength(3);
    expect([...deliveries.rows.values()].every(row => isChannelStateJsonRecord(row.value.payload)
      && row.value.payload.state === 'delivered')).toBe(true);
  });
  it('stops queued child delivery and holds new projection while its router is disabled', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const base = bindingRow();
    const childEndpoint = { kind: 'thread', audience: 'shared', id: 'thread-child', parentId: endpoint.id } as const;
    await state.put({ ...base, payload: { ...base.payload, parentBindingId: 'router-parent', endpoint: childEndpoint,
      target: { ...sessionTarget, policy: { ...sessionTarget.policy, deliveryMode: 'mirrorSession' } },
    } }, { expectedRevision: 1 });
    const parent = { ...base, id: 'router-parent', 'binding-id': 'router-parent', payload: { ...base.payload,
      target: { kind: 'threadRouter', principalGroups: [{ id: 'allowed', principalIds: ['principal-1'] }], routes: [] },
    } };
    await state.put(parent, { expectedRevision: 'absent' });
    const signal = new AbortController().signal;
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never, deliveriesCollection: deliveries as never, signal, now: () => 1,
    });
    const queued = await store.ensure({ ...outwardObligation(), endpoint: childEndpoint,
      routeAuthority: { connectionAuthorityEpoch: 4, bindingRevision: 2, bindingAuthorityEpoch: 7 },
    });
    if (queued.kind !== 'created') throw new Error('Expected ordinary queued child custody');
    await state.put({ ...parent, payload: { ...parent.payload, enabled: false } }, { expectedRevision: 1 });
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage() : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 1, nextCursor: '1', hasMore: false,
        items: [{ kind: 'assistantText', sessionId: 'session-1', seq: 1, itemId: 'new-after-stop',
          turnId: 'turn-after-stop', final: 'completed', text: 'New answer', consumedInputs: [] }],
      });
    const deliver = vi.fn(async (_operation: unknown, _input: ConversationDeliveryInputV1) => ({
      result: { kind: 'delivered', providerMessageIds: ['message'] }, executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    const paused = await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    expect(paused.nextWakeAt).toBeUndefined();
    expect(deliver).not.toHaveBeenCalled();
    expect(deliveries.rows.size).toBe(1);
    expect(deliveries.rows.get(queued.record.custodyId)?.value.payload).toMatchObject({ state: 'notSent', reason: 'policySuppressed' });
    expect(state.rows.get(createConversationSessionProjectionFrontierRowId('binding-1'))?.value.payload).toMatchObject({ lastScannedSeq: 0 });
    // Stop did not change the child or its frontier. A later enable uses the same normal path.
    await state.put(parent, { expectedRevision: 2 });
    await runConversationOutwardDeliveryCycle({ context, now: () => 101 });
    expect(deliver).toHaveBeenCalledOnce();
    expect(deliver.mock.calls[0]?.[1]).toMatchObject({ endpoint: childEndpoint, content: { text: 'New answer' } });
    expect(state.rows.get(createConversationSessionProjectionFrontierRowId('binding-1'))?.value.payload).toMatchObject({ lastScannedSeq: 1 });
  });
  it.each(['binding', 'connection'] as const)('clears only completed start routing intent during %s deletion', async (scope) => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const connection = await state.put(connectionRow(), { expectedRevision: 'absent' });
    deliveries.bindSiblingCollection(CHANNEL_STATE_COLLECTION.id, state);
    const signal = new AbortController().signal;
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never, deliveriesCollection: deliveries as never, signal, now: () => 1,
    });
    const created = await store.ensure({ ...permissionWaitOutwardObligation(),
      source: { kind: 'conversationStart', sessionId: 'session-1', requestId: 'deleted-start' },
      newThread: { recipients: ['principal-1'], subject: 'Brief' },
    });
    if (created.kind !== 'created') throw new Error('Expected start custody');
    const endpoint = { kind: 'thread', audience: 'shared', id: 'created-thread', parentId: 'mailbox' } as const;
    const updated = await store.compareAndSwap({ custodyId: created.record.custodyId, expectedRevision: created.record.revision,
      custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['delivered-message'], endpoint, threadBindingPending: true },
    });
    if (updated.kind !== 'updated') throw new Error('Expected delivered custody');
    const settle = () => scope === 'binding'
      ? settleConversationOutwardDeliveriesForBindingDeletion({ stateCollection: state as never, deliveriesCollection: deliveries as never,
        connectionId: 'connection-1', bindingId: 'binding-1', connectionRevision: connection.revision, signal, now: () => 2 })
      : settleConversationOutwardDeliveriesForConnectionDeletion({ stateCollection: state as never, deliveriesCollection: deliveries as never,
        connectionId: 'connection-1', connectionRevision: connection.revision, signal, now: () => 2 });
    await settle();
    await expect(settle()).resolves.toEqual({ kind: 'settled' });
    expect(deliveries.rows.get(created.record.custodyId)?.value).toMatchObject({ terminal: true, payload: {
      state: 'delivered', providerMessageIds: ['delivered-message'], deliveryEndpoint: endpoint, threadBindingPending: false,
    } });
  });
  it.each(['delivered', 'outcomeUnknown'] as const)('recovers a %s started thread into one ordinary child without another external send', async (outcome) => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const binding = bindingRow();
    await state.put({ ...binding, id: 'router-1', 'binding-id': 'router-1', payload: {
      ...binding.payload,
      endpoint: { kind: 'shared', audience: 'shared', id: endpoint.id },
      target: { kind: 'threadRouter', principalGroups: [{ id: 'brief', principalIds: ['principal-1', 'principal-2'] }], routes: [] },
      allowedPrincipalIds: ['principal-1', 'principal-2'],
    } }, { expectedRevision: 'absent' });
    const createdEndpoint = { kind: 'thread', audience: 'shared', id: 'brief-thread', parentId: endpoint.id } as const;
    let sessionDeleted = false;
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage() : ({ ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: sessionDeleted ? undefined : 0, nextCursor: '0', hasMore: false, items: [] }));
    const deliver = vi.fn(async (_operation: unknown, _input: ConversationDeliveryInputV1) => ({ result: outcome === 'delivered'
      ? { kind: 'delivered', providerMessageIds: ['brief-message'], endpoint: createdEndpoint }
      : { kind: 'outcomeUnknown' }, executionOrigin: providerTransportOrigin }));
    const baseContext = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    const context = { ...baseContext, services: { ...baseContext.services,
      sessions: { get: async () => sessionDeleted ? null : ({ summary: async () => ({ hasAttestedContext: false }) }) } as unknown as PluginServices['sessions'],
    }, invocationId: 'workflow-start-1' };
    const content = { text: 'Brief', html: '<p>' + 'a'.repeat(120 * 1024) + '</p>' };
    const request = { routerBindingId: 'router-1', audienceGroupId: 'brief', subject: 'Brief', content, sessionId: 'session-1' };
    const accepted = await startConversationForInvocation(request, context);
    expect(await startConversationForInvocation(request, context)).toEqual(accepted);
    expect(deliveries.rows.size).toBe(1);
    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    expect(deliver).toHaveBeenCalledOnce();
    expect(deliver.mock.calls[0]?.[1]).toMatchObject({ content,
      newThread: { recipients: ['principal-1', 'principal-2'], subject: 'Brief' } });
    if (outcome === 'outcomeUnknown') {
      await runConversationOutwardDeliveryCycle({ context, now: () => 101 });
      expect([...state.rows.values()].filter(row => (row.value.payload as Record<string, unknown>)?.parentBindingId === 'router-1')).toHaveLength(0);
      const row = deliveries.rows.get(accepted.custodyId)!;
      await expect(resolveConversationDeliveryForInvocation({ custodyId: row.rowId, expectedRevision: row.revision, resolution: 'accepted' }, context))
        .rejects.toMatchObject({ code: 'channels_delivery_resolve_endpoint_required' });
      await resolveConversationDeliveryForInvocation({ custodyId: row.rowId, expectedRevision: row.revision, resolution: 'accepted', endpoint: createdEndpoint }, context);
    }
    // Simulate loss of the first child write. Persisted delivery remains the recovery source.
    const batch = state.batch.bind(state);
    let failChildWrite = true;
    state.batch = async operations => {
      if (failChildWrite && operations.some(operation => operation.kind === 'put'
        && (operation.value as Record<string, unknown>)?.['record-kind'] === 'binding')) {
        failChildWrite = false;
        throw new Error('simulated child persistence unavailability');
      }
      return await batch(operations);
    };
    await runConversationOutwardDeliveryCycle({ context, now: () => 102 });
    expect(deliveries.rows.get(accepted.custodyId)?.value.terminal).toBe(false);
    await runConversationOutwardDeliveryCycle({ context, now: () => 103 });
    await runConversationOutwardDeliveryCycle({ context, now: () => 104 });
    const children = [...state.rows.values()].filter(row => (row.value.payload as Record<string, unknown>)?.parentBindingId === 'router-1');
    expect(children).toHaveLength(1);
    expect(children[0]?.value.payload).toMatchObject({ endpoint: createdEndpoint,
      target: { kind: 'session', sessionId: 'session-1', policy: { deliveryMode: 'repliesOnly', approvals: { kind: 'off' } } },
      allowedPrincipalIds: ['principal-1', 'principal-2'],
    });
    expect(deliveries.rows.get(accepted.custodyId)?.value.terminal).toBe(true);
    expect(deliveries.rows.size).toBe(1);
    expect(deliver).toHaveBeenCalledOnce();
    sessionDeleted = true;
    expect(await startConversationForInvocation(request, context)).toEqual(accepted);
    expect(deliver).toHaveBeenCalledOnce();
  });
  it.each([false, true])('delivers M1 and M2 replies on their retained thread across retry (parent binding: %s)', async parentBound => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const threadEndpoint = { kind: 'thread', audience: parentBound ? endpoint.audience : 'shared', id: 'thread-1', parentId: endpoint.id } as const;
    const retainedBinding = bindingRow();
    if (!parentBound) await state.put({ ...retainedBinding, payload: { ...retainedBinding.payload, endpoint: threadEndpoint } }, { expectedRevision: 1 });
    for (const ordinal of [1, 2]) {
      await state.put({
        ...finalizingIngressObligationRow({ bindingId: 'binding-1', ordinal, phase: 'terminal' }),
        'connection-id': 'connection-1',
        payload: {
          ...finalizingIngressObligationRow({ bindingId: 'binding-1', ordinal, phase: 'terminal' }).payload,
          normalizedIngress: null,
          observationShell: ingressObservationShell(`poll:finalizing:${ordinal}`, `M${ordinal}`, threadEndpoint),
          disposition: 'admitted',
          sessionInput: { sessionId: 'session-1', localId: `L${ordinal}`, projectedReplySeq: null },
        },
      }, { expectedRevision: 'absent' });
    }
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      return {
        ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 3,
        nextCursor: '3', hasMore: false,
        items: [1, 2, 3].map(ordinal => ({
          kind: 'assistantText', sessionId: 'session-1', seq: ordinal, itemId: `A${ordinal}`,
          turnId: `T${ordinal}`, final: 'completed', text: `Answer ${ordinal}`,
          consumedInputs: ordinal === 3 ? [] : [{ localId: `L${ordinal}`, origin: {
            v: 1, producer: 'pluginSession', actor: 'collaborator',
            sourceAuthority: { mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-1' },
          } }],
        })),
      };
    });
    let failFirst = true;
    const deliver = vi.fn(async (_operation: unknown, _input: ConversationDeliveryInputV1) => {
      if (failFirst) {
        failFirst = false;
        return { result: { kind: 'notDelivered', retry: 'after', retryAfterMs: 10 }, executionOrigin: providerTransportOrigin };
      }
      return { result: { kind: 'delivered', providerMessageIds: ['provider-reply'] }, executionOrigin: providerTransportOrigin };
    });
    await runConversationOutwardDeliveryCycle({ context: backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver }), now: () => 100 });
    await runConversationOutwardDeliveryCycle({ context: backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver }), now: () => 111 });
    expect(deliver.mock.calls.map(([, input]) => [input.content.text, input.replyContext])).toEqual([
      ['Answer 1', { replyToMessageId: 'M1', threadId: 'thread-1' }],
      ['Answer 1', { replyToMessageId: 'M1', threadId: 'thread-1' }],
      ['Answer 2', { replyToMessageId: 'M2', threadId: 'thread-1' }],
      ['Answer 3', undefined],
    ]);
    expect(deliver.mock.calls.slice(0, 3).map(([, input]) => input.endpoint)).toEqual([threadEndpoint, threadEndpoint, threadEndpoint]);
    const persisted = [...deliveries.rows.values()].map(row => row.value.payload);
    expect(persisted).toEqual(expect.arrayContaining([
      expect.objectContaining({ replyContext: { replyToMessageId: 'M1', threadId: 'thread-1' } }),
      expect.objectContaining({ replyContext: { replyToMessageId: 'M2', threadId: 'thread-1' } }),
    ]));
  });
  it.each([0, 1])('parks after an empty durable cycle with %i connections and resumes on collection changes', async (count) => {
    vi.useFakeTimers();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    if (count > 0) await state.put(connectionRow(), { expectedRevision: 'absent' });
    const listeners: Array<() => void> = [];
    const dispose = vi.fn();
    const collection = (source: MemoryCollection) => Object.assign(source, {
      watch: (_request: unknown, listener: () => void) => {
        listeners.push(listener);
        return { dispose };
      },
    });
    const reads = vi.spyOn(state, 'query');
    const generation = new AbortController();
    const context = {
      ...backgroundContext({
        state: collection(state),
        deliveries: collection(deliveries),
        execute: vi.fn(),
        executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
      }),
      signal: generation.signal,
    } satisfies BackgroundServiceContext;
    const supervisor = createConversationOutwardDeliverySupervisor();
    const run = supervisor.run(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      const initialReads = reads.mock.calls.length;
      expect(initialReads).toBeGreaterThan(0);
      const deliveryReads = vi.spyOn(deliveries, 'query');
      await vi.advanceTimersByTimeAsync(60_000);
      console.info('FIX-WAKE outward measurement', {
        enabledConnections: count,
        startupStateReads: initialReads,
        stateReadsPerMinute: reads.mock.calls.length - initialReads,
        deliveryReadsPerMinute: deliveryReads.mock.calls.length,
      });
      expect(reads).toHaveBeenCalledTimes(initialReads);
      expect(deliveryReads).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(30 * 24 * 60 * 60 * 1_000);
      expect(reads).toHaveBeenCalledTimes(initialReads);
      expect(deliveryReads).not.toHaveBeenCalled();
      for (const notify of listeners) notify();
      await vi.advanceTimersByTimeAsync(0);
      expect(reads.mock.calls.length).toBeGreaterThan(initialReads);
    } finally {
      generation.abort();
      await run;
      await supervisor.dispose();
      vi.useRealTimers();
    }
    expect(dispose).toHaveBeenCalledTimes(listeners.length);
  });

  it('wakes retained work at the next deadline without an intervening periodic cycle', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const deliveryTimes: number[] = [];
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage() : ({
      ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
      scannedThroughSeq: 0, nextCursor: '0', hasMore: false, items: [],
    }));
    const deliver = vi.fn(async () => {
      deliveryTimes.push(Date.now());
      return {
        result: deliveryTimes.length === 1
          ? { kind: 'notDelivered', retry: 'after', retryAfterMs: 2_500 }
          : { kind: 'delivered', providerMessageIds: ['retry-message'] },
        executionOrigin: providerTransportOrigin,
      };
    });
    const supervisor = createConversationOutwardDeliverySupervisor();
    const context = {
      ...backgroundContext({ state, deliveries, execute,
        executeAdmittedTargetedOperationWithExecutionOrigin: deliver }),
      signal: generation.signal,
    } satisfies BackgroundServiceContext;
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never, deliveriesCollection: deliveries as never,
      signal: generation.signal,
    });
    expect((await store.ensure(outwardObligation())).kind).toBe('created');
    const reads = vi.spyOn(deliveries, 'query');
    const running = supervisor.run(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(deliveryTimes).toEqual([0]), { interval: 0 });
      await vi.waitFor(() => expect([...deliveries.rows.values()].map(row => row.value.payload))
        .toEqual(expect.arrayContaining([expect.objectContaining({ state: 'retryDue' })])), { interval: 0 });
      await vi.advanceTimersByTimeAsync(0);
      const startupReads = reads.mock.calls.length;
      await vi.advanceTimersByTimeAsync(2_499);
      expect(deliveryTimes).toEqual([0]);
      expect(reads).toHaveBeenCalledTimes(startupReads);
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(deliveryTimes).toEqual([0, 2_500]), { interval: 0 });
      expect(deliveryTimes).toEqual([0, 2_500]);
      generation.abort();
    } finally {
      generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers();
    }
  });

  it('retains an unreachable Session permission and delivers the same request on its ordinary Session change', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    await state.put(approvalBindingRow(), { expectedRevision: 1 });
    let sessionChanged: (() => void) | undefined;
    let available = false;
    const permissionReads: number[] = [];
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') {
        permissionReads.push(Date.now());
        if (!available) throw new PluginError({ code: 'ownerMachineUnavailable', message: 'Owner unavailable', retryable: false });
        return { requests: [pendingPermissionRequest({ requestId: 'permission-request-1', turnId: 'turn-1',
          createdAtMs: 1, allowedScopes: ['request'] })], truncated: false, nextCursor: null };
      }
      return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 0, nextCursor: '0', hasMore: false, items: [] };
    });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: ['notification-2'] },
      executionOrigin: providerTransportOrigin }));
    const context = { ...backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver,
      watchSession: listener => { sessionChanged = listener; return { dispose() {} }; },
    }), signal: generation.signal };
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: generation.signal });
    const retained = await store.ensure(permissionWaitOutwardObligation());
    if (retained.kind !== 'created') throw new Error('Expected retained permission custody');
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(deliveries.rows.get(retained.record.custodyId)?.value.payload)
        .toMatchObject({ state: 'ready' }), { interval: 0 });
      await vi.advanceTimersByTimeAsync(0);
      const settledReads = permissionReads.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(permissionReads).toHaveLength(settledReads);
      expect(deliver).not.toHaveBeenCalled();
      available = true;
      sessionChanged?.(); await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect([...deliveries.rows.values()].some(row => isChannelStateJsonRecord(row.value.payload)
        && row.value.payload.state === 'delivered'
        && isChannelStateJsonRecord(row.value.payload.source)
        && row.value.payload.source.requestId === 'permission-request-1')).toBe(true), { interval: 0 });
      expect(deliver).toHaveBeenCalledTimes(1);
    } finally { generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers(); }
  });

  it('leaves empty unavailable Sessions idle without per-binding availability watches', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    for (let index = 1; index <= 54; index += 1) {
      const binding = bindingRow();
      await state.put({ ...binding, id: `binding-${index}`, 'binding-id': `binding-${index}`, 'session-id': `session-${index}`,
        payload: { ...binding.payload, target: { ...sessionTarget, sessionId: `session-${index}` } },
      }, { expectedRevision: 'absent' });
      await state.put(createConversationSessionProjectionFrontierRow({
        bindingId: `binding-${index}`, targetSessionId: `session-${index}`,
        transcriptCursor: null, lastScannedSeq: 0, revision: 1, now: 0,
      }), { expectedRevision: 'absent' });
    }
    const changed = new Map<string, () => void>();
    const permissionReads: string[] = [];
    const execute = vi.fn(async (action: string, input: { sessionId: string }) => {
      if (action === 'session.permission.remote.pending.list') {
        permissionReads.push(input.sessionId);
        throw new PluginError({ code: 'ownerMachineUnavailable', message: 'Owner unavailable', retryable: false });
      }
      return { ok: true, projection: 'externalShareableV1', sessionId: input.sessionId,
        scannedThroughSeq: 0, nextCursor: '0', hasMore: false, items: [] };
    });
    const context = { ...backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
      watchSession: (listener, sessionId) => {
        changed.set(sessionId, listener);
        return { dispose() { changed.delete(sessionId); } };
      },
    }), signal: generation.signal };
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(permissionReads).toHaveLength(54);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(permissionReads).toHaveLength(54);
      await state.put({ id: 'checkpoint-1', 'record-kind': 'checkpoint', v: 1, 'connection-id': 'connection-1',
        'created-at': 0, 'updated-at': 1, payload: { authorityEpoch: 1, opaqueToken: { offset: 1 },
          lastOccurrenceId: null, revision: 1, nextPollNotBeforeMs: null } }, { expectedRevision: 'absent' });
      await vi.advanceTimersByTimeAsync(0);
      expect(permissionReads).toHaveLength(54);
      changed.get('session-1')?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(permissionReads.slice(54)).toEqual(['session-1']);
      state.resetObservation();
      await vi.advanceTimersByTimeAsync(0);
      expect(permissionReads).toHaveLength(109);
    } finally { generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers(); }
    expect(changed.size).toBe(0);
  });

  it('TRI02 scopes Session facts and delivery hints without re-traversing unaffected bindings', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    // Match the existing 54-Session unavailable-owner fixture above.
    for (let index = 1; index <= 54; index += 1) {
      const binding = approvalBindingRow();
      await state.put({ ...binding, id: `binding-${index}`, 'binding-id': `binding-${index}`, 'session-id': `session-${index}`,
        payload: { ...binding.payload, target: { ...binding.payload.target, sessionId: `session-${index}` } },
      }, { expectedRevision: 'absent' });
      await state.put(createConversationSessionProjectionFrontierRow({
        bindingId: `binding-${index}`, targetSessionId: `session-${index}`,
        transcriptCursor: null, lastScannedSeq: 0, revision: 1, now: 0,
      }), { expectedRevision: 'absent' });
    }
    const listeners = new Map<string, (event?: SessionEvent) => void>();
    let answer = false;
    let permission = false;
    let publicationHeld = false;
    const execute = vi.fn(async (action: string, input: { sessionId: string; cursor?: string | null }) => {
      if (action === 'session.permission.remote.pending.list') return {
        requests: permission && input.sessionId === 'session-2'
          ? [pendingPermissionRequest({ requestId: 'scoped-permission', turnId: 'turn-2', createdAtMs: 1, allowedScopes: ['request'] })]
          : [], truncated: false, nextCursor: null,
      };
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      const hasAnswer = answer && input.sessionId === 'session-1';
      return { ok: true, projection: 'externalShareableV1', sessionId: input.sessionId,
        scannedThroughSeq: hasAnswer ? 1 : 0, nextCursor: hasAnswer ? '1' : '0',
        hasMore: publicationHeld && input.sessionId === 'session-3',
        items: hasAnswer && input.cursor !== '1' ? [{ kind: 'assistantText', sessionId: input.sessionId,
          seq: 1, itemId: 'scoped-answer', turnId: 'turn-1', final: 'completed', text: 'Scoped answer', consumedInputs: [] }] : [],
      };
    });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: ['scoped-receipt'] },
      executionOrigin: providerTransportOrigin }));
    const context = { ...backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver,
      watchSession: (listener, sessionId) => {
        listeners.set(sessionId, listener);
        return { dispose() { listeners.delete(sessionId); } };
      },
    }), signal: generation.signal };
    const reads = vi.spyOn(state, 'get');
    const readPage = state.query.bind(state);
    const queries = vi.spyOn(state, 'query');
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate }, services: context.services });
    const runner = activation.registration('backgroundServices', 'outward-delivery-supervisor');
    if (!runner) throw new Error('Expected registered outward supervisor');
    const running = runner(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(listeners.size).toBe(54);
      execute.mockClear(); reads.mockClear(); queries.mockClear();
      for (const listener of listeners.values()) listener({
        kind: 'activity', sequence: 1, activity: { state: 'active', observedAtMs: Date.now() },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect.soft(execute).not.toHaveBeenCalled();
      expect.soft(reads).not.toHaveBeenCalled();
      expect.soft(queries).not.toHaveBeenCalled();
      execute.mockClear(); reads.mockClear(); queries.mockClear();

      answer = true;
      listeners.get('session-1')?.();
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1), { interval: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect.soft(execute.mock.calls.map(([action, input]) => [action, input.sessionId])).toEqual([
        ['session.permission.remote.pending.list', 'session-1'], ['session.transcript.get', 'session-1'],
      ]);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect.soft(reads.mock.calls.filter(([id]) => /^binding-/.test(id)).every(([id]) => id === 'binding-1')).toBe(true);
      expect(listeners.size).toBe(54);

      execute.mockClear(); reads.mockClear();
      permission = true;
      listeners.get('session-2')?.({ kind: 'changed', sequence: 1, summary: {
        id: 'session-2', state: 'active', runtimeAvailability: { status: 'available' },
        storagePolicy: 'optional', encryptionMode: 'plain', updatedAtMs: Date.now(),
      } });
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(2), { interval: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect.soft(execute.mock.calls.map(([action, input]) => [action, input.sessionId])).toEqual([
        ['session.permission.remote.pending.list', 'session-2'], ['session.transcript.get', 'session-2'],
      ]);
      expect(deliver).toHaveBeenCalledTimes(2);
      expect.soft(reads.mock.calls.filter(([id]) => /^binding-/.test(id)).every(([id]) => id === 'binding-2')).toBe(true);

      execute.mockClear(); reads.mockClear();
      // A foreign producer adds real ready custody through the same Collection
      // whose own settlement writes wake the supervisor. Neither may be dropped.
      const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
        deliveriesCollection: deliveries as never, signal: generation.signal, now: () => Date.now() });
      const external = await store.ensure({ ...outwardObligation(), deliveryKey: 'external-scoped-delivery',
        source: { kind: 'sessionProjection', sessionId: 'session-1', semanticItemId: 'external-scoped' } });
      if (external.kind !== 'created') throw new Error('Expected external ready custody');
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(3), { interval: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect(deliver).toHaveBeenCalledTimes(3);
      expect(deliveries.rows.get(external.record.custodyId)?.value.payload).toMatchObject({ state: 'delivered' });
      expect(execute).not.toHaveBeenCalled();
      expect(reads.mock.calls.filter(([id]) => /^binding-/.test(id)).every(([id]) => id === 'binding-1')).toBe(true);
      const settledReads = reads.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads).toHaveBeenCalledTimes(settledReads);

      // A publication deadline carries the same binding demand, even when an
      // intervening delivery hint makes a separate durable-work pass.
      execute.mockClear(); reads.mockClear();
      publicationHeld = true;
      listeners.get('session-3')?.();
      await vi.advanceTimersByTimeAsync(0);
      deliveries.resetObservation();
      await vi.advanceTimersByTimeAsync(0);
      publicationHeld = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(execute.mock.calls.map(([action, input]) => [action, input.sessionId])).toEqual([
        ['session.permission.remote.pending.list', 'session-3'], ['session.transcript.get', 'session-3'],
        ['session.permission.remote.pending.list', 'session-3'], ['session.transcript.get', 'session-3'],
      ]);
      expect(reads.mock.calls.filter(([id]) => /^binding-/.test(id)).every(([id]) => id === 'binding-3')).toBe(true);

      execute.mockClear(); reads.mockClear();
      const input = finalizingIngressObligationRow({ bindingId: 'binding-4', ordinal: 4, phase: 'terminal' });
      await state.put(withChannelStateSessionIdentity({ ...input, 'connection-id': 'connection-1',
        payload: { ...input.payload, disposition: 'admitted',
          sessionInput: { sessionId: 'session-4', localId: 'scoped-input', projectedReplySeq: null } },
      }, { kind: 'session', sessionId: 'session-4' }), { expectedRevision: 'absent' });
      await vi.advanceTimersByTimeAsync(0);
      expect(execute.mock.calls.map(([action, input]) => [action, input.sessionId])).toEqual([
        ['session.permission.remote.pending.list', 'session-4'], ['session.transcript.get', 'session-4'],
      ]);
      expect(reads.mock.calls.filter(([id]) => /^binding-/.test(id)).every(([id]) => id === 'binding-4')).toBe(true);

      // A failed structural discovery must retain watches and retry discovery;
      // retargeting then removes the old Session's subscription membership.
      const oldListener = listeners.get('session-4');
      let failDiscovery = true;
      queries.mockImplementation(async request => {
        if (failDiscovery && request.index === CHANNEL_STATE_INDEX_ID.byKind && request.prefix?.[0] === 'binding') {
          failDiscovery = false;
          throw new Error('Binding discovery temporarily unavailable');
        }
        return readPage(request);
      });
      const rebound = approvalBindingRow();
      await state.put({ ...rebound, id: 'binding-4', 'binding-id': 'binding-4', 'session-id': 'session-55',
        payload: { ...rebound.payload, target: { ...rebound.payload.target, sessionId: 'session-55' } },
      }, { expectedRevision: 1 });
      execute.mockClear();
      await state.put(createConversationSessionProjectionFrontierRow({ bindingId: 'binding-4', targetSessionId: 'session-55',
        transcriptCursor: null, lastScannedSeq: 0, revision: 1, now: Date.now() },
      ), { expectedRevision: 1 });
      await vi.advanceTimersByTimeAsync(0);
      expect(failDiscovery).toBe(false);
      expect(listeners.has('session-4')).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(listeners.has('session-4')).toBe(false), { interval: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect(listeners.has('session-55')).toBe(true);
      // The retried discovery reads every binding once; the one with a waiting approval is last.
      await vi.waitFor(() => expect(execute).toHaveBeenCalledWith('session.transcript.get',
        expect.objectContaining({ sessionId: 'session-2' }), expect.anything()), { interval: 0 });
      await vi.advanceTimersByTimeAsync(0);
      execute.mockClear();
      oldListener?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(execute).not.toHaveBeenCalled();
      listeners.get('session-55')?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(execute.mock.calls.map(([action, input]) => [action, input.sessionId])).toEqual([
        ['session.permission.remote.pending.list', 'session-55'], ['session.transcript.get', 'session-55'],
      ]);
    } finally { generation.abort(); await running; await activation.dispose(); vi.useRealTimers(); }
    expect(listeners.size).toBe(0);
  });

  it('rechecks a held publication page and projects its finalized answer through custody exactly once', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const binding = state.rows.get('binding-1');
    if (binding === undefined || !isChannelStateJsonRecord(binding.value.payload)) throw new Error('Expected binding');
    await state.put({ ...binding.value, payload: { ...binding.value.payload,
      target: { ...sessionTarget, policy: { ...sessionTarget.policy, deliveryMode: 'repliesOnly' } },
    } }, { expectedRevision: binding.revision });
    let published = false;
    const execute = vi.fn(async (action: string, input: Readonly<{ cursor?: string | null }>) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      return {
        ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: published ? 5 : 0, nextCursor: published ? '5' : '0', hasMore: !published,
        items: published && input.cursor !== '5' ? [{
          kind: 'assistantText', sessionId: 'session-1', seq: 5, itemId: 'held-final-answer',
          turnId: 'turn-1', final: 'completed', text: 'Retained answer',
          consumedInputs: [{ localId: 'retained-input', origin: {
            v: 1, producer: 'pluginSession', actor: 'owner',
            sourceAuthority: { mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-1' },
          } }],
        }] : [],
      };
    });
    const deliver = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['held-answer-receipt'] }, executionOrigin: providerTransportOrigin,
    }));
    const context = { ...backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver }), signal: generation.signal };
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(execute).toHaveBeenCalledWith(
        'session.transcript.get',
        expect.objectContaining({ sessionId: 'session-1', cursor: null }),
        expect.anything(),
      ), { interval: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect(deliveries.rows.size).toBe(0);
      expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({ lastScannedSeq: 0 });
      // Publication metadata can recover after the transcript write. No new
      // Session/Collection invalidation accompanies release of this page.
      published = true;
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => {
        expect([...deliveries.rows.values()].map(row => row.value.payload)).toEqual([
          expect.objectContaining({ state: 'delivered', providerMessageIds: ['held-answer-receipt'] }),
        ]);
        expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({
          transcriptCursor: '5', lastScannedSeq: 5,
        });
      }, { interval: 0 });
      await runConversationOutwardDeliveryCycle({ context, now: () => Date.now() });
      expect(deliveries.rows.size).toBe(1);
      expect(deliver).toHaveBeenCalledTimes(1);
    } finally { generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers(); }
  });

  it('rereads only the changed outward binding and uses full discovery on reset', async () => {
    vi.useFakeTimers();
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const notices = new Set<(notice: Parameters<Parameters<typeof state.watch>[1]>[0]) => void>();
    state.watch = (query, listener) => {
      if ('index' in query && query.index === CHANNEL_STATE_INDEX_ID.byKind) notices.add(listener);
      return { dispose() { notices.delete(listener); } };
    };
    await seedProjectionState(state);
    await state.put({ ...connectionRow(), id: 'connection-2', 'connection-id': 'connection-2' }, { expectedRevision: 'absent' });
    await state.put({
      ...bindingRow(), id: 'binding-2', 'binding-id': 'binding-2', 'connection-id': 'connection-2',
    }, { expectedRevision: 'absent' });
    const reads = vi.spyOn(state, 'get');
    const execute = vi.fn(async (
      _action: string,
      _input: PluginActionInputById['session.permission.remote.pending.list'],
    ) => emptyPendingPermissionPage());
    const supervisor = createConversationOutwardDeliverySupervisor();
    const context = { ...backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() }), signal: generation.signal };
    const running = supervisor.run(context);
    const bindingReads = () => new Set(reads.mock.calls.map(([id]) => id).filter(id => id.startsWith('binding-')));
    const mediatedBindings = () => new Set(
      execute.mock.calls
        .map(([, input]) => input.sourceRef)
        .filter((ref): ref is string => typeof ref === 'string' && ref.startsWith('channels:binding:'))
        .map(ref => ref.slice('channels:binding:'.length)),
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(mediatedBindings()).toEqual(new Set(['binding-1', 'binding-2']));
      expect(bindingReads()).toEqual(new Set());
      reads.mockClear();
      execute.mockClear();
      const changed = { kind: 'changed', changeCursor: 1, rowIds: ['binding-1'] } as const;
      for (const notify of notices) notify(changed);
      await vi.advanceTimersByTimeAsync(0);
      expect(bindingReads()).toEqual(new Set(['binding-1']));
      reads.mockClear();
      execute.mockClear();
      for (const notify of notices) notify({ kind: 'changed', changeCursor: 2, rowIds: ['connection-2'] });
      await vi.advanceTimersByTimeAsync(0);
      expect(bindingReads()).toEqual(new Set(['binding-2']));
      reads.mockClear();
      execute.mockClear();
      for (const notify of notices) notify({ kind: 'reset', changeCursor: 3 });
      await vi.advanceTimersByTimeAsync(0);
      expect(mediatedBindings()).toEqual(new Set(['binding-1', 'binding-2']));
      expect(bindingReads()).toEqual(new Set());
    } finally {
      generation.abort();
      await running;
      await supervisor.dispose();
      vi.useRealTimers();
    }
  });

  it('does not fan foreign-placement invalidations into binding reads and parks without changes', async () => {
    vi.useFakeTimers();
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    for (let index = 0; index < 100; index += 1) {
      const id = `foreign-binding-${index}`;
      const connectionId = `foreign-connection-${index}`;
      await state.put({ ...connectionRow(), id: connectionId, 'connection-id': connectionId }, { expectedRevision: 'absent' });
      await state.put({ ...bindingRow(), id, 'binding-id': id, 'connection-id': connectionId }, { expectedRevision: 'absent' });
    }
    for (let index = 0; index < PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1; index += 1) {
      const connectionId = `earlier-unbound-connection-${index}`;
      await state.put({ ...connectionRow(), id: connectionId, 'connection-id': connectionId }, { expectedRevision: 'absent' });
    }
    const changes = new Set<() => void>();
    // Collection observation and Machine placement are host boundaries. The
    // actual scanner, binding selection, mediation and projection stay real.
    state.watch = (_query, listener) => {
      const notify = () => listener({ kind: 'changed', changeCursor: 1 });
      changes.add(notify);
      return { dispose() { changes.delete(notify); } };
    };
    const reads = vi.spyOn(state, 'get');
    const queries = vi.spyOn(state, 'query');
    const connectionPages = () => queries.mock.calls.filter(([query]) =>
      query.index === CHANNEL_STATE_INDEX_ID.byKind
      && (query.prefix?.[0] === 'connection' || query.prefixes?.some(prefix => prefix[0] === 'connection'))).length;
    const connectionReads = () => reads.mock.calls.filter(([id]) => id.startsWith('foreign-connection-')).length;
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage()
      : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 0,
        nextCursor: '0', hasMore: false, items: [] });
    let placed = false;
    const base = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() });
    const context = { ...base, signal: generation.signal, services: { ...base.services,
      actions: { ...base.services.actions, getCurrentExecutionRouting: async () => placed
        ? { ...getPluginMachineExecutionRouting(providerTransportOrigin), pluginId: 'happier.channels' }
        : null } } } satisfies BackgroundServiceContext;
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run(context);
    const bindingReads = () => reads.mock.calls.filter(([id]) => id.startsWith('foreign-binding-')).length;
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(bindingReads()).toBe(0);
      expect.soft(connectionReads()).toBe(0);
      expect.soft(connectionPages()).toBe(0);
      expect(execute).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      expect.soft(connectionReads()).toBe(0);
      expect.soft(connectionPages()).toBe(0);

      for (let index = 0; index < 50; index += 1) for (const changed of changes) changed();
      await vi.advanceTimersByTimeAsync(0);
      expect(bindingReads()).toBe(0);
      expect.soft(connectionReads()).toBe(0);
      expect.soft(connectionPages()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect.soft(connectionReads()).toBe(0);
      expect.soft(connectionPages()).toBe(0);

      // Real placement recovery still discovers all admitted local work without extra per-binding state.get rereads.
      placed = true;
      for (const changed of changes) changed();
      await vi.advanceTimersByTimeAsync(0);
      expect(bindingReads()).toBe(0);
      expect(execute).toHaveBeenCalled();
    } finally { generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers(); }
    expect(changes.size).toBe(0);
  });

  it.each([1, 2])('subscribes once before the bound transcript read for %i bindings and wakes on Session changes without a timer', async bindingCount => {
    vi.useFakeTimers();
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    if (bindingCount === 2) {
      const binding = bindingRow();
      await state.put({ ...binding, id: 'binding-2', 'binding-id': 'binding-2' }, { expectedRevision: 'absent' });
      await state.put(createConversationSessionProjectionFrontierRow({ bindingId: 'binding-2', targetSessionId: 'session-1',
        transcriptCursor: null, lastScannedSeq: 0, revision: 1, now: 0 }), { expectedRevision: 'absent' });
    }
    const stateReads = vi.spyOn(state, 'get');
    const deliveryReads = vi.spyOn(deliveries, 'get');
    let changed: (() => void) | undefined;
    let answer = false;
    const dispose = vi.fn();
    const watchSession = vi.fn((listener: () => void) => { changed = listener; return { dispose }; });
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      expect(changed).toBeTypeOf('function');
      return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: answer ? 1 : 0,
        nextCursor: answer ? '1' : '0', hasMore: false, items: answer ? [{ kind: 'assistantText', sessionId: 'session-1',
          seq: 1, itemId: 'answer-1', turnId: 'turn-1', final: 'completed', text: 'New answer', consumedInputs: [] }] : [] };
    });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: ['answer'] }, executionOrigin: providerTransportOrigin }));
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run({ ...backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver, watchSession }),
      signal: generation.signal });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(changed).toBeTypeOf('function');
      expect(watchSession).toHaveBeenCalledOnce();
      const initialReads = execute.mock.calls.length;
      const initialStateReads = stateReads.mock.calls.length;
      const initialDeliveryReads = deliveryReads.mock.calls.length;
      expect(initialStateReads).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(execute).toHaveBeenCalledTimes(initialReads);
      expect(stateReads).toHaveBeenCalledTimes(initialStateReads);
      expect(deliveryReads).toHaveBeenCalledTimes(initialDeliveryReads);
      answer = true; changed?.();
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(bindingCount), { interval: 0 });
      expect(deliver).toHaveBeenCalledTimes(bindingCount);
      expect(stateReads.mock.calls.length).toBeGreaterThan(initialStateReads);
    } finally { generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers(); }
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('finishes the retention keyset pass before replaying invalidations from its own retirement writes (failed continuation: %s)', async failContinuation => {
    const pageSize = PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1;
    const now = 31 * 24 * 60 * 60 * 1_000;
    let persistedAt = 0;
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const generation = new AbortController();
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: generation.signal,
      now: () => persistedAt,
    });
    const created = [];
    for (let index = 0; index < pageSize * 3; index += 1) {
      const result = await store.ensure({ ...outwardObligation(),
        source: { kind: 'sessionProjection', sessionId: 'session-1', semanticItemId: `retention-${index}` },
        deliveryKey: `retention-page:${index}` });
      if (result.kind !== 'created') throw new Error('Expected retention custody fixture.');
      created.push(result.record);
    }
    created.sort((left, right) => left.custodyId.localeCompare(right.custodyId));
    for (const [index, record] of created.entries()) {
      // Retained history is excluded by age; expired rows still span two pages.
      persistedAt = index < pageSize ? now - 1 : 100;
      const settled = await store.compareAndSwap({ custodyId: record.custodyId,
        expectedRevision: record.revision,
        custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['receipt'] } });
      if (settled.kind !== 'updated') throw new Error('Expected terminal retention fixture.');
    }
    let changed: (() => void) | undefined;
    Object.assign(deliveries, { watch: (_request: unknown, listener: () => void) => {
      changed = listener;
      return { dispose() {} };
    } });
    // Persistent Collection writes deliver the same level-triggered hint as
    // foreign writes. Keep the real retirement store and page scanner beneath it.
    const forget = deliveries.forget.bind(deliveries);
    vi.spyOn(deliveries, 'forget').mockImplementation(async (rowId, input) => {
      const result = await forget(rowId, input);
      changed?.();
      return result;
    });
    const readPage = deliveries.query.bind(deliveries);
    let continuationFailed = false;
    const query = vi.spyOn(deliveries, 'query').mockImplementation(async input => {
      if (failContinuation && !continuationFailed && input.prefix?.[0] === true && input.cursor !== undefined) {
        continuationFailed = true;
        changed?.();
        throw new Error('Collection temporarily unavailable during continuation.');
      }
      return readPage(input);
    });
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run({ ...backgroundContext({ state, deliveries,
      execute: vi.fn(), executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() }), signal: generation.signal });
    try {
      await vi.advanceTimersByTimeAsync(0);
      if (failContinuation) {
        expect(continuationFailed).toBe(true);
        expect(deliveries.rows.size).toBe(pageSize * 2);
        await vi.advanceTimersByTimeAsync(999);
        expect(deliveries.rows.size).toBe(pageSize * 2);
        await vi.advanceTimersByTimeAsync(1);
      }
      await vi.waitFor(() => expect(deliveries.rows.size).toBe(pageSize), { interval: 0 });
      await vi.advanceTimersByTimeAsync(0);
      const retentionQueries = query.mock.calls.map(([input]) => input)
        .filter(input => input.prefix?.[0] === true && input.range?.upper !== undefined);
      // FIN B9: retirement writes keep the original sweep and its deadline.
      expect(retentionQueries.filter(input => input.cursor === undefined)).toHaveLength(1);
      // Data binds cursor reuse to the original range, even after recovery.
      expect(new Set(retentionQueries.map(input => input.range?.upper))).toEqual(new Set([now - 30 * 24 * 60 * 60 * 1_000]));
      const exhaustedReads = query.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(query).toHaveBeenCalledTimes(exhaustedReads);
    } finally { generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers(); }
  });

  it.each(['retention forget', 'settlement reply'] as const)(
    'delivers a newly accepted Workflow reply once and parks while a %s overlaps its wake', async boundary => {
      vi.useFakeTimers();
      vi.setSystemTime(31 * 24 * 60 * 60 * 1_000);
      const state = new MemoryCollection();
      const deliveries = new MemoryCollection();
      await seedProjectionState(state);
      const binding = bindingRow();
      const automationBindingId = 'automation-binding';
      await state.put({ ...binding, id: automationBindingId, 'binding-id': automationBindingId, 'session-id': null,
        payload: { ...binding.payload,
          target: { kind: 'automation', automationId: 'automation-1', policy: { resultDelivery: 'finalResult' } },
        },
      }, { expectedRevision: 'absent' });
      const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
        ? emptyPendingPermissionPage()
        : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 0,
          nextCursor: '0', hasMore: false, items: [] });
      const sent: string[] = [];
      const deliver = vi.fn(async (_operation: unknown, request: unknown) => {
        const { content } = ConversationDeliveryInputV1Schema.parse(request);
        sent.push(content.text);
        return { result: { kind: 'delivered', providerMessageIds: [content.text] }, executionOrigin: providerTransportOrigin };
      });
      const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
      const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
        deliveriesCollection: deliveries as never, signal: context.signal, now: () => 0 });
      const predecessor = await store.ensure(retireableControlOutwardObligation('older-reply'));
      if (predecessor.kind !== 'created') throw new Error('Expected predecessor custody');
      const predecessorId = predecessor.record.custodyId;
      let releaseHeld: () => void = () => {};
      const held = new Promise<void>(resolve => { releaseHeld = resolve; });
      let atBoundary = false;
      if (boundary === 'retention forget') {
        const settled = await store.compareAndSwap({ custodyId: predecessorId, expectedRevision: predecessor.record.revision,
          custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['previously-sent'] } });
        expect(settled.kind).toBe('updated');
        const forget = deliveries.forget.bind(deliveries);
        vi.spyOn(deliveries, 'forget').mockImplementation(async (id, request) => {
          atBoundary = true;
          await held;
          return await forget(id, request);
        });
      } else {
        const put = deliveries.put.bind(deliveries);
        vi.spyOn(deliveries, 'put').mockImplementation(async (value, request) => {
          const saved = await put(value, request);
          if (saved.rowId === predecessorId && isChannelStateJsonRecord(value.payload) && value.payload.state === 'delivered') {
            atBoundary = true;
            await held;
          }
          return saved;
        });
      }
      const query = vi.spyOn(deliveries, 'query');
      const supervisor = createConversationOutwardDeliverySupervisor();
      const running = supervisor.run(context);
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(atBoundary).toBe(true);
        const priorSends = boundary === 'retention forget' ? [] : ['retained body'];
        expect(sent).toEqual(priorSends);
        const accepted = await deliverConversationAutomationResultForInvocation({
          v: 1, handoffId: 'workflow-handoff', runId: 'run-1', automationId: 'automation-1',
          source: { kind: 'automationResult', automationRunId: 'run-1', resultId: 'workflow-handoff',
            automationId: 'automation-1', resultDelivery: 'finalResult' },
          result: { v: 1, kind: 'text', text: 'Workflow reply' },
          opaqueContext: { v: 1, kind: 'conversationAutomationResultDelivery', connectionId: 'connection-1',
            bindingId: automationBindingId, bindingRevision: 1, connectionAuthorityEpoch: 4, bindingAuthorityEpoch: 7,
            endpoint, reply: { providerMessageId: 'workflow-input' }, linkPreviewPolicy: 'suppress' },
        }, { ...context, caller: { kind: 'automationRun', automationId: 'automation-1', runId: 'run-1', cause: {
          kind: 'conversation', occurrenceKey: 'a'.repeat(43) as Extract<NonNullable<Extract<PluginInvocationContext['caller'],
            { kind: 'automationRun' }>['cause']>, { kind: 'conversation' }>['occurrenceKey'], occurredAt: Date.now(),
        } } });
        if (accepted.kind !== 'accepted') throw new Error('Expected accepted Workflow reply: ' + JSON.stringify(accepted));
        releaseHeld();
        await vi.advanceTimersByTimeAsync(0);
        expect(deliveries.rows.get(accepted.custodyId)?.value.payload).toMatchObject({ state: 'delivered' });
        expect(sent).toEqual([...priorSends, 'Workflow reply']);
        const idleReads = query.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(query).toHaveBeenCalledTimes(idleReads);
        expect(sent).toEqual([...priorSends, 'Workflow reply']);
      } finally {
        releaseHeld();
        await supervisor.dispose();
        await running;
        vi.useRealTimers();
      }
    },
  );

  it.each([true, false])(
    'preserves a Workflow reply across binding rediscovery when custody is present: %s', async hasReply => {
      vi.useFakeTimers();
      vi.setSystemTime(1_700_000_000_000);
      const state = new MemoryCollection();
      const deliveries = new MemoryCollection();
      await state.put(connectionRow(), { expectedRevision: 'absent' });
      const binding = bindingRow();
      const bindingId = 'automation-binding';
      await state.put({ ...binding, id: bindingId, 'binding-id': bindingId, 'session-id': null,
        payload: { ...binding.payload,
          target: { kind: 'automation', automationId: 'automation-1', policy: { resultDelivery: 'finalResult' } },
        },
      }, { expectedRevision: 'absent' });
      const watchState = state.watch.bind(state);
      vi.spyOn(state, 'watch').mockImplementation((request, next) => watchState(request, notice => {
        next(notice.kind === 'changed' ? { ...notice, rowIds: [bindingId] } : notice);
      }));
      const watchDeliveries = deliveries.watch.bind(deliveries);
      let resetWillCoverAdmission = false;
      vi.spyOn(deliveries, 'watch').mockImplementation((request, next) => watchDeliveries(request, notice => {
        if (!resetWillCoverAdmission) next(notice);
      }));
      let releaseRead: () => void = () => {};
      const heldRead = new Promise<void>(resolve => { releaseRead = resolve; });
      const deliver = vi.fn(async () => ({
        result: { kind: 'delivered', providerMessageIds: ['workflow-receipt'] }, executionOrigin: providerTransportOrigin,
      }));
      const context = backgroundContext({ state, deliveries, execute: vi.fn(),
        executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
      const stateQueries = vi.spyOn(state, 'query');
      const deliveryQueries = vi.spyOn(deliveries, 'query');
      const supervisor = createConversationOutwardDeliverySupervisor();
      const running = supervisor.run(context);
      try {
        await vi.advanceTimersByTimeAsync(0);
        const get = state.get.bind(state);
        let targetedReadStarted = false;
        vi.spyOn(state, 'get').mockImplementation(async rowId => {
          if (rowId === bindingId && !targetedReadStarted) {
            targetedReadStarted = true;
            await heldRead;
          }
          return get(rowId);
        });
        await state.put({ ...binding, id: bindingId, 'binding-id': bindingId, 'session-id': null,
          payload: { ...binding.payload,
            target: { kind: 'automation', automationId: 'automation-1', policy: { resultDelivery: 'finalResult' } },
          },
        }, { expectedRevision: 1 });
        await vi.advanceTimersByTimeAsync(0);
        expect(targetedReadStarted).toBe(true);
        let custodyId: string | undefined;
        if (hasReply) {
          // The reset is the only wake that reports the newly admitted row.
          resetWillCoverAdmission = true;
          const accepted = await deliverConversationAutomationResultForInvocation({
            v: 1, handoffId: 'workflow-handoff', runId: 'run-1', automationId: 'automation-1',
            source: { kind: 'automationResult', automationRunId: 'run-1', resultId: 'workflow-handoff',
              automationId: 'automation-1', resultDelivery: 'finalResult' },
            result: { v: 1, kind: 'text', text: 'Workflow reply' },
            opaqueContext: { v: 1, kind: 'conversationAutomationResultDelivery', connectionId: 'connection-1',
              bindingId, bindingRevision: 1, connectionAuthorityEpoch: 4, bindingAuthorityEpoch: 7,
              endpoint, reply: { providerMessageId: 'workflow-input' }, linkPreviewPolicy: 'suppress' },
          }, { ...context, caller: { kind: 'automationRun', automationId: 'automation-1', runId: 'run-1', cause: {
            kind: 'conversation', occurrenceKey: 'a'.repeat(43) as Extract<NonNullable<Extract<PluginInvocationContext['caller'],
              { kind: 'automationRun' }>['cause']>, { kind: 'conversation' }>['occurrenceKey'], occurredAt: Date.now(),
          } } });
          resetWillCoverAdmission = false;
          if (accepted.kind !== 'accepted') throw new Error('Expected accepted Workflow reply: ' + JSON.stringify(accepted));
          custodyId = accepted.custodyId;
        }
        const scansBeforeReset = deliveryQueries.mock.calls.length;
        state.resetObservation();
        await vi.advanceTimersByTimeAsync(0);
        expect(deliveryQueries.mock.calls.length).toBeGreaterThan(scansBeforeReset);
        expect(deliver).not.toHaveBeenCalled();
        const scansBeforeRelease = deliveryQueries.mock.calls.length;
        releaseRead();
        await vi.advanceTimersByTimeAsync(0);
        if (custodyId !== undefined) {
          expect(deliveries.rows.get(custodyId)?.value.payload).toMatchObject({ state: 'delivered' });
          expect(deliver).toHaveBeenCalledOnce();
        } else {
          expect(deliveryQueries).toHaveBeenCalledTimes(scansBeforeRelease);
          expect(deliver).not.toHaveBeenCalled();
        }
        const idleStateReads = stateQueries.mock.calls.length;
        const idleDeliveryReads = deliveryQueries.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(stateQueries).toHaveBeenCalledTimes(idleStateReads);
        expect(deliveryQueries).toHaveBeenCalledTimes(idleDeliveryReads);
      } finally {
        releaseRead();
        await supervisor.dispose();
        await running;
        vi.useRealTimers();
      }
    },
  );

  it('discovers ready custody arriving behind an exhausted scan without waiting for an unrelated future retry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: generation.signal, now: () => Date.now() });
    const old = await store.ensure(outwardObligation());
    if (old.kind !== 'created') throw new Error('Expected future retry fixture.');
    const retryAt = Date.now() + 50_000;
    const deferred = await store.compareAndSwap({ custodyId: old.record.custodyId,
      expectedRevision: old.record.revision,
      custody: { state: 'retryDue', attemptCount: 1, providerMessageIds: [], retryNotBefore: retryAt } });
    if (deferred.kind !== 'updated') throw new Error('Expected deferred custody fixture.');
    let changed: (() => void) | undefined;
    Object.assign(deliveries, { watch: (_request: unknown, listener: () => void) => {
      changed = listener; return { dispose() {} };
    } });
    const readPage = deliveries.query.bind(deliveries);
    let newCustodyId: string | undefined;
    vi.spyOn(deliveries, 'query').mockImplementation(async input => {
      if (input.prefix?.[0] === true && newCustodyId === undefined) {
        const added = await store.ensure({ ...outwardObligation(), deliveryKey: 'new-ready-during-scan',
          source: { kind: 'sessionProjection', sessionId: 'session-1', semanticItemId: 'new-ready' } });
        if (added.kind !== 'created') throw new Error('Expected concurrently admitted ready custody.');
        newCustodyId = added.record.custodyId;
        changed?.();
      }
      return readPage(input);
    });
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage()
      : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1', scannedThroughSeq: 0,
        nextCursor: '0', hasMore: false, items: [] });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: ['new-ready-receipt'] },
      executionOrigin: providerTransportOrigin }));
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run({ ...backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver }), signal: generation.signal });
    try {
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(newCustodyId).toBeTypeOf('string'), { interval: 0 });
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1), { interval: 0 });
      if (newCustodyId === undefined) throw new Error('Expected newly admitted custody.');
      const admittedCustodyId = newCustodyId;
      await vi.waitFor(() => expect(deliveries.rows.get(admittedCustodyId)?.value.payload).toMatchObject({ state: 'delivered' }), { interval: 0 });
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(deliveries.rows.get(old.record.custodyId)?.value).toMatchObject({ 'retry-not-before': retryAt, payload: { state: 'retryDue' } });
      await vi.advanceTimersByTimeAsync(49_999);
      expect(deliver).toHaveBeenCalledTimes(1);
    } finally { generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers(); }
  });

  it('delivers a different Workflow reply that reuses an earlier local batch cursor after reset', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const binding = bindingRow();
    const bindingId = 'automation-binding';
    await state.put({ ...binding, id: bindingId, 'binding-id': bindingId, 'session-id': null,
      payload: { ...binding.payload,
        target: { kind: 'automation', automationId: 'automation-1', policy: { resultDelivery: 'finalResult' } },
      },
    }, { expectedRevision: 'absent' });
    const reservation = await finalizingReservationRow();
    await state.put({ id: 'connection-identity-key', 'record-kind': 'connection-identity-key', v: 1,
      'created-at': 0, 'updated-at': 0,
      payload: { connectionIdentityKey: FINALIZING_CONNECTION_IDENTITY_KEY },
    }, { expectedRevision: 'absent' });
    await state.put(finalizingConnectionRow(), { expectedRevision: 'absent' });
    await state.put(reservation, { expectedRevision: 'absent' });
    await state.put(finalizingBindingRow(), { expectedRevision: 'absent' });
    const deliver = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['workflow-receipt'] }, executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({ state, deliveries, execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: context.signal, now: Date.now });
    const old = await store.ensure(finalizingOutwardObligation());
    if (old.kind !== 'created') throw new Error('Expected custody for connection finalization.');
    const watch = deliveries.watch.bind(deliveries);
    const retryNoticeCursors: number[] = [];
    vi.spyOn(deliveries, 'watch').mockImplementation((request, next) => watch(request, notice => {
      if ('index' in request && request.index === CHANNEL_DELIVERIES_INDEX_ID.byRetryDue && notice.kind === 'changed') {
        retryNoticeCursors.push(notice.changeCursor);
      }
      next(notice);
    }));
    const batch = deliveries.batch.bind(deliveries);
    let releaseBatch: () => void = () => {};
    const heldBatch = new Promise<void>(resolve => { releaseBatch = resolve; });
    let oldBatchCursor: number | undefined;
    vi.spyOn(deliveries, 'batch').mockImplementation(async operations => {
      const result = await batch(operations);
      if (result.status === 'updated' && result.results.some(row => row.rowId === old.record.custodyId)) {
        oldBatchCursor = result.changeCursor;
        await heldBatch;
      }
      return result;
    });
    const query = vi.spyOn(deliveries, 'query');
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run(context);
    try {
      await vi.waitFor(() => expect(oldBatchCursor).toBeTypeOf('number'));
      if (oldBatchCursor === undefined) throw new Error('Expected a local settlement batch.');
      expect(retryNoticeCursors).toEqual([oldBatchCursor]);
      releaseBatch();
      await vi.waitFor(() => expect(state.rows.get(FINALIZING_CONNECTION_ID)?.deleted).toBe(true));
      await vi.advanceTimersByTimeAsync(0);
      expect(deliveries.rows.get(old.record.custodyId)?.value.payload).toMatchObject({ state: 'notSent' });
      expect(deliver).not.toHaveBeenCalled();

      const reusedCursor = oldBatchCursor;
      deliveries.resetObservation(reusedCursor - 1);
      await vi.advanceTimersByTimeAsync(0);
      const accepted = await deliverConversationAutomationResultForInvocation({
        v: 1, handoffId: 'workflow-handoff', runId: 'run-1', automationId: 'automation-1',
        source: { kind: 'automationResult', automationRunId: 'run-1', resultId: 'workflow-handoff',
          automationId: 'automation-1', resultDelivery: 'finalResult' },
        result: { v: 1, kind: 'text', text: 'Workflow reply' },
        opaqueContext: { v: 1, kind: 'conversationAutomationResultDelivery', connectionId: 'connection-1',
          bindingId, bindingRevision: 1, connectionAuthorityEpoch: 4, bindingAuthorityEpoch: 7,
          endpoint, reply: { providerMessageId: 'workflow-input' }, linkPreviewPolicy: 'suppress' },
      }, { ...context, caller: { kind: 'automationRun', automationId: 'automation-1', runId: 'run-1', cause: {
        kind: 'conversation', occurrenceKey: 'a'.repeat(43) as Extract<NonNullable<Extract<PluginInvocationContext['caller'],
          { kind: 'automationRun' }>['cause']>, { kind: 'conversation' }>['occurrenceKey'], occurredAt: Date.now(),
      } } });
      if (accepted.kind !== 'accepted') throw new Error('Expected accepted Workflow reply: ' + JSON.stringify(accepted));
      expect(retryNoticeCursors.slice(0, 2)).toEqual([reusedCursor, reusedCursor]);
      await vi.advanceTimersByTimeAsync(0);
      expect(deliveries.rows.get(accepted.custodyId)?.value.payload).toMatchObject({ state: 'delivered' });
      expect(deliver).toHaveBeenCalledOnce();
      const idleReads = query.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(query).toHaveBeenCalledTimes(idleReads);
      expect(deliver).toHaveBeenCalledOnce();
    } finally {
      releaseBatch();
      await supervisor.dispose();
      await running;
      vi.useRealTimers();
    }
  });

  it('retires known terminal custody at the exact thirty-day cutoff while preserving ambiguity', async () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1_000;
    const terminalAt = 100;
    const resolvedAt = 200;
    let persistedAt = 0;
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const signal = new AbortController().signal;
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal,
      now: () => persistedAt,
    });
    const createTerminal = async (
      controlId: string,
      custody: Readonly<Record<string, unknown>>,
    ) => {
      const created = await store.ensure({
        ...outwardObligation(),
        source: { kind: 'controlResponse', controlId, controlKind: 'recovery' },
        deliveryKey: `retention:${controlId}`,
      });
      if (created.kind !== 'created') throw new Error(`Expected ${controlId} custody creation.`);
      persistedAt = terminalAt;
      const settled = await store.compareAndSwap({
        custodyId: created.record.custodyId,
        expectedRevision: created.record.revision,
        custody: custody as never,
      });
      if (settled.kind !== 'updated') throw new Error(`Expected ${controlId} custody settlement.`);
      return settled.record;
    };
    const delivered = await createTerminal('retention-delivered', {
      state: 'delivered', attemptCount: 1, providerMessageIds: ['provider-1'],
    });
    const transitionedCandidate = await createTerminal('retention-transitioned', {
      state: 'delivered', attemptCount: 1, providerMessageIds: ['provider-transition'],
    });
    persistedAt = resolvedAt;
    const transitioned = await store.compareAndSwap({
      custodyId: transitionedCandidate.custodyId,
      expectedRevision: transitionedCandidate.revision,
      custody: { state: 'connectionDeleted', attemptCount: 1, providerMessageIds: [] },
    });
    if (transitioned.kind !== 'updated') throw new Error('Expected terminal-state transition.');
    const notDelivered = await createTerminal('retention-not-delivered', {
      state: 'notDelivered', attemptCount: 1, providerMessageIds: [],
    });
    await createTerminal('retention-partial', {
      state: 'partial', attemptCount: 1, providerMessageIds: ['provider-2'], failedChunk: 1,
    });
    await createTerminal('retention-unknown', {
      state: 'outcomeUnknown', attemptCount: 1, providerMessageIds: [],
    });
    const resolvedCandidate = await createTerminal('retention-resolved', {
      state: 'partial', attemptCount: 1, providerMessageIds: ['provider-3'], failedChunk: 1,
    });
    persistedAt = resolvedAt;
    const resolved = await store.compareAndSwap({
      custodyId: resolvedCandidate.custodyId,
      expectedRevision: resolvedCandidate.revision,
      custody: {
        state: 'resolvedAccepted',
        attemptCount: 1,
        providerMessageIds: ['provider-3'],
        failedChunk: 1,
      },
    });
    if (resolved.kind !== 'updated') throw new Error('Expected ambiguity resolution.');

    const execute = vi.fn(async (action: string) => {
      if (action === 'session.transcript.get') throw new Error('No binding should be projected.');
      throw new Error(`Unexpected Action ${action}`);
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn();
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
    });

    await runConversationOutwardDeliveryCycle({
      context,
      now: () => terminalAt + THIRTY_DAYS_MS - 1,
    });
    expect(await deliveries.get(delivered.custodyId)).not.toBeNull();
    expect(await deliveries.get(notDelivered.custodyId)).not.toBeNull();

    await runConversationOutwardDeliveryCycle({
      context,
      now: () => terminalAt + THIRTY_DAYS_MS,
    });
    expect(await deliveries.get(delivered.custodyId)).toBeNull();
    expect(deliveries.rows.get(delivered.custodyId)).toBeUndefined();
    expect(await deliveries.get(transitioned.record.custodyId)).toBeNull();
    expect(deliveries.rows.get(transitioned.record.custodyId)).toBeUndefined();
    expect(await deliveries.get(notDelivered.custodyId)).toBeNull();
    expect(deliveries.rows.get(notDelivered.custodyId)).toBeUndefined();
    expect(await deliveries.get(resolved.record.custodyId)).not.toBeNull();
    expect([...deliveries.rows.values()].filter((row) => row.deleted !== true).map((row) => (
      (row.value.payload as Readonly<Record<string, unknown>>).state
    ))).toEqual(expect.arrayContaining(['partial', 'outcomeUnknown', 'resolvedAccepted']));

    await runConversationOutwardDeliveryCycle({
      context,
      now: () => resolvedAt + THIRTY_DAYS_MS,
    });
    expect(await deliveries.get(resolved.record.custodyId)).toBeNull();
    expect(deliveries.rows.get(resolved.record.custodyId)).toBeUndefined();
    expect([...deliveries.rows.values()].filter((row) => row.deleted !== true).map((row) => (
      (row.value.payload as Readonly<Record<string, unknown>>).state
    ))).toEqual(expect.arrayContaining(['partial', 'outcomeUnknown']));
  });

  it('retires deleted-connection terminal custody at thirty days without mutating non-terminal custody on an unplaced runtime', async () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1_000;
    const terminalAt = 100;
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const connection = await state.put(connectionRow(), { expectedRevision: 'absent' });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: new AbortController().signal,
      now: () => terminalAt,
    });
    const created = await store.ensure(outwardObligation());
    if (created.kind !== 'created') throw new Error('Expected terminal custody fixture.');
    const terminal = await store.compareAndSwap({
      custodyId: created.record.custodyId,
      expectedRevision: created.record.revision,
      custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['provider-1'] },
    });
    if (terminal.kind !== 'updated') throw new Error('Expected terminal custody settlement.');
    const unsettled = [];
    for (const custody of [
      { state: 'ready', attemptCount: 0, providerMessageIds: [] },
      { state: 'attempting', attemptId: 'stale-attempt',  attemptCount: 1, providerMessageIds: [] },
      { state: 'outcomeUnknown', attemptCount: 1, providerMessageIds: [] },
    ] as const) {
      const admitted = await store.ensure(retireableControlOutwardObligation(`deleted-connection-${custody.state}`));
      if (admitted.kind !== 'created') throw new Error('Expected non-terminal custody fixture.');
      const updated = await store.compareAndSwap({
        custodyId: admitted.record.custodyId,
        expectedRevision: admitted.record.revision,
        custody,
      });
      if (updated.kind !== 'updated') throw new Error('Expected non-terminal custody state.');
      expect(updated.record.custody).toEqual(custody);
      unsettled.push(structuredClone(await deliveries.get(updated.record.custodyId)));
    }
    await state.delete(connection.rowId, { expectedRevision: connection.revision });
    expect(await state.get(connection.rowId)).toBeNull();
    const execute = vi.fn();
    const providerOperation = vi.fn();
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: providerOperation,
      executionRouting: { ...getPluginMachineExecutionRouting(providerTransportOrigin), pluginId: 'happier.channels', machineId: 'foreign-machine' },
    });
    const before = structuredClone([...deliveries.rows]);
    await runConversationOutwardDeliveryCycle({ context, now: () => terminalAt + THIRTY_DAYS_MS - 1 });
    expect([...deliveries.rows]).toEqual(before);
    await runConversationOutwardDeliveryCycle({ context, now: () => terminalAt + THIRTY_DAYS_MS });
    for (const row of unsettled) {
      if (row === null) throw new Error('Expected retained non-terminal row.');
      expect(await deliveries.get(row.rowId)).toEqual(row);
    }
    expect(execute).not.toHaveBeenCalled();
    expect(providerOperation).not.toHaveBeenCalled();
    expect(await deliveries.get(terminal.record.custodyId)).toBeNull();
    expect(deliveries.rows.get(terminal.record.custodyId)).toBeUndefined();
  });

  it('forgets expired control responses even while their ingress source remains retained', async () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1_000;
    let persistedAt = 100;
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    // The approved outward window also bounds dedupe, independently of source retention.
    await state.put({
      id: 'ingress-census-1',
      'record-kind': 'ingress-census',
      v: 1,
      'connection-id': 'connection-1',
      'created-at': 0,
      'updated-at': 0,
      payload: {},
    }, { expectedRevision: 'absent' });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: new AbortController().signal,
      now: () => persistedAt,
    });
    const settleTerminal = async (controlId: string) => {
      const created = await store.ensure(retireableControlOutwardObligation(controlId));
      if (created.kind !== 'created') throw new Error('Expected retained custody fixture.');
      const settled = await store.compareAndSwap({
        custodyId: created.record.custodyId,
        expectedRevision: created.record.revision,
        custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['provider-1'] },
      });
      if (settled.kind !== 'updated') throw new Error('Expected terminal custody fixture.');
      return settled.record;
    };
    const retained = await settleTerminal('ingress-census-1');
    const unreachable = await settleTerminal('ingress-census-gone');

    persistedAt += THIRTY_DAYS_MS;
    await runConversationOutwardDeliveryCycle({
      context: backgroundContext({
        state,
        deliveries,
        execute: vi.fn(async () => { throw new Error('Unexpected Action.'); }),
        executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
      }),
      now: () => persistedAt,
    });

    expect(await deliveries.get(retained.custodyId)).toBeNull();
    expect(deliveries.rows.get(retained.custodyId)).toBeUndefined();
    expect(await deliveries.get(unreachable.custodyId)).toBeNull();
    expect(deliveries.rows.get(unreachable.custodyId)).toBeUndefined();
  });

  it('forgets already-selected outward retention rows directly at their exact live revisions', async () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1_000;
    let persistedAt = 100;
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection({ maxBatchRows: 2 });
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: new AbortController().signal,
      now: () => persistedAt,
    });
    const records = await Promise.all(['batch-1', 'batch-2', 'batch-3'].map(async (controlId) => {
      const created = await store.ensure({
        ...outwardObligation(),
        source: { kind: 'controlResponse', controlId, controlKind: 'recovery' },
        deliveryKey: `retention:${controlId}`,
      });
      if (created.kind !== 'created') throw new Error('Expected retained custody fixture.');
      const settled = await store.compareAndSwap({
        custodyId: created.record.custodyId,
        expectedRevision: created.record.revision,
        custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['provider-1'] },
      });
      if (settled.kind !== 'updated') throw new Error('Expected terminal custody fixture.');
      return settled.record;
    }));
    const forget = deliveries.forget.bind(deliveries);
    const forgotten: Array<Readonly<{ rowId: string; expectedRevision: number }>> = [];
    deliveries.forget = async (rowId, input) => {
      forgotten.push({ rowId, expectedRevision: input.expectedRevision });
      return await forget(rowId, input);
    };

    persistedAt += THIRTY_DAYS_MS;
    await runConversationOutwardDeliveryCycle({
      context: backgroundContext({
        state,
        deliveries,
        execute: vi.fn(async () => { throw new Error('Unexpected Action.'); }),
        executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
      }),
      now: () => persistedAt,
    });

    expect(forgotten).toEqual(expect.arrayContaining(records.map((record) => ({
      rowId: record.custodyId,
      expectedRevision: record.revision,
    }))));
    expect(records.every((record) => !deliveries.rows.has(record.custodyId))).toBe(true);
  });

  it('forgets an expired terminal permission wait while preserving the pending request owner', async () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1_000;
    let persistedAt = 0;
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    await state.put(approvalBindingRow(), { expectedRevision: 'absent' });
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') {
        return {
          requests: [pendingPermissionRequest({
            requestId: 'permission-request-1',
            turnId: 'turn-1',
            createdAtMs: 100,
            allowedScopes: ['request'],
          })],
          truncated: false,
          nextCursor: null,
        };
      }
      if (action === 'session.transcript.get') {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 0,
          hasMore: false,
          items: [],
        };
      }
      throw new Error(`Unexpected Action ${action}`);
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn();
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => persistedAt,
    });
    const admitted = await store.ensure(permissionWaitOutwardObligation());
    if (admitted.kind !== 'created') throw new Error('Expected permission-wait custody fixture.');
    const terminal = await store.compareAndSwap({
      custodyId: admitted.record.custodyId,
      expectedRevision: admitted.record.revision,
      custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['provider-1'] },
    });
    if (terminal.kind !== 'updated') throw new Error('Expected terminal permission-wait custody.');

    persistedAt = THIRTY_DAYS_MS;
    await runConversationOutwardDeliveryCycle({ context, now: () => persistedAt });

    expect(await deliveries.get(terminal.record.custodyId)).toBeNull();
    expect(deliveries.rows.get(terminal.record.custodyId)).toBeUndefined();
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();
  });

  it('forgets Session and Automation custody at the approved window and retains it before cutoff', async () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1_000;
    let persistedAt = 0;
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const context = backgroundContext({
      state,
      deliveries,
      execute: vi.fn(async (action: string) => {
        if (action === 'session.transcript.get') throw new Error('projection remains unavailable');
        throw new Error(`Unexpected Action ${action}`);
      }),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => persistedAt,
    });
    const obligations = [outwardObligation(), heldAutomationOutwardObligation()];
    const records = [];
    for (const obligation of obligations) {
      const admitted = await store.ensure(obligation);
      if (admitted.kind !== 'created') throw new Error('Expected retained custody fixture.');
      const terminal = await store.compareAndSwap({
        custodyId: admitted.record.custodyId,
        expectedRevision: admitted.record.revision,
        custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['provider-1'] },
      });
      if (terminal.kind !== 'updated') throw new Error('Expected terminal retained custody.');
      records.push(terminal.record);
    }

    persistedAt = THIRTY_DAYS_MS - 1;
    await runConversationOutwardDeliveryCycle({ context, now: () => persistedAt });
    for (const record of records) expect(await deliveries.get(record.custodyId)).not.toBeNull();

    persistedAt = THIRTY_DAYS_MS;
    await runConversationOutwardDeliveryCycle({ context, now: () => persistedAt });

    for (const record of records) {
      expect(await deliveries.get(record.custodyId)).toBeNull();
      expect(deliveries.rows.get(record.custodyId)).toBeUndefined();
    }
  });

  it('rediscovers remaining live retention rows after a crash between direct forgets', async () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1_000;
    let persistedAt = 0;
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection({ failForgetAt: 2 });
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const context = backgroundContext({
      state,
      deliveries,
      execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => persistedAt,
    });
    const records = [];
    for (const controlId of ['crash-a', 'crash-b', 'crash-c']) {
      const admitted = await store.ensure(retireableControlOutwardObligation(controlId));
      if (admitted.kind !== 'created') throw new Error('Expected retained control custody.');
      const terminal = await store.compareAndSwap({
        custodyId: admitted.record.custodyId,
        expectedRevision: admitted.record.revision,
        custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['provider-1'] },
      });
      if (terminal.kind !== 'updated') throw new Error('Expected terminal control custody.');
      records.push(terminal.record);
    }

    persistedAt = THIRTY_DAYS_MS;
    await runConversationOutwardDeliveryCycle({ context, now: () => persistedAt });
    expect(records.filter((record) => deliveries.rows.has(record.custodyId))).toHaveLength(2);

    // The failed and not-yet-attempted rows remain live in the canonical due
    // index. A fresh supervisor pass needs no tombstone receipt or sweep log to
    // find and retire them.
    await runConversationOutwardDeliveryCycle({ context, now: () => persistedAt });
    for (const record of records) expect(deliveries.rows.has(record.custodyId)).toBe(false);
  });

  it.each([false, true])('keeps retention reads at the deadline while healthy delivery writes continue (empty start: %s)', async emptyStart => {
    const window = 30 * 24 * 60 * 60 * 1_000;
    const terminalAt = window + 100;
    vi.useFakeTimers();
    vi.setSystemTime(terminalAt);
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const generation = new AbortController();
    const context = { ...backgroundContext({ state, deliveries, execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() }), signal: generation.signal };
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: generation.signal, now: () => Date.now() });
    const settle = async (key: string) => {
      const created = await store.ensure(retireableControlOutwardObligation(key));
      if (created.kind !== 'created') throw new Error('Expected new healthy delivery.');
      const settled = await store.compareAndSwap({ custodyId: created.record.custodyId,
        expectedRevision: created.record.revision,
        custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['receipt'] } });
      if (settled.kind !== 'updated') throw new Error('Expected healthy terminal delivery.');
      return settled.record;
    };
    let first = emptyStart ? undefined : await settle('first-retained-delivery');
    const query = vi.spyOn(deliveries, 'query');
    const retentionReads = () => query.mock.calls.filter(([input]) => input.prefix?.[0] === true).length;
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      if (emptyStart) {
        first = await settle('first-retained-delivery');
        await vi.advanceTimersByTimeAsync(0);
      }
      if (first === undefined) throw new Error('Expected the first retained delivery.');
      const initialReads = retentionReads();
      expect(initialReads).toBeGreaterThan(0);
      const recent = [];
      for (let index = 0; index < 3; index += 1) {
        await vi.advanceTimersByTimeAsync(1_000);
        recent.push(await settle(`healthy-delivery-${index}`));
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(retentionReads()).toBe(initialReads);
      await vi.advanceTimersByTimeAsync(terminalAt + window - Date.now());
      expect(await deliveries.get(first.custodyId)).toBeNull();
      expect(retentionReads()).toBeGreaterThan(initialReads);
      for (const record of recent) expect(await deliveries.get(record.custodyId)).not.toBeNull();
    } finally {
      generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers();
    }
  });

  it('does no retention reads for live retry writes after terminal history is empty', async () => {
    const window = 30 * 24 * 60 * 60 * 1_000;
    vi.useFakeTimers();
    vi.setSystemTime(window + 100);
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const generation = new AbortController();
    const context = { ...backgroundContext({ state, deliveries, execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() }), signal: generation.signal };
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: generation.signal, now: () => Date.now() });
    const created = await store.ensure(retireableControlOutwardObligation('live-retry-before-terminal'));
    if (created.kind !== 'created') throw new Error('Expected live delivery.');
    const deferred = await store.compareAndSwap({ custodyId: created.record.custodyId,
      expectedRevision: created.record.revision, custody: { state: 'retryDue', attemptCount: 1,
        retryNotBefore: Date.now() + window, providerMessageIds: [] } });
    if (deferred.kind !== 'updated') throw new Error('Expected future retry.');
    let record = deferred.record;
    const query = vi.spyOn(deliveries, 'query');
    const retentionReads = () => query.mock.calls.filter(([input]) => input.prefix?.[0] === true).length;
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      const initialReads = retentionReads();
      for (let index = 0; index < 3; index += 1) {
        await vi.advanceTimersByTimeAsync(1_000);
        const updated = await store.compareAndSwap({ custodyId: record.custodyId,
          expectedRevision: record.revision, custody: { state: 'retryDue', attemptCount: index + 2,
            retryNotBefore: Date.now() + window, providerMessageIds: [] } });
        if (updated.kind !== 'updated') throw new Error('Expected live retry update.');
        record = updated.record;
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(retentionReads() - initialReads).toBe(0);
      const settledAt = Date.now();
      const settled = await store.compareAndSwap({ custodyId: record.custodyId,
        expectedRevision: record.revision, custody: { state: 'delivered', attemptCount: 4,
          providerMessageIds: ['receipt'] } });
      expect(settled.kind).toBe('updated');
      await vi.advanceTimersByTimeAsync(0);
      expect(retentionReads()).toBeGreaterThan(initialReads);
      await vi.advanceTimersByTimeAsync(settledAt + window - Date.now());
      expect(await deliveries.get(record.custodyId)).toBeNull();
    } finally {
      generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers();
    }
  });

  it('selects expired terminal rows before reading their bodies and reads one future deadline anchor', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const signal = new AbortController().signal;
    let persistedAt = 0;
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal, now: () => persistedAt });
    const count = PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 + 2;
    for (let index = 0; index < count; index += 1) {
      persistedAt = index < 2 ? 100 : 201;
      const created = await store.ensure(retireableControlOutwardObligation(`age-selection-${index}`));
      if (created.kind !== 'created') throw new Error('Expected retention fixture.');
      await store.compareAndSwap({ custodyId: created.record.custodyId, expectedRevision: created.record.revision,
        custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['receipt'] } });
    }
    const query = vi.spyOn(deliveries, 'query');
    const scanner = createConversationOutwardDeliveryCollectionScanner({ deliveriesCollection: deliveries as never, signal });
    const page = await scanner.scanRetention({ cutoff: 200, limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 });
    expect(page.kind).toBe('ready');
    if (page.kind !== 'ready') throw new Error('Expected retained custody selection.');
    expect(page.records).toHaveLength(2);
    const returnedRows = (await Promise.all(query.mock.results.map(result => result.value))).reduce((count, page) => count + page.rows.length, 0);
    expect(returnedRows).toBe(3);
    expect(page.nextCursor).toBeUndefined();
    expect(page.earliestRetainedUpdatedAt).toBe(201);
  });

  it('does not restart an exhausted retention sweep before the earliest retained row can age out', async () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1_000;
    // A wall clock already past one whole window: the scanner answers a cutoff
    // before the epoch with an empty page and never reaches the index at all.
    const terminalAt = THIRTY_DAYS_MS + 100;
    let persistedAt = THIRTY_DAYS_MS;
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const context = backgroundContext({
      state,
      deliveries,
      execute: vi.fn(async () => { throw new Error('Unexpected Action.'); }),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => persistedAt,
    });
    const created = await store.ensure(retireableControlOutwardObligation('paced-retention'));
    if (created.kind !== 'created') throw new Error('Expected retained custody fixture.');
    persistedAt = terminalAt;
    const settled = await store.compareAndSwap({
      custodyId: created.record.custodyId,
      expectedRevision: created.record.revision,
      custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['provider-1'] },
    });
    if (settled.kind !== 'updated') throw new Error('Expected terminal custody fixture.');

    // Only the retention arm of the shared terminal index is counted; live
    // redrive scans the same index under the non-terminal prefix every wake.
    const query = deliveries.query.bind(deliveries);
    let retentionScans = 0;
    deliveries.query = (async (request: Parameters<typeof query>[0]) => {
      if (request.index === CHANNEL_DELIVERIES_INDEX_ID.byTerminalUpdatedAt && request.range?.upper !== undefined) {
        retentionScans += 1;
      }
      return await query(request);
    }) as typeof query;

    const exhausted = await runConversationOutwardDeliveryCycle({
      context,
      now: () => terminalAt + 1,
    });
    expect(retentionScans).toBe(1);
    expect(await deliveries.get(settled.record.custodyId)).not.toBeNull();

    // Nothing in the Account can have crossed the window one wake later, so the
    // exhausted pass must not walk the whole terminal index again.
    const paced = await runConversationOutwardDeliveryCycle({
      context,
      now: () => terminalAt + 1_000,
      ...(exhausted.nextRetentionSweep === undefined
        ? {}
        : { retentionSweep: exhausted.nextRetentionSweep }),
    });
    expect(retentionScans).toBe(1);

    // Positive twin: the deadline is the retained row's own eligibility, so
    // reclamation still happens on the first wake at that exact cutoff.
    await runConversationOutwardDeliveryCycle({
      context,
      now: () => terminalAt + THIRTY_DAYS_MS,
      ...(paced.nextRetentionSweep === undefined
        ? {}
        : { retentionSweep: paced.nextRetentionSweep }),
    });
    expect(retentionScans).toBe(2);
    expect(await deliveries.get(settled.record.custodyId)).toBeNull();
  });

  it('retains a terminal row after a direct-forget failure and retries at the recovery deadline', async () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1_000;
    let persistedAt = 0;
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection({ failForgetAt: 1 });
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const context = backgroundContext({
      state,
      deliveries,
      execute: vi.fn(async () => { throw new Error('Unexpected Action.'); }),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => persistedAt,
    });
    const created = await store.ensure(retireableControlOutwardObligation('cas-loss-retention'));
    if (created.kind !== 'created') throw new Error('Expected retained custody fixture.');
    persistedAt = 100;
    const settled = await store.compareAndSwap({
      custodyId: created.record.custodyId,
      expectedRevision: created.record.revision,
      custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['provider-1'] },
    });
    if (settled.kind !== 'updated') throw new Error('Expected terminal custody fixture.');

    // A failed forget retains the row and uses the existing recovery deadline,
    // rather than the normal retention horizon or an immediate hot loop.
    const lost = await runConversationOutwardDeliveryCycle({
      context,
      now: () => 100 + THIRTY_DAYS_MS,
    });
    expect(await deliveries.get(settled.record.custodyId)).not.toBeNull();

    const early = await runConversationOutwardDeliveryCycle({
      context,
      now: () => 101 + THIRTY_DAYS_MS,
      ...(lost.nextRetentionSweep === undefined ? {} : { retentionSweep: lost.nextRetentionSweep }),
    });
    expect(await deliveries.get(settled.record.custodyId)).not.toBeNull();
    await runConversationOutwardDeliveryCycle({
      context,
      now: () => 1_100 + THIRTY_DAYS_MS,
      ...(early.nextRetentionSweep === undefined ? {} : { retentionSweep: early.nextRetentionSweep }),
    });
    expect(await deliveries.get(settled.record.custodyId)).toBeNull();
  });

  it('retires only the Account-scoped Collection handle owned by the running supervisor', async () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1_000;
    const seedAccount = async () => {
      let persistedAt = 0;
      const state = new MemoryCollection();
      const deliveries = new MemoryCollection();
      await state.put(connectionRow(), { expectedRevision: 'absent' });
      const context = backgroundContext({
        state,
        deliveries,
        execute: vi.fn(async () => { throw new Error('Unexpected Action.'); }),
        executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
      });
      const store = createConversationOutwardDeliveryCollectionStore({
        stateCollection: state as never,
        deliveriesCollection: deliveries as never,
        signal: context.signal,
        now: () => persistedAt,
      });
      const created = await store.ensure(retireableControlOutwardObligation('account-scope-retention'));
      if (created.kind !== 'created') throw new Error('Expected Account custody fixture.');
      persistedAt = 100;
      const settled = await store.compareAndSwap({
        custodyId: created.record.custodyId,
        expectedRevision: created.record.revision,
        custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['provider-1'] },
      });
      if (settled.kind !== 'updated') throw new Error('Expected terminal Account custody fixture.');
      return { context, deliveries, custodyId: settled.record.custodyId };
    };
    const accountA = await seedAccount();
    const accountB = await seedAccount();

    await runConversationOutwardDeliveryCycle({
      context: accountA.context,
      now: () => 100 + THIRTY_DAYS_MS,
    });

    expect(await accountA.deliveries.get(accountA.custodyId)).toBeNull();
    expect(await accountB.deliveries.get(accountB.custodyId)).not.toBeNull();
  });

  it('delivers a pending permission in the same wake while its turn remains behind the publication barrier', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    await state.put(approvalBindingRow(), { expectedRevision: 'absent' });
    await state.put(createConversationSessionProjectionFrontierRow({ bindingId: 'binding-1', targetSessionId: 'session-1',
      transcriptCursor: null, lastScannedSeq: 0, revision: 1, now: 0 }), { expectedRevision: 'absent' });
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') {
        return {
          requests: [{
            kind: 'permission',
            requestId: 'permission-request-1',
            turnId: 'turn-1',
            createdAtMs: 100,
            allowedScopes: ['request', 'session'],
            agentRequestSummary: {
              kind: 'permission',
              toolLabel: 'Bash',
              title: 'Run: git status --short',
              detail: 'Command: git',
            },
          }],
          truncated: false,
          nextCursor: null,
        };
      }
      if (action === 'session.transcript.get') {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 0,
          hasMore: true,
          items: [],
        };
      }
      throw new Error(`Unexpected Action ${action}`);
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async (_operation: unknown, _input: unknown) => ({
      result: { kind: 'delivered', providerMessageIds: ['permission-prompt-1'] },
      executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(execute).toHaveBeenCalledWith(
      'session.permission.remote.pending.list',
      {
        sessionId: 'session-1',
        sourceRef: 'channels:binding:binding-1',
        sourceRevisionOrEpoch: '4:7',
      },
      { signal: context.signal },
    );
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledOnce();
    expect(executeAdmittedTargetedOperationWithExecutionOrigin.mock.calls[0]?.[1]).toMatchObject({
      content: { text: 'Run: git status --short\nCommand: git\n'
        + 'Reply /allow permission-request-1 or /deny permission-request-1.' },
    });
    expect([...deliveries.rows.values()]).toEqual([
      expect.objectContaining({
        value: expect.objectContaining({
          'connection-id': 'connection-1',
          'binding-id': 'binding-1',
          terminal: true,
          attention: false,
          payload: expect.objectContaining({
            source: {
              kind: 'permissionWait',
              sessionId: 'session-1',
              turnId: 'turn-1',
              requestId: 'permission-request-1',
            },
            routeAuthority: {},
            // Terminal custody compacts the already-delivered summary.
            content: null,
            state: 'delivered',
          }),
        }),
      }),
    ]);
    await runConversationOutwardDeliveryCycle({ context, now: () => 101 });
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledOnce();
  });

  it('delivers a pending permission without waiting for another binding\'s unavailable Session', async () => {
    vi.useFakeTimers();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const binding = approvalBindingRow();
    await state.put({ ...binding, id: 'binding-0', 'binding-id': 'binding-0', payload: {
      ...binding.payload, target: { ...binding.payload.target, sessionId: 'unavailable-session' },
    } }, { expectedRevision: 'absent' });
    await state.put(binding, { expectedRevision: 'absent' });
    let releaseUnavailable!: () => void;
    const unavailable = new Promise<void>(resolve => { releaseUnavailable = resolve; });
    const execute = vi.fn(async (action: string, input: { sessionId: string }) => {
      if (action === 'session.permission.remote.pending.list') {
        if (input.sessionId === 'unavailable-session') {
          await unavailable;
          return emptyPendingPermissionPage();
        }
        return { requests: [pendingPermissionRequest({ requestId: 'permission-request-1', turnId: 'turn-1',
          createdAtMs: 100, allowedScopes: ['request'] })], truncated: false, nextCursor: null };
      }
      return { ok: true, projection: 'externalShareableV1', sessionId: input.sessionId,
        scannedThroughSeq: 0, hasMore: true, items: [] };
    });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: ['prompt-1'] },
      executionOrigin: providerTransportOrigin }));
    const context = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    const running = runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    try {
      await vi.waitFor(() => expect([...deliveries.rows.values()]).toEqual([expect.objectContaining({ value: expect.objectContaining({
        terminal: true, payload: expect.objectContaining({ state: 'delivered' }),
      }) })]), { interval: 0 });
      expect(deliver).toHaveBeenCalledOnce();
    } finally {
      releaseUnavailable();
      await running;
      vi.useRealTimers();
    }
  });

  it('renders an above-cap question request as a full-form link without inline answers', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    await state.put(bindingRow(), { expectedRevision: 'absent' });
    const url = 'https://app.example.test/session/session-1?serverId=home-one';
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return {
        requests: [{
          kind: 'user_action', requestId: 'question-five', turnId: 'turn-five', createdAtMs: 100,
          agentRequestSummary: { kind: 'user_action', questions: [], fullForm: { questionCount: 5, url } },
        }],
        truncated: false, nextCursor: null,
      };
      if (action === 'session.transcript.get') return {
        ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 0, hasMore: false, items: [],
      };
      throw new Error(`Unexpected Action ${action}`);
    });
    const deliver = vi.fn(async (_operation: unknown, _input: unknown) => ({
      result: { kind: 'delivered', providerMessageIds: ['question-five'] }, executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({
      state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver,
    });
    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    expect(deliver.mock.calls.map(([, input]) => input)).toEqual([expect.objectContaining({
      content: { text: `Answer all 5 in Happier\n${url}` },
    })]);
    expect([...deliveries.rows.values()]).toEqual([
      expect.objectContaining({ value: expect.objectContaining({ payload: expect.objectContaining({
        source: { kind: 'permissionWait', sessionId: 'session-1', requestId: 'question-five', turnId: 'turn-five' },
        content: null, state: 'delivered',
      }) }) }),
    ]);
  });

  it('renders every bounded AskUserQuestion semantic fact and one atomic answer syntax', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    // Questions use the canonical user-action owner and remain reachable even
    // when this binding does not grant remote permission-approval authority.
    await state.put(bindingRow(), { expectedRevision: 'absent' });
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') {
        return {
          requests: [{
            kind: 'user_action',
            requestId: 'user-action-request-1',
            turnId: 'turn-user-action-1',
            createdAtMs: 100,
            agentRequestSummary: {
              kind: 'user_action',
              questions: [{
                question: 'Choose a release mode',
                selection: 'single',
                required: true,
                allowCustom: true,
                choices: ['Safe', 'Other'],
              }, {
                question: 'Any notes?',
                selection: 'text',
                required: false,
                allowCustom: true,
                choices: [],
              }],
            },
          }, {
            kind: 'permission',
            requestId: 'permission-request-1',
            turnId: 'turn-1',
            createdAtMs: 100,
            allowedScopes: ['request'],
            agentRequestSummary: {
              kind: 'permission',
              toolLabel: 'Bash',
              title: 'Run a private command',
              detail: 'Permission details must not be projected while approvals are off.',
            },
          }],
          truncated: false,
          nextCursor: null,
        };
      }
      if (action === 'session.transcript.get') {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 0,
          hasMore: false,
          items: [],
        };
      }
      throw new Error(`Unexpected Action ${action}`);
    });
    const deliver = vi.fn(async (_operation: unknown, _input: unknown) => ({
      result: { kind: 'delivered', providerMessageIds: ['question-1'] }, executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const retainedPermission = await store.ensure(permissionWaitOutwardObligation());
    if (retainedPermission.kind !== 'created') {
      throw new Error('Expected retained permission custody fixture.');
    }

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(deliver.mock.calls.map(([, input]) => input)).toEqual([expect.objectContaining({
      content: { text: 'This Session needs your input:\n'
        + '1. Choose a release mode (required; select one; custom text allowed)\n'
        + '  1. Safe\n'
        + '  2. Other\n'
        + '2. Any notes? (optional; write text)\n'
        + 'Reply /answer user-action-request-1 [{"questionIndex":0,"values":["<answer>"]}] in one message. '
        + 'Use displayed choice labels, or free text only where allowed; include every required question.' },
    })]);
    expect([...deliveries.rows.values()]).toHaveLength(2);
    expect([...deliveries.rows.values()]).toEqual(expect.arrayContaining([
      expect.objectContaining({
        value: expect.objectContaining({
          payload: expect.objectContaining({
            source: {
              kind: 'permissionWait',
              sessionId: 'session-1',
              turnId: 'turn-user-action-1',
              requestId: 'user-action-request-1',
            },
            content: null, state: 'delivered',
          }),
        }),
      }),
      expect.objectContaining({
        value: expect.objectContaining({
          payload: expect.objectContaining({
            source: {
              kind: 'permissionWait',
              sessionId: 'session-1',
              turnId: 'turn-1',
              requestId: 'permission-request-1',
            },
            state: 'notSent',
            reason: 'policySuppressed',
          }),
        }),
      }),
    ]));
  });

  it('C5 RED suppresses unattempted permission-wait custody when the exact request is no longer pending', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const logger = { warn: vi.fn() };
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    await state.put(approvalBindingRow(), { expectedRevision: 'absent' });
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') {
        return { requests: [], truncated: false, nextCursor: null };
      }
      if (action === 'session.transcript.get') {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 0,
          hasMore: false,
          items: [],
        };
      }
      throw new Error(`Unexpected Action ${action}`);
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['must-not-send'] },
      executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
      logger,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(permissionWaitOutwardObligation());
    if (admitted.kind !== 'created') throw new Error('expected permission-wait custody fixture');

    await runConversationOutwardDeliveryCycle({
      context,
      now: () => 100,
      createAttemptId: () => 'permission-wait-attempt-1',
    });

    expect(logger.warn).toHaveBeenCalledWith('[Channels] outward delivery supervisor work failed', {
      boundary: 'delivery-operation', connectionId: 'connection-1', bindingId: 'binding-1',
      code: 'channels_delivery_permissionNoLongerPending', retryable: false,
    });
    expect(execute).toHaveBeenCalledWith(
      'session.permission.remote.pending.list',
      {
        sessionId: 'session-1',
        sourceRef: 'channels:binding:binding-1',
        sourceRevisionOrEpoch: '4:7',
      },
      { signal: context.signal },
    );
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();
    expect([...deliveries.rows.values()][0]?.value.payload).toMatchObject({
      source: {
        kind: 'permissionWait',
        sessionId: 'session-1',
        turnId: 'turn-1',
        requestId: 'permission-request-1',
      },
      state: 'notSent',
      reason: 'policySuppressed',
    });
  });

  it('does not recreate a retired permission notification from a still-pending complete list', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    await state.put(approvalBindingRow(), { expectedRevision: 'absent' });
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') {
        return {
          requests: [pendingPermissionRequest({
            requestId: 'permission-request-1',
            turnId: 'turn-1',
            createdAtMs: 100,
            allowedScopes: ['request', 'session'],
          })],
          truncated: false,
          nextCursor: null,
        };
      }
      if (action === 'session.transcript.get') {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 0,
          hasMore: false,
          items: [],
        };
      }
      throw new Error(`Unexpected Action ${action}`);
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn();
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(permissionWaitOutwardObligation());
    if (admitted.kind !== 'created') throw new Error('Expected permission-wait custody fixture.');
    await deliveries.delete(admitted.record.custodyId, {
      expectedRevision: admitted.record.revision,
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(await deliveries.get(admitted.record.custodyId)).toBeNull();
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();
  });

  it('retains unattempted permission-wait custody when the generic pending list is truncated', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    await state.put(approvalBindingRow(), { expectedRevision: 'absent' });
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') {
        return { requests: [], truncated: true };
      }
      if (action === 'session.transcript.get') {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 0,
          hasMore: false,
          items: [],
        };
      }
      throw new Error(`Unexpected Action ${action}`);
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn();
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(permissionWaitOutwardObligation());
    if (admitted.kind !== 'created') throw new Error('expected permission-wait custody fixture');

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(deliveries.rows.get(admitted.record.custodyId)?.value).toMatchObject({
      terminal: false,
      payload: { state: 'ready', attemptCount: 0 },
    });
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();
  });

  it('does not suppress an unattempted permission wait that the pending projection reaches on a later page', async () => {
    // The canonical projection answers in bounded keyset pages. Reading only
    // the first page and calling the wait absent would retract a prompt the
    // person still has to answer.
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    await state.put(approvalBindingRow(), { expectedRevision: 'absent' });
    const cursors: Array<string | null> = [];
    const execute = vi.fn(async (action: string, input: unknown) => {
      if (action === 'session.permission.remote.pending.list') {
        const cursor = (input as Readonly<{ cursor?: unknown }>).cursor;
        cursors.push(typeof cursor === 'string' ? cursor : null);
        if (cursor === undefined) {
          return {
            requests: [pendingPermissionRequest({
              requestId: 'older-request',
              turnId: 'turn-0',
              createdAtMs: 1,
              allowedScopes: ['request'],
            })],
            truncated: false,
            nextCursor: 'page-2',
          };
        }
        return {
          requests: [pendingPermissionRequest({
            requestId: 'permission-request-1',
            turnId: 'turn-1',
            createdAtMs: 2,
            allowedScopes: ['request'],
          })],
          truncated: false,
          nextCursor: null,
        };
      }
      if (action === 'session.transcript.get') {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 0,
          hasMore: false,
          items: [],
        };
      }
      throw new Error(`Unexpected Action ${action}`);
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['paged-request'] }, executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(permissionWaitOutwardObligation());
    if (admitted.kind !== 'created') throw new Error('expected permission-wait custody fixture');

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(cursors).toEqual([null, 'page-2']);
    // The wait is still pending, so it is redriven rather than suppressed. A
    // first-page-only read would find no match, read the complete-looking
    // negative as absence, and retire the prompt without a provider attempt.
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledTimes(2);
    expect(deliveries.rows.get(admitted.record.custodyId)?.value).toMatchObject({
      payload: { state: 'delivered' },
    });
  });

  it('reconciles an attempted permission wait without resending after an exact negative pending list', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    await state.put(approvalBindingRow(), { expectedRevision: 'absent' });
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') {
        return { requests: [], truncated: false, nextCursor: null };
      }
      if (action === 'session.transcript.get') {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 0,
          hasMore: false,
          items: [],
        };
      }
      throw new Error(`Unexpected Action ${action}`);
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async (_operation: unknown) => ({
      result: { kind: 'outcomeUnknown' }, executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(permissionWaitOutwardObligation());
    if (admitted.kind !== 'created') throw new Error('expected permission-wait custody fixture');
    const claimed = await store.compareAndSwap({
      custodyId: admitted.record.custodyId,
      expectedRevision: admitted.record.revision,
      custody: {
        state: 'attempting',
        attemptCount: 1,
        attemptId: 'permission-wait-attempt-1',

        providerMessageIds: [],
      },
    });
    if (claimed.kind !== 'updated') throw new Error('expected attempted permission-wait custody fixture');

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(deliveries.rows.get(admitted.record.custodyId)?.value).toMatchObject({
      terminal: true,
      attention: true,
      payload: { state: 'outcomeUnknown', attemptCount: 1 },
    });
    expect(executeAdmittedTargetedOperationWithExecutionOrigin.mock.calls.map(([operation]) => operation))
      .toEqual([providerDeliveryReconcileAction]);
  });

  it.each([
    new Error('permission service unavailable'),
    new PluginError({ code: 'forbidden', message: 'Different Account', retryable: false }),
    new PluginError({ code: 'rpc_transport_error', message: 'Transient transport failure', retryable: true }),
  ])('retains permission-wait custody for other pending-list failures (%s)', async failure => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    await state.put(approvalBindingRow(), { expectedRevision: 'absent' });
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') {
        throw failure;
      }
      if (action === 'session.transcript.get') {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 0,
          hasMore: false,
          items: [],
        };
      }
      throw new Error(`Unexpected Action ${action}`);
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn();
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(permissionWaitOutwardObligation());
    if (admitted.kind !== 'created') throw new Error('expected permission-wait custody fixture');

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(deliveries.rows.get(admitted.record.custodyId)?.value).toMatchObject({
      terminal: false,
      payload: { state: 'ready', attemptCount: 0 },
    });
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();
  });

  it('suppresses an absent permission wait after a binding policy edit without requiring its retired epoch', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const currentBinding = approvalBindingRow();
    await state.put({
      ...currentBinding,
      payload: {
        ...currentBinding.payload,
        authorityEpoch: 8,
      },
    }, { expectedRevision: 'absent' });
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') {
        return { requests: [], truncated: false, nextCursor: null };
      }
      if (action === 'session.transcript.get') {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 0,
          hasMore: false,
          items: [],
        };
      }
      throw new Error(`Unexpected Action ${action}`);
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn();
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(permissionWaitOutwardObligation());
    if (admitted.kind !== 'created') throw new Error('expected permission-wait custody fixture');

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(deliveries.rows.get(admitted.record.custodyId)?.value).toMatchObject({
      terminal: true,
      payload: { state: 'notSent', reason: 'policySuppressed' },
    });
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();
  });

  it('uses the complete request tuple when the same request ID is pending under a different turn', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    await state.put(approvalBindingRow(), { expectedRevision: 'absent' });
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') {
        return {
          requests: [pendingPermissionRequest({
            requestId: 'permission-request-1',
            turnId: 'turn-2',
            createdAtMs: 100,
            allowedScopes: ['request'],
          })],
          truncated: false,
          nextCursor: null,
        };
      }
      if (action === 'session.transcript.get') {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 0,
          hasMore: false,
          items: [],
        };
      }
      throw new Error(`Unexpected Action ${action}`);
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['new-turn-request'] }, executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(permissionWaitOutwardObligation());
    if (admitted.kind !== 'created') throw new Error('expected permission-wait custody fixture');

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect([...deliveries.rows.values()].map((row) => row.value.payload)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source: {
          kind: 'permissionWait',
          sessionId: 'session-1',
          turnId: 'turn-1',
          requestId: 'permission-request-1',
        },
        state: 'notSent',
        reason: 'policySuppressed',
      }),
      expect.objectContaining({
        source: {
          kind: 'permissionWait',
          sessionId: 'session-1',
          turnId: 'turn-2',
          requestId: 'permission-request-1',
        },
        state: 'delivered',
      }),
    ]));
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledOnce();
  });

  it('opens no healthy bodies for delete finalization across a thousand connections and bindings', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    for (let index = 0; index < 1_000; index += 1) {
      const connectionId = `connection-healthy-${index}`;
      const bindingId = `binding-healthy-${index}`;
      await state.put({ ...connectionRow(), id: connectionId, 'connection-id': connectionId }, { expectedRevision: 'absent' });
      await state.put({ ...bindingRow(), id: bindingId, 'binding-id': bindingId, 'connection-id': connectionId }, { expectedRevision: 'absent' });
    }
    const query = vi.spyOn(state, 'query');
    const get = vi.spyOn(state, 'get');
    const batch = vi.spyOn(state, 'batch');
    const context = backgroundContext({ state, deliveries, execute: vi.fn(), executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() });

    for (let wake = 0; wake < 3; wake += 1) {
      await finalizeConversationConnectionDeletesForInvocation(context);
    }

    const opened = (await Promise.all(query.mock.results.map(result => result.value))).flatMap(page => page.rows);
    expect(opened).toHaveLength(0);
    expect(get).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();

    // Enter through the real deletion writer: a missing selector on new writes
    // would otherwise make the zero-work assertion pass by stranding cleanup.
    await deleteConversationBindingForInvocation({ bindingId: 'binding-healthy-500', expectedRevision: 1 }, context as never);
    query.mockClear();
    batch.mockClear();
    await finalizeConversationConnectionDeletesForInvocation(context);
    // Candidate discovery is distinct from the finalizer's authorized relation
    // page and fresh exact rereads of the pending binding and its parent.
    const candidates = (await Promise.all(query.mock.results.filter((_result, index) =>
      query.mock.calls[index]?.[0].index === CHANNEL_STATE_INDEX_ID.byIngressDue).map(result => result.value))).flatMap(page => page.rows);
    expect(candidates.map(row => row.rowId)).toEqual(['binding-healthy-500']);
    expect(state.rows.get('binding-healthy-500')?.deleted).toBe(true);
    expect(batch.mock.calls.flatMap(([mutations]) => mutations).filter(mutation => mutation.kind === 'delete')).toHaveLength(1);

    query.mockClear();
    batch.mockClear();
    await finalizeConversationConnectionDeletesForInvocation(context);
    expect((await Promise.all(query.mock.results.map(result => result.value))).flatMap(page => page.rows)).toHaveLength(0);
    expect(batch).not.toHaveBeenCalled();
  });

  it.each([
    { scope: 'connection', computer: 'gone' }, { scope: 'connection', computer: 'this one' },
    { scope: 'binding', computer: 'gone' }, { scope: 'binding', computer: 'this one' },
  ] as const)('finishes a $scope deletion with an interrupted permission wait when its computer is $computer', async ({ scope, computer }) => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    const state = new MemoryCollection({ enforceUniqueBatchRows: true });
    const deliveries = new MemoryCollection();
    const reservation = await finalizingReservationRow();
    const connectionId = scope === 'connection' ? FINALIZING_CONNECTION_ID : BINDING_DELETE_CONNECTION_ID;
    const bindingId = scope === 'connection' ? FINALIZING_BINDING_ID : BINDING_DELETE_BINDING_ID;
    if (scope === 'connection') {
      await state.put({ id: 'connection-identity-key', 'record-kind': 'connection-identity-key', v: 1,
        'created-at': 0, 'updated-at': 0,
        payload: { connectionIdentityKey: FINALIZING_CONNECTION_IDENTITY_KEY } }, { expectedRevision: 'absent' });
      await state.put(finalizingConnectionRow(), { expectedRevision: 'absent' });
      await state.put(reservation, { expectedRevision: 'absent' });
      await state.put(finalizingBindingRow(), { expectedRevision: 'absent' });
    } else {
      await state.put(bindingDeleteConnectionRow(), { expectedRevision: 'absent' });
      await state.put(finalizingBindingDeleteRow(), { expectedRevision: 'absent' });
    }
    if (computer === 'gone') {
      const ingress = bindingDeleteIngressObligationRow();
      await state.put(scope === 'connection'
        ? finalizingIngressObligationRow({ bindingId, ordinal: 1, phase: 'attempting' })
        : { ...ingress, payload: { ...ingress.payload, lifecycle: { phase: 'attempting', attemptCount: 1, dueAt: 0 } } },
      { expectedRevision: 'absent' });
    }
    const generation = new AbortController();
    const deliver = vi.fn();
    const context = { ...backgroundContext({ state, deliveries, execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver,
      ...(computer === 'this one' ? {} : { executionRouting: { ...getPluginMachineExecutionRouting(providerTransportOrigin),
        pluginId: 'happier.channels', machineId: 'another-computer' } }) }), signal: generation.signal };
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: generation.signal, now: () => Date.now() });
    const custodyIds: string[] = [];
    for (const [index, custody] of [
      undefined,
      { state: 'attempting' as const, attemptCount: 1, attemptId: 'left-over', providerMessageIds: [] },
      { state: 'outcomeUnknown' as const, attemptCount: 1, providerMessageIds: [] },
      { state: 'partial' as const, attemptCount: 1, providerMessageIds: ['sent-part'], failedChunk: 1 },
    ].entries()) {
      const created = await store.ensure({
        ...(scope === 'connection' ? finalizingOutwardObligation()
          : bindingDeleteOutwardObligation(bindingId, 'channels:delivery:v1:left-over')),
        source: index === 1
          ? permissionWaitOutwardObligation().source
          : { kind: 'sessionProjection', sessionId: 'session-1', semanticItemId: `left-over-${index}` },
        deliveryKey: `channels:delivery:v1:left-over-${index}`,
      });
      if (created.kind !== 'created') throw new Error('Expected a delivery.');
      custodyIds.push(created.record.custodyId);
      if (custody === undefined) continue;
      const held = await store.compareAndSwap({ custodyId: created.record.custodyId,
        expectedRevision: created.record.revision, custody });
      if (held.kind !== 'updated') throw new Error('Expected the delivery state.');
    }
    const supervisor = createConversationOutwardDeliverySupervisor({ runCycle: runConversationOutwardDeliveryCycle });
    const running = supervisor.run(context);
    try {
      await vi.waitFor(() => {
        expect(state.rows.get(bindingId)?.deleted).toBe(true);
        if (scope === 'connection') {
          expect(state.rows.get(connectionId)?.deleted).toBe(true);
          expect(state.rows.get(reservation.id)?.deleted).toBe(true);
        }
      }, { interval: 0 });
      if (scope === 'binding') expect(state.rows.get(connectionId)?.deleted).not.toBe(true);
      expect(custodyIds.map(id => (deliveries.rows.get(id)?.value.payload as { state?: unknown }).state))
        .toEqual(['notSent', 'resolved', 'resolved', 'resolved']);
      expect(deliveries.rows.get(custodyIds[1]!)?.value.payload)
        .toMatchObject({ state: 'resolved', outcome: 'discarded', attemptCount: 1 });
      expect(custodyIds.every(id => deliveries.rows.get(id)?.value.attention === false)).toBe(true);
      expect(deliver).not.toHaveBeenCalled();
    } finally { generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers(); }
  });

  it('continues selected deletion past a deleted page anchor and resumes a conflicted row on the next wake', async () => {
    const state = new MemoryCollection({ conflictNextBatch: true });
    const deliveries = new MemoryCollection();
    await state.put(bindingDeleteConnectionRow(), { expectedRevision: 'absent' });
    const bindingIds = Array.from({ length: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 + 1 }, (_, index) => `binding-page-${String(index).padStart(6, '0')}`);
    for (const id of bindingIds) {
      await state.put({ ...finalizingBindingDeleteRow(), id, 'binding-id': id }, { expectedRevision: 'absent' });
    }
    const context = backgroundContext({ state, deliveries, execute: vi.fn(), executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() });

    await finalizeConversationConnectionDeletesForInvocation(context);
    expect(bindingIds.filter(id => state.rows.get(id)?.deleted === true)).toHaveLength(bindingIds.length - 1);

    await finalizeConversationConnectionDeletesForInvocation(context);
    expect(bindingIds.every(id => state.rows.get(id)?.deleted === true)).toBe(true);
    expect(state.rows.get(BINDING_DELETE_CONNECTION_ID)?.deleted).not.toBe(true);
  });

  it('does not finalize a binding from an outdated read of its connection', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const connection = bindingDeleteConnectionRow();
    const previous = await state.put(connection, { expectedRevision: 'absent' });
    await state.put(finalizingBindingDeleteRow(), { expectedRevision: 'absent' });
    const currentMachineId = 'replacement-machine';
    await state.put({ ...connection, payload: { ...connection.payload, authorityEpoch: 5,
      transportOrigin: { serverIdentityId: providerTransportOrigin.serverIdentityId, machineId: currentMachineId },
    } }, { expectedRevision: previous.revision });
    const options = { state, deliveries, execute: vi.fn(), executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() };

    // The discovery read holds the previous revision. Exact reads see the current owner.
    const get = vi.spyOn(state, 'get').mockResolvedValueOnce(previous);
    await finalizeConversationConnectionDeletesForInvocation(backgroundContext(options));
    get.mockRestore();
    expect(await state.get(BINDING_DELETE_BINDING_ID)).not.toBeNull();

    await finalizeConversationConnectionDeletesForInvocation(backgroundContext({ ...options, executionRouting: {
      ...getPluginMachineExecutionRouting(providerTransportOrigin), pluginId: 'happier.channels', machineId: currentMachineId,
    } }));
    expect(await state.get(BINDING_DELETE_BINDING_ID)).toBeNull();
  });

  it('settles only the finalizing binding’s ready custody before direct-delete cleanup', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await state.put(bindingDeleteConnectionRow(), { expectedRevision: 'absent' });
    await state.put(finalizingBindingDeleteRow(), { expectedRevision: 'absent' });
    const signal = new AbortController().signal;
    const custodyStore = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal,
      now: () => 1,
    });
    const finalizingCustody = await custodyStore.ensure(bindingDeleteOutwardObligation(
      BINDING_DELETE_BINDING_ID,
      'channels:delivery:v1:binding-delete-target',
    ));
    const unrelatedCustody = await custodyStore.ensure(bindingDeleteOutwardObligation(
      'binding-unrelated',
      'channels:delivery:v1:binding-delete-unrelated',
    ));
    if (finalizingCustody.kind !== 'created' || unrelatedCustody.kind !== 'created') {
      throw new Error('Expected ready custody for direct binding deletion.');
    }
    const execute = vi.fn();
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn();
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin });

    await finalizeConversationConnectionDeletesForInvocation(context as never);

    expect(deliveries.rows.get(finalizingCustody.record.custodyId)?.value).toMatchObject({
      payload: { state: 'notSent', reason: 'policySuppressed', providerMessageIds: [] },
      terminal: true,
      attention: false,
    });
    expect(deliveries.rows.get(unrelatedCustody.record.custodyId)?.value).toMatchObject({
      payload: { state: 'ready' },
      terminal: false,
    });
    expect(state.rows.get(BINDING_DELETE_BINDING_ID)?.deleted).not.toBe(true);
  });

  it('leaves ready custody for the current placement when ownership changes before settlement commits', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const connection = bindingDeleteConnectionRow();
    const incumbent = await state.put(connection, { expectedRevision: 'absent' });
    await state.put(finalizingBindingDeleteRow(), { expectedRevision: 'absent' });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: new AbortController().signal,
      now: () => 1,
    });
    const ready = await store.ensure(bindingDeleteOutwardObligation(
      BINDING_DELETE_BINDING_ID,
      'channels:delivery:v1:binding-delete-placement-change',
    ));
    if (ready.kind !== 'created') throw new Error('Expected ready custody.');

    const machineId = 'replacement-machine';
    const replacePlacement = async () => {
      await state.put({
        ...connection,
        payload: {
          ...connection.payload,
          authorityEpoch: 5,
          transportOrigin: { serverIdentityId: providerTransportOrigin.serverIdentityId, machineId },
        },
      }, { expectedRevision: incumbent.revision });
    };
    const put = deliveries.put.bind(deliveries);
    const batch = deliveries.batch.bind(deliveries);
    const putAtBoundary = vi.spyOn(deliveries, 'put').mockImplementationOnce(async (...args) => {
      await replacePlacement();
      return await put(...args);
    });
    const batchAtBoundary = vi.spyOn(deliveries, 'batch').mockImplementationOnce(async (...args) => {
      await replacePlacement();
      return await batch(...args);
    });
    const options = { state, deliveries, execute: vi.fn(), executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() };

    await finalizeConversationConnectionDeletesForInvocation(backgroundContext(options));
    putAtBoundary.mockRestore();
    batchAtBoundary.mockRestore();
    expect(await deliveries.get(ready.record.custodyId)).toMatchObject({
      revision: ready.record.revision,
      value: { payload: { state: 'ready' } },
    });

    const replacement = backgroundContext({ ...options, executionRouting: {
      ...getPluginMachineExecutionRouting(providerTransportOrigin), pluginId: 'happier.channels', machineId,
    } });
    await finalizeConversationConnectionDeletesForInvocation(replacement);
    expect(await deliveries.get(ready.record.custodyId)).toMatchObject({
      value: { payload: { state: 'notSent', reason: 'policySuppressed' } },
    });
    await finalizeConversationConnectionDeletesForInvocation(replacement);
    expect(await state.get(BINDING_DELETE_BINDING_ID)).toBeNull();
  });

  it.each([
    { scope: 'binding', homeCustody: false },
    { scope: 'binding', homeCustody: true },
    { scope: 'connection', homeCustody: true },
  ])('waits only for computer custody during $scope deletion (Home custody: $homeCustody)', async ({ scope, homeCustody }) => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const connection = scope === 'connection' ? finalizingConnectionRow() : bindingDeleteConnectionRow();
    const binding = scope === 'connection' ? finalizingBindingRow() : finalizingBindingDeleteRow();
    await state.put(connection, { expectedRevision: 'absent' });
    await state.put(binding, { expectedRevision: 'absent' });
    if (scope === 'connection') {
      await state.put({ id: 'connection-identity-key', 'record-kind': 'connection-identity-key', v: 1,
        'created-at': 0, 'updated-at': 0,
        payload: { connectionIdentityKey: FINALIZING_CONNECTION_IDENTITY_KEY } }, { expectedRevision: 'absent' });
      await state.put(await finalizingReservationRow(), { expectedRevision: 'absent' });
    }
    const signal = new AbortController().signal;
    const custodyStore = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal,
      now: () => 1,
    });
    const obligation = scope === 'connection' ? finalizingOutwardObligation() : bindingDeleteOutwardObligation(
      binding.id,
      'channels:delivery:v1:binding-delete-attempting',
    );
    const custody = await custodyStore.ensure(obligation);
    if (custody.kind !== 'created') throw new Error('Expected retained direct-delete custody.');
    const claimed = await custodyStore.compareAndSwap({
      custodyId: custody.record.custodyId,
      expectedRevision: custody.record.revision,
      custody: {
        state: 'attempting',
        attemptCount: 1,
        attemptId: 'binding-delete-attempt-1',

        providerMessageIds: [],
      },
    });
    if (claimed.kind !== 'updated') throw new Error('Expected direct-delete custody claim.');
    if (homeCustody) {
      const row = deliveries.rows.get(custody.record.custodyId)!;
      const marked = { ...row, keyCopyNotAccountMade: true };
      deliveries.rows.set(custody.record.custodyId, marked);
    }
    const context = backgroundContext({
      state,
      deliveries,
      execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
    });

    await finalizeConversationConnectionDeletesForInvocation(context as never);

    expect(state.rows.get(binding.id)?.deleted === true).toBe(homeCustody);
    if (scope === 'connection') {
      await finalizeConversationConnectionDeletesForInvocation(context as never);
      expect(await state.get(connection.id)).toBeNull();
    }
    expect(deliveries.rows.get(custody.record.custodyId)?.value).toMatchObject({
      payload: { state: 'attempting', attemptId: 'binding-delete-attempt-1' },
      terminal: false,
    });
  });

  it.each(['binding', 'connection'] as const)('settles held ingress and clears its custody before deleting the %s', async scope => {
    const state = new MemoryCollection({ enforceUniqueBatchRows: true });
    const deliveries = new MemoryCollection();
    const template = bindingDeleteIngressObligationRow();
    const connection = scope === 'connection' ? finalizingConnectionRow() : bindingDeleteConnectionRow();
    const binding = scope === 'connection' ? finalizingBindingRow() : finalizingBindingDeleteRow();
    const obligation = {
      ...template,
      'connection-id': connection.id,
      'binding-id': binding.id,
      'held-bot-id': 'session-1',
      payload: {
        ...template.payload,
        target: { kind: 'session', sessionId: 'session-1', idempotencyKey: 'held-input',
          requestedPermissionCeiling: 'read-only', remoteApprovalMaxScope: 'off',
          newSession: null, approval: null, userActionAnswer: null },
        lifecycle: { phase: 'heldForBotPause', attemptCount: 0, dueAt: 0, pausedAt: 0 },
      },
    };
    await state.put(connection, { expectedRevision: 'absent' });
    await state.put(binding, { expectedRevision: 'absent' });
    if (scope === 'connection') {
      await state.put({ id: 'connection-identity-key', 'record-kind': 'connection-identity-key', v: 1,
        'created-at': 0, 'updated-at': 0,
        payload: { connectionIdentityKey: FINALIZING_CONNECTION_IDENTITY_KEY } }, { expectedRevision: 'absent' });
      await state.put(await finalizingReservationRow(), { expectedRevision: 'absent' });
    }
    await state.put(obligation, { expectedRevision: 'absent' });
    const execute = vi.fn();
    const context = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() });

    await finalizeConversationConnectionDeletesForInvocation(context as never);

    const settled = state.rows.get(obligation.id)?.value;
    expect(settled).toMatchObject({ terminal: true, payload: {
      normalizedIngress: null, lifecycle: { phase: 'terminal', attemptCount: 0, dueAt: null },
      disposition: scope === 'connection' ? 'connectionDeleted' : 'rejected',
      nonAdmission: scope === 'connection' ? null : { reason: 'targetUnavailable', senderFeedbackEligible: false },
    } });
    expect(settled).not.toHaveProperty('due-at');
    expect(settled).not.toHaveProperty('held-bot-id');
    expect(execute).not.toHaveBeenCalled();
  });

  it('terminalizes direct-delete ingress as target unavailable before removing the finalizing binding', async () => {
    const state = new MemoryCollection({ enforceUniqueBatchRows: true });
    const deliveries = new MemoryCollection();
    const obligation = bindingDeleteIngressObligationRow();
    await state.put(bindingDeleteConnectionRow(), { expectedRevision: 'absent' });
    await state.put(finalizingBindingDeleteRow(), { expectedRevision: 'absent' });
    await state.put(obligation, { expectedRevision: 'absent' });
    const context = backgroundContext({
      state,
      deliveries,
      execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
    });

    await finalizeConversationConnectionDeletesForInvocation(context as never);

    expect(state.rows.get(obligation.id)?.value).toMatchObject({
      terminal: true,
      attention: true,
      payload: {
        lifecycle: { phase: 'terminal', attemptCount: 0, dueAt: null },
        disposition: 'rejected',
        nonAdmission: { reason: 'targetUnavailable', senderFeedbackEligible: false },
      },
    });
    expect(state.rows.get(BINDING_DELETE_BINDING_ID)?.deleted).not.toBe(true);

    await finalizeConversationConnectionDeletesForInvocation(context as never);

    expect(state.rows.get(obligation.id)?.deleted).toBe(true);
    expect(state.rows.get(BINDING_DELETE_BINDING_ID)?.deleted).not.toBe(true);

    await finalizeConversationConnectionDeletesForInvocation(context as never);

    expect(state.rows.get(BINDING_DELETE_BINDING_ID)?.deleted).toBe(true);
  });

  it('removes deterministic binding artifacts only with the settled finalizing binding', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const connection = bindingDeleteConnectionRow();
    await state.put(connection, { expectedRevision: 'absent' });
    await state.put(finalizingBindingDeleteRow(), { expectedRevision: 'absent' });
    const frontier = createConversationSessionProjectionFrontierRow({
      bindingId: BINDING_DELETE_BINDING_ID,
      targetSessionId: 'session-1',
      transcriptCursor: null,
      lastScannedSeq: 0,
      revision: 1,
      now: 0,
    });
    await state.put(frontier, { expectedRevision: 'absent' });
    const rotationId = await deriveConversationSessionRotationRowId({
      routingIdentityKey: connection.payload.routingIdentityKey,
      connectionId: BINDING_DELETE_CONNECTION_ID,
      bindingId: BINDING_DELETE_BINDING_ID,
    });
    await state.put({
      id: rotationId,
      'record-kind': 'session-rotation',
      v: 1,
      'binding-id': BINDING_DELETE_BINDING_ID,
      'created-at': 0,
      'updated-at': 0,
      payload: {
        commandOccurrenceId: 'occurrence-binding-delete',
        expectedOldSessionId: 'session-1',
        creationKey: 'channels:new-session:v1:binding-delete',
        initialPromptIdempotencyKey: null,
        revision: 1,
      },
    }, { expectedRevision: 'absent' });
    const context = backgroundContext({
      state,
      deliveries,
      execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
    });

    await finalizeConversationConnectionDeletesForInvocation(context as never);

    expect(state.rows.get(frontier.id)?.deleted).toBe(true);
    expect(state.rows.get(rotationId)?.deleted).toBe(true);
    expect(state.rows.get(BINDING_DELETE_BINDING_ID)?.deleted).toBe(true);
    expect(state.rows.get(BINDING_DELETE_CONNECTION_ID)?.deleted).not.toBe(true);
  });

  it('uses targeted connection prefixes instead of a whole-inventory connection scan when 2+ connections are missing in delete finalization', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const connA = { ...bindingDeleteConnectionRow(), id: 'conn-missing-a', 'connection-id': 'conn-missing-a' };
    const connB = { ...bindingDeleteConnectionRow(), id: 'conn-missing-b', 'connection-id': 'conn-missing-b' };
    await state.put(connA, { expectedRevision: 'absent' });
    await state.put(connB, { expectedRevision: 'absent' });
    for (let i = 0; i < 5; i++) {
      await state.put({
        ...bindingDeleteConnectionRow(),
        id: `conn-unrelated-${i}`,
        'connection-id': `conn-unrelated-${i}`,
      }, { expectedRevision: 'absent' });
    }
    const baseBinding = finalizingBindingDeleteRow();
    await state.put({
      ...baseBinding,
      id: 'binding-finalizing-a',
      'binding-id': 'binding-finalizing-a',
      'connection-id': 'conn-missing-a',
      payload: { ...baseBinding.payload, connectionId: 'conn-missing-a' },
    }, { expectedRevision: 'absent' });
    await state.put({
      ...baseBinding,
      id: 'binding-finalizing-b',
      'binding-id': 'binding-finalizing-b',
      'connection-id': 'conn-missing-b',
      payload: { ...baseBinding.payload, connectionId: 'conn-missing-b' },
    }, { expectedRevision: 'absent' });

    const queries: Array<{ index?: string; prefix?: unknown; prefixes?: unknown }> = [];
    const origQuery = state.query.bind(state);
    vi.spyOn(state, 'query').mockImplementation(async (params) => {
      queries.push({ index: params.index, prefix: params.prefix, prefixes: params.prefixes });
      return await origQuery(params);
    });

    const context = backgroundContext({
      state,
      deliveries,
      execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
    });

    await finalizeConversationConnectionDeletesForInvocation(context as never);

    expect(state.rows.get('binding-finalizing-a')?.deleted).toBe(true);
    expect(state.rows.get('binding-finalizing-b')?.deleted).toBe(true);
    // Must not issue a whole-inventory `by-kind` connection scan (`prefix: ['connection']`).
    expect(queries.some(q => q.index === 'by-kind' && Array.isArray(q.prefix) && q.prefix.length === 1 && q.prefix[0] === 'connection')).toBe(false);
    expect(queries.some(q => q.index === 'by-kind' && Array.isArray(q.prefixes) && q.prefixes.length === 2)).toBe(true);
  });

  it('settles safe custody before tombstoning finalizing connection state and its exact reservation', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const reservation = await finalizingReservationRow();
    await state.put({
      id: 'connection-identity-key',
      'record-kind': 'connection-identity-key',
      v: 1,
      'created-at': 0,
      'updated-at': 0,
      payload: { connectionIdentityKey: FINALIZING_CONNECTION_IDENTITY_KEY },
    }, { expectedRevision: 'absent' });
    await state.put(finalizingConnectionRow(), { expectedRevision: 'absent' });
    await state.put(reservation, { expectedRevision: 'absent' });
    await state.put(finalizingBindingRow(), { expectedRevision: 'absent' });
    await state.put(createConversationSessionProjectionFrontierRow({
      bindingId: FINALIZING_BINDING_ID,
      targetSessionId: 'session-1',
      transcriptCursor: null,
      lastScannedSeq: 0,
      revision: 1,
      now: 0,
    }), { expectedRevision: 'absent' });
    const signal = new AbortController().signal;
    const custodyStore = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal,
      now: () => 1,
    });
    const custody = await custodyStore.ensure(finalizingOutwardObligation());
    if (custody.kind !== 'created') throw new Error('Expected safe finalization custody.');
    const delivered = await custodyStore.ensure({
      ...finalizingOutwardObligation(),
      source: {
        kind: 'sessionProjection',
        sessionId: 'session-1',
        semanticItemId: 'semantic-finalizing-delivered',
      },
      deliveryKey: 'channels:delivery:v1:finalizing-delivered',
    });
    if (delivered.kind !== 'created') throw new Error('Expected retained delivered custody.');
    const deliveredSettlement = await custodyStore.compareAndSwap({
      custodyId: delivered.record.custodyId,
      expectedRevision: delivered.record.revision,
      custody: {
        state: 'delivered',
        attemptCount: 1,
        providerMessageIds: ['provider-message-finalizing'],
      },
    });
    if (deliveredSettlement.kind !== 'updated') throw new Error('Expected retained delivered custody settlement.');
    const execute = vi.fn(async () => {
      throw new Error('Finalizing rows must not project a transcript.');
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => {
      throw new Error('Finalizing rows must not issue a provider delivery.');
    });
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin });

    await runConversationOutwardDeliveryCycle({ context, now: () => 10 });
    expect(deliveries.rows.get(custody.record.custodyId)?.value).toMatchObject({
      payload: { state: 'notSent', reason: 'connectionDeleted', providerMessageIds: [] },
      terminal: true,
      attention: false,
    });
    expect(state.rows.get(FINALIZING_CONNECTION_ID)?.deleted).not.toBe(true);
    expect(state.rows.get(FINALIZING_BINDING_ID)?.deleted).not.toBe(true);
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();

    await runConversationOutwardDeliveryCycle({ context, now: () => 11 });
    expect(state.rows.get(FINALIZING_BINDING_ID)?.deleted).toBe(true);
    expect(state.rows.get(createConversationSessionProjectionFrontierRowId(FINALIZING_BINDING_ID))?.deleted).toBe(true);
    expect(state.rows.get(FINALIZING_CONNECTION_ID)?.deleted).not.toBe(true);
    expect(state.rows.get(reservation.id)?.deleted).not.toBe(true);

    await runConversationOutwardDeliveryCycle({ context, now: () => 12 });
    expect(state.rows.get(FINALIZING_CONNECTION_ID)?.deleted).toBe(true);
    expect(state.rows.get(reservation.id)?.deleted).toBe(true);
    expect(deliveries.rows.get(delivered.record.custodyId)?.value).toMatchObject({
      payload: { state: 'delivered', providerMessageIds: ['provider-message-finalizing'] },
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    { scope: 'connection', resume: 'live host' }, { scope: 'binding', resume: 'live host' },
    { scope: 'connection', resume: 'next host start' }, { scope: 'binding', resume: 'next host start' },
  ] as const)('finishes $scope deletion after ingress settles on $resume, with an unrelated Session wake on the live host', async ({ scope, resume }) => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    const state = new MemoryCollection({ enforceUniqueBatchRows: true });
    const deliveries = new MemoryCollection();
    const reservation = await finalizingReservationRow();
    if (scope === 'connection') {
      await state.put({ id: 'connection-identity-key', 'record-kind': 'connection-identity-key', v: 1,
        'created-at': 0, 'updated-at': 0,
        payload: { connectionIdentityKey: FINALIZING_CONNECTION_IDENTITY_KEY } }, { expectedRevision: 'absent' });
      await state.put(finalizingConnectionRow(), { expectedRevision: 'absent' });
      await state.put(reservation, { expectedRevision: 'absent' });
      await state.put(finalizingBindingRow(), { expectedRevision: 'absent' });
      await state.put(finalizingIngressObligationRow({ bindingId: FINALIZING_BINDING_ID, ordinal: 1,
        phase: 'attempting' }),
        { expectedRevision: 'absent' });
    } else {
      await state.put(bindingDeleteConnectionRow(), { expectedRevision: 'absent' });
      await state.put(finalizingBindingDeleteRow(), { expectedRevision: 'absent' });
      const ingress = bindingDeleteIngressObligationRow();
      await state.put({ ...ingress,
        payload: { ...ingress.payload, lifecycle: { phase: 'attempting', attemptCount: 1, dueAt: 0 } },
      }, { expectedRevision: 'absent' });
    }
    const connectionId = scope === 'connection' ? FINALIZING_CONNECTION_ID : BINDING_DELETE_CONNECTION_ID;
    const bindingId = scope === 'connection' ? FINALIZING_BINDING_ID : BINDING_DELETE_BINDING_ID;
    let generation = new AbortController();
    let sessionChanged: (() => void) | undefined;
    if (resume === 'live host') await seedProjectionState(state);
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action === 'session.transcript.get') return { ok: true, projection: 'externalShareableV1',
        sessionId: 'session-1', scannedThroughSeq: 0, nextCursor: '0', hasMore: false, items: [] };
      throw new Error(`Unexpected Action ${action}`);
    });
    const deliver = vi.fn();
    let context = { ...backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver,
      watchSession: (listener, sessionId) => {
        if (sessionId === 'session-1') sessionChanged = listener;
        return { dispose() {} };
      },
    }), signal: generation.signal };
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: generation.signal, now: () => Date.now() });
    const custody = await store.ensure(scope === 'connection' ? finalizingOutwardObligation()
      : bindingDeleteOutwardObligation(bindingId, 'channels:delivery:v1:binding-delete-continuation'));
    if (custody.kind !== 'created') throw new Error('Expected deletion custody.');
    const held = await store.compareAndSwap({ custodyId: custody.record.custodyId, expectedRevision: custody.record.revision,
      custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['settled-before-delete'] } });
    if (held.kind !== 'updated') throw new Error('Expected delivered custody.');
    const reads = vi.spyOn(state, 'query');
    let completedCycles = 0;
    let sessionOnlyCycles = 0;
    const createSupervisor = () => createConversationOutwardDeliverySupervisor({ runCycle: async input => {
      const result = await runConversationOutwardDeliveryCycle(input);
      completedCycles += 1;
      if (input.runDeleteFinalization === false && input.bindingIds?.includes('binding-1')) sessionOnlyCycles += 1;
      return result;
    } });
    let supervisor = createSupervisor();
    let running = supervisor.run(context);
    try {
      // The first pass finds the blocker, the second re-reads it under observation.
      await vi.waitFor(() => expect(completedCycles).toBeGreaterThan(1), { interval: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect(state.rows.get(bindingId)?.deleted).not.toBe(true);
      expect(state.rows.get(connectionId)?.deleted).not.toBe(true);
      const heldReads = reads.mock.calls.length;
      const unrelatedIngress = [...state.rows.values()].find(row => row.value['record-kind'] === 'ingress-obligation');
      if (unrelatedIngress === undefined) throw new Error('Expected retained ingress.');
      await state.put({ ...unrelatedIngress.value, id: 'unrelated-ingress', 'connection-id': 'unrelated-connection' },
        { expectedRevision: 'absent' });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads).toHaveBeenCalledTimes(heldReads);
      if (resume === 'next host start') {
        generation.abort();
        await running;
        await supervisor.dispose();
      }
      if (resume === 'live host') {
        if (sessionChanged === undefined) throw new Error('Expected the unrelated Session to be watched.');
        const earlierCycles = sessionOnlyCycles;
        sessionChanged();
        await vi.waitFor(() => expect(sessionOnlyCycles).toBeGreaterThan(earlierCycles), { interval: 0 });
        await vi.advanceTimersByTimeAsync(0);
        expect(state.rows.get(bindingId)?.deleted).not.toBe(true);
      }
      const stoppedReads = reads.mock.calls.length;
      const row = [...state.rows.values()].find(row => row.value['record-kind'] === 'ingress-obligation');
      if (row === undefined || !isChannelStateJsonRecord(row.value.payload)) throw new Error('Expected in-flight ingress.');
      const { 'due-at': _dueAt, ...withoutDueAt } = row.value;
      await state.put({ ...withoutDueAt, terminal: true, attention: false,
        payload: { ...row.value.payload, normalizedIngress: null,
          lifecycle: { phase: 'terminal', attemptCount: 1, dueAt: null }, disposition: 'admitted' },
      }, { expectedRevision: row.revision });
      if (resume === 'next host start') {
        // No observer survives the old host. Startup must discover the retained
        // finalizing rows even when the blocker settled while it was stopped.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(reads).toHaveBeenCalledTimes(stoppedReads);
        expect(state.rows.get(bindingId)?.deleted).not.toBe(true);
        generation = new AbortController();
        context = { ...context, signal: generation.signal };
        supervisor = createSupervisor();
        running = supervisor.run(context);
      }
      // Native custody settlement or the next host start drives the runner;
      // no structural connection/binding change is manufactured by the test.
      await vi.waitFor(() => {
        expect(state.rows.get(bindingId)?.deleted).toBe(true);
        if (scope === 'connection') {
          expect(state.rows.get(connectionId)?.deleted).toBe(true);
          expect(state.rows.get(reservation.id)?.deleted).toBe(true);
        }
      }, { interval: 0 });
      await vi.advanceTimersByTimeAsync(0);
      const settledReads = reads.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads).toHaveBeenCalledTimes(settledReads);
      expect(deliveries.rows.get(custody.record.custodyId)?.value).toMatchObject({
        payload: { state: 'delivered', providerMessageIds: ['settled-before-delete'] },
      });
      if (scope === 'binding') expect(state.rows.get(connectionId)?.deleted).not.toBe(true);
      if (resume === 'next host start') expect(execute).not.toHaveBeenCalled();
      expect(deliver).not.toHaveBeenCalled();
    } finally { generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers(); }
  });

  it('never sends again for a deleted connection whose last attempt may have reached the provider', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const reservation = await finalizingReservationRow();
    await state.put({
      id: 'connection-identity-key',
      'record-kind': 'connection-identity-key',
      v: 1,
      'created-at': 0,
      'updated-at': 0,
      payload: { connectionIdentityKey: FINALIZING_CONNECTION_IDENTITY_KEY },
    }, { expectedRevision: 'absent' });
    await state.put(finalizingConnectionRow(), { expectedRevision: 'absent' });
    await state.put(reservation, { expectedRevision: 'absent' });
    await state.put(finalizingBindingRow(), { expectedRevision: 'absent' });
    const signal = new AbortController().signal;
    const custodyStore = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal,
      now: () => 1,
    });
    const custody = await custodyStore.ensure(finalizingOutwardObligation());
    if (custody.kind !== 'created') throw new Error('Expected ambiguous finalization custody.');
    const claimed = await custodyStore.compareAndSwap({
      custodyId: custody.record.custodyId,
      expectedRevision: custody.record.revision,
      custody: {
        state: 'attempting',
        attemptCount: 1,
        attemptId: 'attempt-finalizing',

        providerMessageIds: [],
      },
    });
    if (claimed.kind !== 'updated') throw new Error('Expected ambiguous finalization custody claim.');
    const execute = vi.fn(async () => {
      throw new Error('Finalizing rows must not project a transcript.');
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => {
      throw new Error('Finalizing rows must not issue a provider delivery.');
    });
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin });

    await runConversationOutwardDeliveryCycle({ context, now: () => 10 });

    expect(state.rows.get(FINALIZING_CONNECTION_ID)?.deleted).not.toBe(true);
    expect(state.rows.get(reservation.id)?.deleted).not.toBe(true);
    expect(state.rows.get(FINALIZING_BINDING_ID)?.deleted).not.toBe(true);
    expect(deliveries.rows.get(custody.record.custodyId)?.value).toMatchObject({
      payload: { state: 'outcomeUnknown', attemptId: null },
      terminal: true,
    });
    expect(execute).not.toHaveBeenCalled();
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();
  });

  it('surfaces a rejected transcript cursor and automatically rejoins when transcript reads recover', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const logger = { warn: vi.fn() };
    let rejected = true;
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      if (rejected) throw new PluginError({
        code: 'invalid_cursor',
        message: 'secret transcript cursor detail',
      });
      return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 8, nextCursor: '8', hasMore: false, items: [] };
    });
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
      logger,
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    // Failed automatic recovery retains visible, content-free evidence.
    expect(logger.warn).toHaveBeenCalledWith(
      '[Channels] outward delivery supervisor work failed',
      { boundary: 'transcript-projection', bindingId: 'binding-1', code: 'channels_projection_cursorRejected', retryable: false },
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');

    const frontier = state.rows.get('projection-frontier:binding-1');
    expect(frontier?.value).toMatchObject({
      payload: {
        transcriptCursor: { kind: 'historyGap', reason: 'cursorRejected', reportedAt: 100 },
      },
    });
    execute.mockClear();
    logger.warn.mockClear();
    rejected = false;
    await runConversationOutwardDeliveryCycle({ context, now: () => 101 });
    expect(execute).toHaveBeenCalledWith(
      'session.transcript.get',
      { sessionId: 'session-1', projection: 'externalShareableV1', cursor: 'tail', limit: 100 },
      expect.anything(),
    );
    expect(state.rows.get('projection-frontier:binding-1')?.value).toMatchObject({
      payload: { transcriptCursor: { kind: 'historyGap', reason: 'cursorRejected', reportedAt: 100, cursor: '8' },
        lastScannedSeq: 8 },
    });
  });

  it('stays quiet while the transcript frontier advances normally', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const logger = { warn: vi.fn() };
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-1',
        scannedThroughSeq: 0,
        hasMore: false,
        items: [],
      };
    });
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
      logger,
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('C3 RED logs a production delete-finalization failure without retaining error text', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const logger = { warn: vi.fn() };
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-1',
        scannedThroughSeq: 0,
        hasMore: false,
        items: [],
      };
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn();
    const collections = new Map<string, MemoryCollection>([
      [CHANNEL_STATE_COLLECTION.id, state],
      [CHANNEL_DELIVERIES_COLLECTION.id, deliveries],
    ]);
    let stateCollectionLookups = 0;
    const collection = (definition: Readonly<{ id: string }>): MemoryCollection | undefined => {
      if (definition.id === CHANNEL_STATE_COLLECTION.id) {
        stateCollectionLookups += 1;
        // The first lookup is the cycle's store, the second is the
        // delete-finalization owner. The next wake must re-read normally.
        if (stateCollectionLookups === 2) {
          throw new Error('secret delete-finalization detail');
        }
      }
      return collections.get(definition.id);
    };
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
      logger,
      collection,
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(logger.warn).toHaveBeenCalledWith(
      '[Channels] outward delivery supervisor work failed',
      { boundary: 'delete-finalization' },
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
    expect(execute).toHaveBeenCalled();

    await runConversationOutwardDeliveryCycle({ context, now: () => 101 });
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('treats unavailable fresh-Account collections as inactive across the whole outward cycle', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const logger = { warn: vi.fn() };
    const execute = vi.fn(async () => ({ items: [] }));
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn();
    const refusal = new PluginError({
      code: 'collection_unavailable',
      message: 'secret Account Collection rejection detail',
      retryable: false,
    });
    vi.spyOn(state, 'query').mockRejectedValue(refusal);
    vi.spyOn(deliveries, 'query').mockRejectedValue(refusal);
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
      logger,
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(logger.warn).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
  });

  it('C3 RED logs an internal delete-finalization census query failure once and retries it next wake', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const logger = { warn: vi.fn() };
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-1',
        scannedThroughSeq: 0,
        hasMore: false,
        items: [],
      };
    });
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
      logger,
    });
    const originalQuery = state.query.bind(state);
    let queryCalls = 0;
    vi.spyOn(state, 'query').mockImplementation(async (input) => {
      queryCalls += 1;
      if (queryCalls === 1) throw new Error('secret internal finalization query detail');
      return await originalQuery(input);
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(logger.warn).toHaveBeenCalledWith(
      '[Channels] outward delivery supervisor work failed',
      { boundary: 'delete-finalization' },
    );
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');

    await runConversationOutwardDeliveryCycle({ context, now: () => 101 });

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalled();
  });

  it('C3 RED logs an internal per-connection finalizer failure once and retries the retained row next wake', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const reservation = await finalizingReservationRow();
    await state.put({
      id: 'connection-identity-key',
      'record-kind': 'connection-identity-key',
      v: 1,
      'created-at': 0,
      'updated-at': 0,
      payload: { connectionIdentityKey: FINALIZING_CONNECTION_IDENTITY_KEY },
    }, { expectedRevision: 'absent' });
    await state.put(finalizingConnectionRow(), { expectedRevision: 'absent' });
    await state.put(reservation, { expectedRevision: 'absent' });
    const logger = { warn: vi.fn() };
    const context = backgroundContext({
      state,
      deliveries,
      execute: vi.fn(),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(),
      logger,
    });
    const originalBatch = state.batch.bind(state);
    let batchCalls = 0;
    vi.spyOn(state, 'batch').mockImplementation(async (operations) => {
      batchCalls += 1;
      if (batchCalls === 1) throw new Error('secret per-connection finalizer detail');
      return await originalBatch(operations);
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(logger.warn).toHaveBeenCalledWith(
      '[Channels] outward delivery supervisor work failed',
      { boundary: 'delete-finalization' },
    );
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
    expect(state.rows.get(FINALIZING_CONNECTION_ID)?.deleted).not.toBe(true);
    expect(state.rows.get(reservation.id)?.deleted).not.toBe(true);

    await runConversationOutwardDeliveryCycle({ context, now: () => 101 });

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(state.rows.get(FINALIZING_CONNECTION_ID)?.deleted).toBe(true);
    expect(state.rows.get(reservation.id)?.deleted).toBe(true);
  });

  it('C3 RED logs a production delivery scan failure once and redrives retained custody on the next wake', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-1',
        scannedThroughSeq: 0,
        hasMore: false,
        items: [],
      };
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['provider-message-scan-retry'] },
      executionOrigin: providerTransportOrigin,
    }));
    const logger = { warn: vi.fn() };
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
      logger,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(outwardObligation());
    if (admitted.kind !== 'created') throw new Error('Expected retained outward custody.');
    const originalQuery = deliveries.query.bind(deliveries);
    let queryCalls = 0;
    vi.spyOn(deliveries, 'query').mockImplementation(async (input) => {
      queryCalls += 1;
      if (queryCalls === 1) throw new Error('secret delivery scan detail');
      return await originalQuery(input);
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 100, createAttemptId: () => 'scan-retry-1' });

    expect(logger.warn).toHaveBeenCalledWith(
      '[Channels] outward delivery supervisor work failed',
      { boundary: 'delivery-scan' },
    );
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();

    await runConversationOutwardDeliveryCycle({ context, now: () => 101, createAttemptId: () => 'scan-retry-2' });

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledTimes(1);
    expect(deliveries.rows.get(admitted.record.custodyId)?.value).toMatchObject({
      payload: { state: 'delivered', providerMessageIds: ['provider-message-scan-retry'] },
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
  });

  it('C3 RED logs a production redrive failure with bounded route identity and retries it next wake', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-1',
        scannedThroughSeq: 0,
        hasMore: false,
        items: [],
      };
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['provider-message-redrive-retry'] },
      executionOrigin: providerTransportOrigin,
    }));
    const logger = { warn: vi.fn() };
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
      logger,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(outwardObligation());
    if (admitted.kind !== 'created') throw new Error('Expected retained outward custody.');
    let attemptIdCalls = 0;
    const createAttemptId = (): string => {
      attemptIdCalls += 1;
      if (attemptIdCalls === 1) throw new Error('secret redrive detail');
      return `redrive-retry-${attemptIdCalls}`;
    };

    await runConversationOutwardDeliveryCycle({ context, now: () => 100, createAttemptId });

    expect(logger.warn).toHaveBeenCalledWith(
      '[Channels] outward delivery supervisor work failed',
      {
        boundary: 'delivery-operation',
        connectionId: 'connection-1',
        bindingId: 'binding-1',
      },
    );
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();

    await runConversationOutwardDeliveryCycle({ context, now: () => 101, createAttemptId });

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledTimes(1);
    expect(deliveries.rows.get(admitted.record.custodyId)?.value).toMatchObject({
      payload: { state: 'delivered', providerMessageIds: ['provider-message-redrive-retry'] },
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
  });

  it('observes a typed frontier read failure once and recovers on the existing cadence', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const logger = { warn: vi.fn() };
    const get = state.get.bind(state);
    let unavailable = true;
    vi.spyOn(state, 'get').mockImplementation(async (id) => {
      if (unavailable && id === 'projection-frontier:binding-1') throw new Error('secret storage detail');
      return await get(id);
    });
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage()
      : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        items: [], scannedThroughSeq: 0, hasMore: false });
    const context = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(), logger });
    expect((await runConversationOutwardDeliveryCycle({ context, now: () => 100 })).nextWakeAt).toBe(1_100);
    expect(logger.warn.mock.calls).toEqual([['[Channels] outward delivery supervisor work failed', {
      boundary: 'transcript-projection', bindingId: 'binding-1',
      code: 'channels_projection_frontierUnavailable', retryable: true,
    }]]);
    expect(deliveries.rows.size).toBe(0);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
    unavailable = false;
    logger.warn.mockClear();
    await runConversationOutwardDeliveryCycle({ context, now: () => 1_100 });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('observes an approval-deferred transcript read without treating it as an empty page or retrying the approval', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const logger = { warn: vi.fn() };
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage()
      : { kind: 'approval_request_created', artifactId: 'private-approval', actionId: 'session.transcript.get' });
    const context = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(), logger });
    const result = await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    expect(result.nextWakeAt).toBeUndefined();
    expect(logger.warn.mock.calls).toEqual([['[Channels] outward delivery supervisor work failed', {
      boundary: 'transcript-projection', bindingId: 'binding-1',
      code: 'channels_projection_transcriptUnavailable', retryable: false,
    }]]);
    expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({ lastScannedSeq: 0 });
    expect(deliveries.rows.size).toBe(0);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private-approval');
  });

  it('records a page with no eligible reply once without warning or scheduling another empty read', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const logger = { warn: vi.fn(), info: vi.fn() };
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage()
      : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        items: [], scannedThroughSeq: 0, hasMore: false });
    const context = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(), logger });
    expect((await runConversationOutwardDeliveryCycle({ context, now: () => 100 })).nextWakeAt).toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info.mock.calls).toEqual([['[Channels] outward delivery supervisor work completed', {
      boundary: 'transcript-projection', bindingId: 'binding-1', code: 'channels_projection_idle', retryable: false,
    }]]);
  });

  it.each([{ consumedInputs: [] }, { consumedInputs: [{ localId: 'other-input', origin: { v: 1, producer: 'pluginSession', actor: 'machine',
    sourceAuthority: { mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:other-binding' } } }] }])(
    'records an ineligible repliesOnly answer before advancing its frontier (%j)', async ({ consumedInputs }) => {
      const state = new MemoryCollection();
      const deliveries = new MemoryCollection();
      await seedProjectionState(state);
      const binding = state.rows.get('binding-1');
      if (!binding || !isChannelStateJsonRecord(binding.value.payload)) throw new Error('Expected binding');
      await state.put({ ...binding.value, payload: { ...binding.value.payload,
        target: { ...sessionTarget, policy: { ...sessionTarget.policy, deliveryMode: 'repliesOnly' } },
      } }, { expectedRevision: binding.revision });
      const logger = { warn: vi.fn(), info: vi.fn() };
      const execute = vi.fn(async (action: string, input: Readonly<{ cursor?: string | null }>) => action === 'session.permission.remote.pending.list'
        ? emptyPendingPermissionPage()
        : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
          items: input.cursor === '5' ? [] : [{ kind: 'assistantText', sessionId: 'session-1', seq: 5,
            itemId: 'ineligible-final', turnId: 'ineligible-turn', final: 'completed', text: 'private answer', consumedInputs }],
          scannedThroughSeq: 5, nextCursor: '5', hasMore: false });
      const context = backgroundContext({ state, deliveries, execute, logger,
        executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() });
      expect((await runConversationOutwardDeliveryCycle({ context, now: () => 100 })).nextWakeAt).toBeUndefined();
      expect(logger.info.mock.calls).toContainEqual(['[Channels] outward delivery supervisor work completed', {
        boundary: 'transcript-projection', bindingId: 'binding-1',
        code: 'channels_projection_repliesOnlyInputNotConsumed', retryable: false,
        semanticItemId: 'ineligible-final', turnId: 'ineligible-turn', seq: 5, consumedInputCount: consumedInputs.length,
      }]);
      expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({ lastScannedSeq: 5 });
      expect(deliveries.rows.size).toBe(0);
      expect(logger.warn).not.toHaveBeenCalled();
      expect(JSON.stringify(logger.info.mock.calls)).not.toContain('private answer');
      logger.info.mockClear();
      await runConversationOutwardDeliveryCycle({ context, now: () => 101 });
      expect(logger.info.mock.calls).toEqual([['[Channels] outward delivery supervisor work completed', {
        boundary: 'transcript-projection', bindingId: 'binding-1', code: 'channels_projection_idle', retryable: false,
      }]]);
    },
  );

  it('keeps the answers and questions of a pull request watch in the Session', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const binding = state.rows.get('binding-1');
    if (binding === undefined || !isChannelStateJsonRecord(binding.value.payload)) throw new Error('Expected binding');
    const pullRequest = { repository: 'acme/widgets', number: 5 };
    await state.put({ ...binding.value, payload: { ...binding.value.payload,
      endpoint: { kind: 'githubPullRequest', audience: 'shared', id: 'pr-5', pullRequest },
      target: { ...sessionTarget, pullRequestLink: pullRequest,
        policy: { ...sessionTarget.policy, deliveryMode: 'repliesOnly' },
        pullRequestWatch: { policy: { mode: 'analyse', archiveAfterMerge: false } } },
    } }, { expectedRevision: binding.revision });
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? { requests: [{ kind: 'user_action', requestId: 'question-1', turnId: 'turn-5', createdAtMs: 100,
          agentRequestSummary: { kind: 'user_action', questions: [{ question: 'Which way?', selection: 'text',
            required: true, allowCustom: true, choices: [] }] } }], truncated: false, nextCursor: null }
      : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
          scannedThroughSeq: 5, nextCursor: '5', hasMore: false, items: [{
            kind: 'assistantText', sessionId: 'session-1', seq: 5, itemId: 'final-5', turnId: 'turn-5',
            final: 'completed', text: 'Findings', consumedInputs: [{ localId: 'input-5', origin: {
              v: 1, producer: 'pluginSession', actor: 'machine',
              sourceAuthority: { mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-1' } } }],
          }] });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: ['comment-1'] },
      executionOrigin: providerTransportOrigin }));
    await runConversationOutwardDeliveryCycle({ context: backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver }), now: () => 100 });
    expect(deliver).not.toHaveBeenCalled();
    expect(deliveries.rows.size).toBe(0);
    expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({ lastScannedSeq: 5 });
  });

  it.each([
    { name: 'second answer after a delivered frontier', firstSeq: 5, finalSeq: 9 },
    { name: 'answer to an attachment-backed shareable user item', firstSeq: 0, finalSeq: 5 },
  ])('delivers $name exactly once through the real projection and custody owners', async ({ firstSeq, finalSeq }) => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const binding = state.rows.get('binding-1');
    if (binding === undefined || !isChannelStateJsonRecord(binding.value.payload)) throw new Error('Expected binding');
    await state.put({ ...binding.value, payload: { ...binding.value.payload,
      target: { ...sessionTarget, policy: { ...sessionTarget.policy, deliveryMode: 'repliesOnly' } },
    } }, { expectedRevision: binding.revision });
    // Reduced public page shapes: user3/final5, then user7/final9. Files do
    // not cross this closed boundary; only their shareable user text does.
    // Source authority is the plugin-scoped contract, absent from CLI reads.
    let publishedSeq = firstSeq || finalSeq;
    const execute = vi.fn(async (action: string, input: Readonly<{ cursor?: string | null }>) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      return {
        ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: publishedSeq, nextCursor: String(publishedSeq), hasMore: false,
        items: input.cursor === String(publishedSeq) ? [] : [{
          kind: 'userText', sessionId: 'session-1', seq: publishedSeq - 2,
          itemId: `input-${publishedSeq}`, localId: `input-${publishedSeq}`, text: 'Question',
          origin: { v: 1, producer: 'pluginSession', actor: 'machine',
            sourceAuthority: { mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-1' } },
        }, {
          kind: 'assistantText', sessionId: 'session-1', seq: publishedSeq, itemId: `final-${publishedSeq}`,
          turnId: `turn-${publishedSeq}`, final: 'completed', text: 'Answer',
          consumedInputs: [{ localId: `input-${publishedSeq}`, origin: {
            v: 1, producer: 'pluginSession', actor: 'machine',
            sourceAuthority: { mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-1' },
          } }],
        }],
      };
    });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: [`receipt-${publishedSeq}`] },
      executionOrigin: providerTransportOrigin }));
    const context = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    if (firstSeq > 0) {
      expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({ lastScannedSeq: firstSeq });
      publishedSeq = finalSeq;
      await runConversationOutwardDeliveryCycle({ context, now: () => 101 });
    }
    await runConversationOutwardDeliveryCycle({ context, now: () => 102 });
    expect(deliver).toHaveBeenCalledTimes(firstSeq > 0 ? 2 : 1);
    expect([...deliveries.rows.values()].map(row => row.value.payload)).toEqual(
      (firstSeq > 0 ? [firstSeq, finalSeq] : [finalSeq]).map(seq => expect.objectContaining({
        state: 'delivered', providerMessageIds: [`receipt-${seq}`],
      })),
    );
    expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({ lastScannedSeq: finalSeq });
  });

  it.each([
    { state: 'delivered', result: { kind: 'delivered', providerMessageIds: ['private-receipt'] } },
    { state: 'notSent', result: { kind: 'notDelivered', retry: 'never' } },
    { state: 'retryDue', result: { kind: 'notDelivered', retry: 'after', retryAfterMs: 5_000 } },
    { state: 'outcomeUnknown', result: { kind: 'outcomeUnknown', providerMessageIds: ['private-receipt'] } },
    { state: 'outcomeUnknown', result: { kind: 'outcomeUnknown' }, throws: true },
    { state: 'partial', result: { kind: 'partial', providerMessageIds: ['private-receipt'], failedChunk: 1 } },
    { state: 'retryDue', result: { kind: 'notReady', reason: 'network', diagnostic: 'private provider error and address' } },
  ] satisfies readonly { state: string; result: ConversationDeliveryResultV1; throws?: boolean }[])(
    'records a $state attempt settlement once with content-free provider evidence', async (scenario) => {
    const { state: settledState, result } = scenario;
    const throws = 'throws' in scenario && scenario.throws;
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const logger = { info: vi.fn(), warn: vi.fn() };
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage()
      : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        items: [{ kind: 'assistantText', sessionId: 'session-1', seq: 5, itemId: 'final-5',
          turnId: 'turn-5', final: 'completed', text: 'private answer', consumedInputs: [] }],
        scannedThroughSeq: 5, nextCursor: '5', hasMore: false });
    const deliver = vi.fn(async () => {
      if (throws) throw new PluginError({ code: 'service_unavailable', retryable: true, message: 'private provider exception', details: { token: 'private credential' } });
      return { result, executionOrigin: providerTransportOrigin };
    });
    const context = backgroundContext({ state, deliveries, execute, logger,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    const row = [...deliveries.rows.values()][0];
    const records = () => [...logger.info.mock.calls, ...logger.warn.mock.calls]
      .map(call => call[1]).filter(detail => detail.custodyId !== undefined);
    expect(records()).toEqual([{
      boundary: 'transcript-projection', bindingId: 'binding-1',
      code: `channels_projection_${settledState}`, retryable: settledState === 'retryDue',
      custodyId: row?.rowId, attemptCount: 1, settledState,
      settlementStatus: 'settled', providerOperation: 'deliver', providerResultKind: result.kind,
      ...(throws ? { failureCause: { code: 'service_unavailable', retryable: true } } : {}),
      ...('retry' in result ? { providerRetry: result.retry } : {}),
      ...('reason' in result ? { providerResultCode: result.reason } : {}),
      ...(settledState === 'retryDue' ? { retryNotBefore: result.kind === 'notReady' ? 1_100 : 5_100 } : {}),
    }]);
    expect(row?.value.payload).toMatchObject({ state: settledState, attemptCount: 1 });
    // A blocked projection can rejoin this same row before retry is due;
    // terminal rows can also be revisited if their frontier write was lost.
    const frontier = state.rows.get('projection-frontier:binding-1');
    if (frontier === undefined) throw new Error('Expected projection frontier');
    await state.put(createConversationSessionProjectionFrontierRow({
      bindingId: 'binding-1', targetSessionId: 'session-1', transcriptCursor: null,
      lastScannedSeq: 0, revision: 1, now: 0,
    }), { expectedRevision: frontier.revision });
    await runConversationOutwardDeliveryCycle({ context, now: () => 101 });
    expect(records()).toHaveLength(1);
    expect(deliver).toHaveBeenCalledOnce();
    if (settledState === 'retryDue') {
      // Rejoining retained custody before its real deadline is expected work,
      // not a second provider failure. Keep the original failed attempt visible.
      expect(logger.warn.mock.calls.map(([, detail]) => detail.code))
        .not.toContain('channels_projection_notDue');
      expect(logger.info).toHaveBeenCalledWith('[Channels] outward delivery supervisor work completed', {
        boundary: 'transcript-projection', bindingId: 'binding-1',
        code: 'channels_projection_notDue', retryable: false,
      });
    }
    const serialized = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls]);
    for (const secret of ['private answer', 'private-receipt', 'private provider error and address']) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('settles known provider acceptance after local cancellation while keeping abort diagnostics silent', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const controller = new AbortController();
    const logger = { warn: vi.fn() };
    const context = { ...backgroundContext({ state, deliveries, execute: vi.fn(), logger,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(async () => {
        controller.abort();
        return { result: { kind: 'delivered', providerMessageIds: ['private-receipt'] }, executionOrigin: providerTransportOrigin };
      }),
    }), signal: controller.signal };
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: context.signal, now: () => 0 });
    const admitted = await store.ensure(outwardObligation());
    if (admitted.kind !== 'created') throw new Error('Expected retained custody');
    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    expect(context.services.actions.executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledOnce();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(deliveries.rows.get(admitted.record.custodyId)?.value.payload).toMatchObject({
      state: 'delivered', providerMessageIds: ['private-receipt'],
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private-receipt');
  });

  it('records a retained delivery terminal refusal through the same work record without needing a projection item', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const logger = { warn: vi.fn() };
    const execute = vi.fn(async (action: string) => action === 'session.permission.remote.pending.list'
      ? emptyPendingPermissionPage()
      : { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        items: [], scannedThroughSeq: 0, hasMore: false });
    const context = backgroundContext({ state, deliveries, execute, logger,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(async () => ({
        result: { kind: 'notDelivered', retry: 'never' }, executionOrigin: providerTransportOrigin,
      })) });
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: context.signal, now: () => 0 });
    const admitted = await store.ensure(outwardObligation());
    if (admitted.kind !== 'created') throw new Error('Expected retained custody');
    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    expect(logger.warn.mock.calls).toEqual([['[Channels] outward delivery supervisor work failed', {
      boundary: 'delivery-operation', connectionId: 'connection-1', bindingId: 'binding-1',
      code: 'channels_delivery_notSent', retryable: false,
      custodyId: admitted.record.custodyId, attemptCount: 1, settledState: 'notSent',
      settlementStatus: 'settled', providerOperation: 'deliver', providerResultKind: 'notDelivered', providerRetry: 'never',
    }]]);
    expect(deliveries.rows.get(admitted.record.custodyId)?.value).toMatchObject({
      attention: true, payload: { state: 'notSent', reason: 'providerRefused' },
    });
  });

  it.each(['unavailable', 'publicationBarrier', 'permanentRefusal'] as const)(
    'uses the existing recovery deadline for a retained notice baseline: %s', async failure => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const rowId = createConversationSessionProjectionFrontierRowId('binding-1');
    const row = state.rows.get(rowId);
    if (row === undefined) throw new Error('Expected projection frontier');
    const notice = { kind: 'historyGap', reason: 'cursorRejected', reportedAt: 50 };
    await state.put(createConversationSessionProjectionFrontierRow({
      bindingId: 'binding-1', targetSessionId: 'session-1', transcriptCursor: notice,
      lastScannedSeq: 0, revision: 2, now: 50,
    }), { expectedRevision: row.revision });
    let baselineReads = 0;
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      baselineReads++;
      if (failure === 'permanentRefusal') throw new PluginError({
        code: 'unsupported_action', retryable: false, message: 'private baseline refusal',
      });
      if (baselineReads <= 2 && failure === 'unavailable') throw new PluginError({
        code: 'service_unavailable', retryable: true, message: 'private baseline outage',
      });
      return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: baselineReads <= 2 && failure === 'publicationBarrier' ? 0 : 5,
        ...(baselineReads <= 2 && failure === 'publicationBarrier' ? {} : { nextCursor: '5' }),
        hasMore: baselineReads <= 2 && failure === 'publicationBarrier', items: [] };
    });
    // The Account watch boundary delivers no external invalidation in this
    // scenario. Recovery must use the incumbent deadline, not a later event.
    const watch = () => ({ dispose() {} });
    Object.assign(state, { watch });
    Object.assign(deliveries, { watch });
    const generation = new AbortController();
    const logger = { warn: vi.fn() };
    const context = { ...backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(), logger }), signal: generation.signal };
    const supervisor = createConversationOutwardDeliverySupervisor();
    const run = supervisor.run(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(baselineReads).toBe(1);
      if (failure === 'permanentRefusal') {
        await vi.advanceTimersByTimeAsync(60_000);
        expect(baselineReads).toBe(1);
        expect(logger.warn).toHaveBeenCalledWith('[Channels] outward delivery supervisor work failed', {
          boundary: 'transcript-projection', bindingId: 'binding-1', code: 'unsupported_action', retryable: false,
        });
      } else {
        await vi.advanceTimersByTimeAsync(1_000);
        expect(baselineReads).toBe(2);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(baselineReads).toBe(3);
        expect(state.rows.get(rowId)?.value).toMatchObject({
          payload: { transcriptCursor: { ...notice, cursor: '5' }, lastScannedSeq: 5 },
        });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(baselineReads).toBe(3);
      }
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private');
      expect(deliveries.rows.size).toBe(0);
    } finally {
      generation.abort(); await run; await supervisor.dispose(); vi.useRealTimers();
    }
  });

  it.each(['transcript', 'custody'] as const)('recovers a failed %s read through projection and custody without a new invalidation or duplicate reply', async (boundary) => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const binding = state.rows.get('binding-1');
    if (binding === undefined || !isChannelStateJsonRecord(binding.value.payload)) throw new Error('Expected binding');
    await state.put({ ...binding.value, payload: { ...binding.value.payload,
      target: { ...sessionTarget, policy: { ...sessionTarget.policy, deliveryMode: 'repliesOnly' } },
    } }, { expectedRevision: binding.revision });
    const logger = { warn: vi.fn() };
    let available = false;
    const execute = vi.fn(async (action: string, input: Readonly<{ cursor?: string | null }>) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      if (!available && boundary === 'transcript') throw new PluginError({ code: 'service_unavailable', retryable: true, message: 'secret transcript read detail' });
      return {
        ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 5, nextCursor: '5', hasMore: false,
        items: input.cursor === '5' ? [] : [{
          kind: 'assistantText', sessionId: 'session-1', seq: 5, itemId: 'recovered-final',
          turnId: 'turn-1', final: 'completed', text: 'Recovered answer',
          consumedInputs: [{ localId: 'input-1', origin: {
            v: 1, producer: 'pluginSession', actor: 'machine',
            sourceAuthority: { mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-1' },
          } }],
        }],
      };
    });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: ['recovered-receipt'] },
      executionOrigin: providerTransportOrigin }));
    const getDelivery = deliveries.get.bind(deliveries);
    vi.spyOn(deliveries, 'get').mockImplementation(async (id) => {
      if (!available && boundary === 'custody') throw new PluginError({ code: 'service_unavailable', retryable: true, message: 'secret custody read detail' });
      return await getDelivery(id);
    });
    const context = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver, logger });

    const failed = await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    expect(failed.nextWakeAt).toBe(1_100);
    expect(logger.warn).toHaveBeenCalledWith('[Channels] outward delivery supervisor work failed', {
      boundary: 'transcript-projection', bindingId: 'binding-1',
      code: boundary === 'transcript' ? 'service_unavailable' : 'channels_projection_custodyUnavailable', retryable: true,
      ...(boundary === 'custody' ? { failureCause: { code: 'service_unavailable', retryable: true } } : {}),
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
    expect(deliveries.rows.size).toBe(0);
    expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({ lastScannedSeq: 0 });

    available = true;
    await runConversationOutwardDeliveryCycle({ context, now: () => 1_100 });
    expect([...deliveries.rows.values()].map(row => row.value.payload)).toEqual([
      expect.objectContaining({ state: 'delivered', providerMessageIds: ['recovered-receipt'] }),
    ]);
    expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({
      transcriptCursor: '5', lastScannedSeq: 5,
    });
    await runConversationOutwardDeliveryCycle({ context, now: () => 1_101 });
    expect(deliveries.rows.size).toBe(1);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('C3 RED logs binding discovery and transcript projection failures, then stays silent for abort', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const logger = { warn: vi.fn() };
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-1',
        scannedThroughSeq: 1,
        hasMore: false,
        items: [{
          kind: 'userText',
          sessionId: 'session-1',
          seq: 1,
          itemId: 'semantic-projection-retry',
          localId: 'local-projection-retry',
          text: 'Projection retry body.',
          origin: { v: 1, producer: 'pluginSession', actor: 'collaborator' },
        }],
      };
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['provider-message-projection-retry'] },
      executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin,
      logger,
    });
    const originalQuery = state.query.bind(state);
    let queryCalls = 0;
    vi.spyOn(state, 'query').mockImplementation(async (input) => {
      queryCalls += 1;
      // Finalization reads connections then bindings before the supervisor's
      // canonical binding-discovery reread on the same wake.
      if (queryCalls === 3) throw new Error('secret binding discovery detail');
      return await originalQuery(input);
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });

    expect(logger.warn).toHaveBeenCalledWith(
      '[Channels] outward delivery supervisor work failed',
      { boundary: 'binding-discovery' },
    );
    expect(execute).not.toHaveBeenCalled();

    let attemptIdCalls = 0;
    const createAttemptId = (): string => {
      attemptIdCalls += 1;
      if (attemptIdCalls === 1) throw new Error('secret transcript projection detail');
      return `projection-retry-${attemptIdCalls}`;
    };
    await runConversationOutwardDeliveryCycle({ context, now: () => 101, createAttemptId });

    expect(logger.warn).toHaveBeenNthCalledWith(
      2,
      '[Channels] outward delivery supervisor work failed',
      { boundary: 'transcript-projection', bindingId: 'binding-1' },
    );
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();

    const abort = new AbortController();
    abort.abort(new Error('cancelled'));
    const abortedContext = {
      ...context,
      signal: abort.signal,
    } satisfies BackgroundServiceContext;
    await runConversationOutwardDeliveryCycle({ context: abortedContext, now: () => 102 });
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
  });

  it.each(['blocked', 'attempting'] as const)(
    'retains the ingress census while a %s obligation remains beyond one finalization page',
    async (phase) => {
      const state = new MemoryCollection();
      const deliveries = new MemoryCollection();
      const { finalObligationId } = await seedFinalizingIngressRelations({
        state,
        finalObligationPhase: phase,
      });
      const execute = vi.fn(async () => {
        throw new Error('Finalizing rows must not project a transcript.');
      });
      const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => {
        throw new Error('Finalizing rows must not issue a provider delivery.');
      });
      const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin });

      await runConversationOutwardDeliveryCycle({ context, now: () => 10 });

      expect(state.rows.get(FINALIZING_INGRESS_CENSUS_ID)?.deleted).not.toBe(true);
      expect(state.rows.get(FINALIZING_CONNECTION_ID)?.deleted).not.toBe(true);
      const retainedObligations = [...state.rows.values()].filter((row) => (
        row.value['record-kind'] === 'ingress-obligation'
      ));
      expect(retainedObligations).toHaveLength(FINALIZING_INGRESS_RELATION_COUNT);
      if (phase === 'blocked') {
        // A blocked row has no effect in flight and no due-time owner. The
        // deletion owner must make it terminal so cleanup cannot wedge.
        expect(state.rows.get(finalObligationId)).toMatchObject({
          deleted: false,
          value: {
            terminal: true,
            payload: {
              lifecycle: { phase: 'terminal' },
              disposition: 'connectionDeleted',
            },
          },
        });
      } else {
        // An attempting row may already have crossed provider I/O and remains
        // with its incumbent reconciliation owner.
        expect(state.rows.get(finalObligationId)).toMatchObject({
          deleted: false,
          value: { terminal: false, payload: { lifecycle: { phase: 'attempting' } } },
        });
      }
      expect(execute).not.toHaveBeenCalled();
      expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();
    },
  );

  it('progresses all-terminal ingress cleanup before deleting the shared census and connection', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const { bindingIds, reservationId } = await seedFinalizingIngressRelations({
      state,
      finalObligationPhase: 'terminal',
    });
    const execute = vi.fn(async () => {
      throw new Error('Finalizing rows must not project a transcript.');
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => {
      throw new Error('Finalizing rows must not issue a provider delivery.');
    });
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin });

    await runConversationOutwardDeliveryCycle({ context, now: () => 10 });

    expect(state.rows.get(FINALIZING_INGRESS_CENSUS_ID)?.deleted).not.toBe(true);
    expect({
      bindingDeleted: bindingIds.filter((bindingId) => state.rows.get(bindingId)?.deleted === true).length,
      obligationDeleted: [...state.rows.values()]
        .filter((row) => row.value['record-kind'] === 'ingress-obligation' && row.deleted === true).length,
    }).toEqual({
      bindingDeleted: FINALIZING_INGRESS_RELATION_COUNT - 1,
      obligationDeleted: FINALIZING_INGRESS_RELATION_COUNT - 1,
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 11 });
    expect(state.rows.get(FINALIZING_INGRESS_CENSUS_ID)?.deleted).toBe(true);
    expect(state.rows.get(FINALIZING_CONNECTION_ID)?.deleted).not.toBe(true);

    await runConversationOutwardDeliveryCycle({ context, now: () => 12 });
    expect(state.rows.get(FINALIZING_CONNECTION_ID)?.deleted).toBe(true);
    expect(state.rows.get(reservationId)?.deleted).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).not.toHaveBeenCalled();
  });

  it('refuses a captured Discussion reply after its frontier advances during the content read', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedDiscussionProjectionState(state);
    const root = discussionMessage('inbound-1', 1, 'External input', { localId: `channels:9:binding-1:${'a'.repeat(43)}` });
    const execute = vi.fn(async (_action: string, input: { messageId?: string }) => {
      if (input.messageId === root.id) return { v: 1, serverId: 'srv_account_one', discussionId: 'discussion-1',
        messages: [root], messageSeq: 2, incomplete: false, hasMoreOlder: false };
      await state.put(createConversationDiscussionProjectionFrontierRow({ bindingId: 'binding-1',
        targetDiscussionId: 'discussion-1', lastScannedSeq: 2, now: 100 }), { expectedRevision: 1 });
      return { v: 1, serverId: 'srv_account_one', discussionId: 'discussion-1',
        messages: [discussionMessage('captured-reply', 2, 'Captured reply', { replyTo: root.id })],
        messageSeq: 2, incomplete: false, hasMoreOlder: false };
    });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: ['stale-reply'] }, executionOrigin: providerTransportOrigin }));
    await runConversationOutwardDeliveryCycle({ context: backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver }), now: () => 100 });
    expect(deliveries.rows.size).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
    expect(state.rows.get(createConversationSessionProjectionFrontierRowId('binding-1'))?.value.payload).toMatchObject({ lastScannedSeq: 2 });
  });

  it('projects only own threaded Discussion replies through outward custody once across replay', async () => {
    // A lost frontier CAS forces replay of already-delivered persisted custody.
    const state = new MemoryCollection({ conflictNextBatch: true });
    const deliveries = new MemoryCollection();
    await seedDiscussionProjectionState(state);
    const root = discussionMessage('inbound-1', 1, 'External input', {
      localId: `channels:9:binding-1:${'a'.repeat(43)}`,
    });
    const messages = [
      discussionMessage('answer-1', 2, 'Human answer', { replyTo: root.id }),
      { ...discussionMessage('answer-2', 3, 'Nested Agent answer', { replyTo: 'answer-1' }),
        producerV1: { v: 1 as const, kind: 'agent' as const, sessionId: 'agent-session-1' } },
      { ...discussionMessage('workflow-answer', 4, 'unused', { replyTo: root.id }),
        content: { kind: 'workflow_result' as const, summary: 'Workflow answer', value: { result: true },
          source: { runId: 'run-1', invocationRecordId: 'invocation-1', invocationAttempt: '1' } } },
      { ...discussionMessage('doc-answer', 5, 'unused', { replyTo: root.id }),
        content: { kind: 'doc_passage_comment' as const, content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Passage answer' }] },
          passage: { ref: { artifactId: 'doc-1', kind: 'doc' as const, serverId: 'srv_account_one' },
            revision: { headerVersion: 1, bodyVersion: 1 }, range: { start: 0, end: 1 }, quote: 'Q' } } },
      discussionMessage('other-inbound', 6, 'Other binding input', { localId: `channels:9:binding-2:${'b'.repeat(43)}` }),
      discussionMessage('other-answer', 7, 'Other answer', { replyTo: 'other-inbound' }),
      discussionMessage('own-inbound', 8, 'Do not echo', { localId: `channels:9:binding-1:${'c'.repeat(43)}` }),
      discussionMessage('unthreaded', 9, 'No implicit mirror'),
    ];
    const execute = vi.fn(async (action: string, input: { afterSeq?: number; messageId?: string }) => {
      if (action !== 'discussion.read') throw new Error(`Unexpected Action ${action}`);
      return { v: 1, serverId: 'srv_account_one', discussionId: 'discussion-1',
        messages: input.messageId === root.id ? [root] : messages.filter(message => message.seq > (input.afterSeq ?? 0)).slice(0, 4),
        messageSeq: 9, incomplete: false, hasMoreOlder: false };
    });
    const deliver = vi.fn(async (_operation: unknown, _input: ConversationDeliveryInputV1) => ({
      result: { kind: 'delivered', providerMessageIds: ['reply'] }, executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    expect(execute.mock.calls.filter(([, input]) => input.messageId === root.id)).toHaveLength(1);
    for (let wake = 1; wake < 4; wake++) await runConversationOutwardDeliveryCycle({ context, now: () => 100 + wake });
    expect(deliver.mock.calls.map(([, input]) => input.content.text)).toEqual(['Human answer', 'Nested Agent answer', 'Workflow answer', 'Passage answer']);
    expect(execute.mock.calls.filter(([, input]) => input.messageId === root.id)).toHaveLength(2);
    expect([...deliveries.rows.values()]).toMatchObject([
      { value: { payload: { state: 'delivered', source: { kind: 'discussionProjection', discussionId: 'discussion-1', semanticItemId: 'answer-1' } } } },
      { value: { payload: { state: 'delivered', source: { kind: 'discussionProjection', semanticItemId: 'answer-2' } } } },
      { value: { payload: { state: 'delivered', source: { kind: 'discussionProjection', semanticItemId: 'workflow-answer' } } } },
      { value: { payload: { state: 'delivered', source: { kind: 'discussionProjection', semanticItemId: 'doc-answer' } } } },
    ]);
    expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toEqual({ targetDiscussionId: 'discussion-1', lastScannedSeq: 9 });
  });

  it('settles an unknown future binding target as unavailable without reading a Session or provider', async () => {
    const state = new MemoryCollection();
    const binding = bindingRow();
    await state.put({ ...binding, payload: { ...binding.payload, target: { kind: 'future-target' } } }, { expectedRevision: 'absent' });
    await expect(readConversationPermissionWaitMediationSource({ stateCollection: state as never,
      bindingId: 'binding-1', signal: new AbortController().signal })).resolves.toEqual({ kind: 'unavailable', reason: 'bindingUnavailable' });
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    const execute = vi.fn();
    const deliver = vi.fn();
    const result = await runConversationOutwardDeliveryCycle({ context: backgroundContext({ state,
      deliveries: new MemoryCollection(), execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver }), now: () => 100 });
    expect(result.nextWakeAt).toBeUndefined();
    expect(result.nextBindingIds).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('preserves the Discussion frontier and settles unreadable reply ancestry without a retry loop', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedDiscussionProjectionState(state);
    const execute = vi.fn(async (_action: string, input: { messageId?: string }) => ({
      v: 1, serverId: 'srv_account_one', discussionId: 'discussion-1', messageSeq: 2, incomplete: false, hasMoreOlder: false,
      messages: input.messageId ? [] : [discussionMessage('answer', 2, 'Unreadable ancestor', { replyTo: 'missing-parent' })],
    }));
    const deliver = vi.fn();
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    const result = await runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    expect(context.services.logger.warn).toHaveBeenCalledWith('[Channels] outward delivery supervisor work failed',
      expect.objectContaining({ code: 'discussion_content_unavailable', retryable: false }));
    expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toEqual({ targetDiscussionId: 'discussion-1', lastScannedSeq: 1 });
    expect(result.nextWakeAt).toBeUndefined();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('observes Discussion pushes lazily once and reads only affected bindings without polling', async () => {
    vi.useFakeTimers();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedDiscussionProjectionState(state);
    const firstBinding = state.rows.get('binding-1');
    if (firstBinding === undefined || !isChannelStateJsonRecord(firstBinding.value.payload)) throw new Error('Expected binding');
    await state.put({ ...firstBinding.value, id: 'binding-2', 'binding-id': 'binding-2',
      payload: { ...firstBinding.value.payload, target: { kind: 'discussion', discussionId: 'discussion-2', policy: { deliveryMode: 'repliesOnly' } } } },
    { expectedRevision: 'absent' });
    await state.put(createConversationDiscussionProjectionFrontierRow({ bindingId: 'binding-2',
      targetDiscussionId: 'discussion-2', lastScannedSeq: 0, now: 0 }), { expectedRevision: 'absent' });
    const generation = new AbortController();
    const listeners = new Set<(event: HostEventEnvelope) => void>();
    const dispose = vi.fn();
    // The host event transport is the system boundary; the supervisor and its cycle remain real.
    const subscribe: HostEvents['subscribe'] = vi.fn((target, listener) => {
      expect(target).toEqual({ eventId: '@happier/session/discussion-invalidated', scope: { kind: 'account' } });
      const relay = (event: HostEventEnvelope) => { void listener(event as never); };
      listeners.add(relay);
      return { dispose() { dispose(); listeners.delete(relay); } };
    });
    let answer = false;
    const root = discussionMessage('inbound-1', 1, 'External input', { localId: `channels:9:binding-1:${'a'.repeat(43)}` });
    const execute = vi.fn(async (action: string, input: { discussionId: string; afterSeq?: number; messageId?: string }) => {
      if (action !== 'discussion.read') throw new Error(`Unexpected Action ${action}`);
      expect(listeners.size).toBe(1);
      if (input.discussionId === 'discussion-2') return { v: 1, serverId: 'srv_account_one', discussionId: 'discussion-2',
        messageSeq: 0, incomplete: false, hasMoreOlder: false, messages: [] };
      return { v: 1, serverId: 'srv_account_one', discussionId: 'discussion-1', messageSeq: answer ? 2 : 1,
        incomplete: false, hasMoreOlder: false,
        messages: input.messageId ? [root] : answer && (input.afterSeq ?? 0) < 2
          ? [discussionMessage('pushed-answer', 2, 'Pushed answer', { replyTo: root.id })] : [] };
    });
    const deliver = vi.fn(async () => ({ result: { kind: 'delivered', providerMessageIds: ['push'] }, executionOrigin: providerTransportOrigin }));
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    const stateReads = vi.spyOn(state, 'get');
    const queries = vi.spyOn(state, 'query');
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run({ ...context, signal: generation.signal,
      services: { ...context.services, events: { ...context.services.events, host: { subscribe } } } });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(subscribe).toHaveBeenCalledOnce();
      const readsBefore = stateReads.mock.calls.length;
      const queriesBefore = queries.mock.calls.length;
      const actionsBefore = execute.mock.calls.length;
      const otherBindingReadsBefore = stateReads.mock.calls.filter(([rowId]) => rowId === 'binding-2').length;
      for (let ordinal = 0; ordinal < 100; ordinal++) {
        for (const listener of listeners) listener({ eventId: '@happier/session/discussion-invalidated',
          scope: { kind: 'account' }, payload: { discussionId: `unrelated-${ordinal}`, revision: ordinal } });
      }
      await vi.advanceTimersByTimeAsync(60_000);
      expect(stateReads).toHaveBeenCalledTimes(readsBefore);
      expect(queries).toHaveBeenCalledTimes(queriesBefore);
      expect(execute).toHaveBeenCalledTimes(actionsBefore);
      answer = true;
      for (const listener of listeners) listener({ eventId: '@happier/session/discussion-invalidated',
        scope: { kind: 'account' }, payload: { discussionId: 'discussion-1', revision: 101 } });
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledOnce(), { interval: 0 });
      expect(execute.mock.calls.length).toBeGreaterThan(actionsBefore);
      expect(stateReads.mock.calls.filter(([rowId]) => rowId === 'binding-2')).toHaveLength(otherBindingReadsBefore);
      const binding = state.rows.get('binding-1');
      if (binding === undefined || !isChannelStateJsonRecord(binding.value.payload)) throw new Error('Expected binding');
      await state.put({ ...binding.value, payload: { ...binding.value.payload, enabled: false } }, { expectedRevision: binding.revision });
      await vi.advanceTimersByTimeAsync(0);
      expect(listeners.size).toBe(1);
      const remaining = state.rows.get('binding-2');
      if (remaining === undefined || !isChannelStateJsonRecord(remaining.value.payload)) throw new Error('Expected binding');
      await state.put({ ...remaining.value, payload: { ...remaining.value.payload, enabled: false } }, { expectedRevision: remaining.revision });
      await vi.advanceTimersByTimeAsync(0);
      expect(listeners.size).toBe(0);
    } finally { generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers(); }
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('parks an installed binding after a broad Collection hint and delivers one reply on the Session push', async () => {
    vi.useFakeTimers();
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const frontierId = createConversationSessionProjectionFrontierRowId('binding-1');
    let publishCollectionHint: (() => void) | undefined;
    const watch = state.watch.bind(state);
    vi.spyOn(state, 'watch').mockImplementation((query, listener) => {
      if ('index' in query && query.index === CHANNEL_STATE_INDEX_ID.byKind) {
        publishCollectionHint = () => {
          // A Collection change without index keys can name a row outside
          // this watch's prefixes. Cut 68 surfaced a projection-frontier ID.
          const notice = { kind: 'changed' as const, changeCursor: 10, rowIds: [frontierId] };
          listener(notice);
        };
      }
      return watch(query, listener);
    });
    const reads = [vi.spyOn(state, 'get'), vi.spyOn(state, 'query'),
      vi.spyOn(deliveries, 'get'), vi.spyOn(deliveries, 'query')];
    const readCount = () => reads.reduce((count, read) => count + read.mock.calls.length, 0);
    let publishSessionMessage: (() => void) | undefined;
    let hasReply = false;
    const execute = vi.fn(async (action: string, request: { cursor?: string | null }) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      return { ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: hasReply ? 1 : 0, nextCursor: hasReply ? '1' : '0', hasMore: false,
        items: hasReply && request.cursor !== '1' ? [{
          kind: 'assistantText', sessionId: 'session-1', seq: 1, itemId: 'idle-push-reply',
          turnId: 'turn-1', final: 'completed', text: 'Reply after idle', consumedInputs: [],
        }] : [] };
    });
    const deliver = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['idle-push-receipt'] },
      executionOrigin: providerTransportOrigin,
    }));
    const context = { ...backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver,
      watchSession: listener => { publishSessionMessage = listener; return { dispose() {} }; },
    }), signal: generation.signal };
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate }, services: context.services });
    const runner = activation.registration('backgroundServices', 'outward-delivery-supervisor');
    if (!runner) throw new Error('Expected registered outward supervisor');
    const running = runner(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(deliveries.rows.size).toBe(0);
      if (!publishCollectionHint || !publishSessionMessage) throw new Error('Expected active Collection and Session watches');
      publishCollectionHint();
      await vi.advanceTimersByTimeAsync(0);
      const afterHint = readCount();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readCount() - afterHint, 'Collection gets and queries per idle minute').toBe(0);
      expect(deliver).not.toHaveBeenCalled();

      hasReply = true;
      publishSessionMessage();
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect([...deliveries.rows.values()].map(row => row.value.payload)).toEqual([
        expect.objectContaining({ state: 'delivered', providerMessageIds: ['idle-push-receipt'] }),
      ]), { interval: 0 });
      const afterDelivery = readCount();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readCount() - afterDelivery).toBe(0);
      expect(deliver).toHaveBeenCalledOnce();
    } finally {
      generation.abort();
      await running;
      await activation.dispose();
      vi.useRealTimers();
    }
  });

  it.each(['completion', 'shutdown', 'late retry'] as const)('delivers a later collection wake through activation while a sibling binding remains pending until %s', async finish => {
    vi.useFakeTimers();
    const generation = new AbortController();
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const binding = bindingRow();
    await state.put({ ...binding, id: 'binding-2', 'binding-id': 'binding-2', 'session-id': 'session-2', payload: {
      ...binding.payload, target: { ...binding.payload.target, sessionId: 'session-2' },
    } }, { expectedRevision: 'absent' });
    await state.put(createConversationSessionProjectionFrontierRow({ bindingId: 'binding-2', targetSessionId: 'session-2',
      transcriptCursor: null, lastScannedSeq: 0, revision: 1, now: 0 }), { expectedRevision: 'absent' });
    let releaseHeld = () => {};
    const held = new Promise<void>(resolve => { releaseHeld = resolve; });
    let answer = false;
    let siblingAnswer = false;
    let heldReads = 0;
    const changed = new Map<string, (event?: SessionEvent) => void>();
    const execute = vi.fn(async (action: string, request: { sessionId: string; cursor?: string }) => {
      if (action === 'session.permission.remote.pending.list') {
        return emptyPendingPermissionPage();
      }
      const hasAnswer = request.sessionId === 'session-2' ? answer : siblingAnswer;
      if (request.sessionId === 'session-1') {
        heldReads += 1;
        await held;
        if (finish === 'late retry' && heldReads === 1) throw new Error('Session transport unavailable');
      }
      return { ok: true, projection: 'externalShareableV1', sessionId: request.sessionId,
        scannedThroughSeq: hasAnswer ? 1 : 0,
        nextCursor: hasAnswer ? '1' : '0', hasMore: false,
        items: hasAnswer && request.cursor !== '1' ? [{ kind: 'assistantText',
          sessionId: request.sessionId, seq: 1, itemId: 'answer', turnId: 'turn', final: 'completed',
          text: `Answer from ${request.sessionId}`, consumedInputs: [] }] : [] };
    });
    const deliveredTexts: string[] = [];
    const deliver = vi.fn(async (_operation: unknown, request: unknown) => {
      const delivery = ConversationDeliveryInputV1Schema.parse(request);
      deliveredTexts.push(delivery.content.text);
      return { result: { kind: 'delivered', providerMessageIds: [delivery.content.text] }, executionOrigin: providerTransportOrigin };
    });
    const context = { ...backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver,
      watchSession: (listener, sessionId) => { changed.set(sessionId, listener); return { dispose() { changed.delete(sessionId); } }; },
    }), signal: generation.signal };
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate }, services: context.services });
    const runner = activation.registration('backgroundServices', 'outward-delivery-supervisor');
    if (!runner) throw new Error('Expected registered outward supervisor');
    const running = runner(context);
    const storedReplies = (bindingId: string) => [...deliveries.rows.values()]
      .filter(row => row.value['binding-id'] === bindingId).map(row => row.value.payload);
    const expectDeliveredReply = (bindingId: string, sessionId: string) => {
      expect(storedReplies(bindingId)).toEqual([expect.objectContaining({
        state: 'delivered', source: { kind: 'sessionProjection', sessionId, semanticItemId: 'answer' },
        providerMessageIds: [`Answer from ${sessionId}`],
      })]);
      expect(state.rows.get(`projection-frontier:${bindingId}`)?.value.payload).toMatchObject({
        transcriptCursor: '1', lastScannedSeq: 1,
      });
    };
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(changed.has('session-2')).toBe(true);
      await vi.waitFor(() => expect(execute.mock.calls.some(([action, request]) => action === 'session.transcript.get' && request.sessionId === 'session-2')).toBe(true));
      answer = true;
      if (finish === 'late retry') changed.get('session-2')?.();
      else {
        const current = state.rows.get('binding-2')!;
        await state.put({ ...current.value, 'updated-at': 1 }, { expectedRevision: current.revision });
      }
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expectDeliveredReply('binding-2', 'session-2'));
      expect(heldReads).toBe(1);
      expect(deliveredTexts).toEqual(['Answer from session-2']);
      expect(storedReplies('binding-1')).toEqual([]);
      expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({
        transcriptCursor: null, lastScannedSeq: 0,
      });
      siblingAnswer = true;
      if (finish !== 'late retry') changed.get('session-1')?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(heldReads).toBe(1);
      if (finish === 'late retry') {
        releaseHeld();
        await vi.advanceTimersByTimeAsync(0);
        expect(heldReads).toBe(1);
        await vi.advanceTimersByTimeAsync(999);
        expect(heldReads).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(heldReads).toBe(2);
        await vi.waitFor(() => expectDeliveredReply('binding-1', 'session-1'));
        expectDeliveredReply('binding-2', 'session-2');
        expect(deliveredTexts).toEqual(['Answer from session-2', 'Answer from session-1']);
        return;
      }
      if (finish === 'completion') {
        releaseHeld();
        await vi.advanceTimersByTimeAsync(0);
        expect(heldReads).toBe(2);
        await vi.waitFor(() => expectDeliveredReply('binding-1', 'session-1'));
        expectDeliveredReply('binding-2', 'session-2');
        expect(deliveredTexts).toEqual(['Answer from session-2', 'Answer from session-1']);
        return;
      }
      let stopped = false;
      void running.then(() => { stopped = true; });
      generation.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(stopped).toBe(false);
    } finally {
      releaseHeld(); generation.abort(); await running; await activation.dispose();
      expect(changed.size).toBe(0);
      vi.useRealTimers();
    }
  });

  it.each(['session.transcript.get', 'session.permission.remote.pending.list', 'retained delivery', 'unbound retained delivery'] as const)(
    'delivers another binding\'s completed replies while %s remains pending', async heldAction => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const binding = bindingRow();
    await state.put({ ...binding, id: 'binding-2', 'binding-id': 'binding-2', 'session-id': 'session-2', payload: {
      ...binding.payload, target: { ...binding.payload.target, sessionId: 'session-2', policy: {
        ...binding.payload.target.policy, deliveryMode: 'repliesOnly',
      } },
    } }, { expectedRevision: 'absent' });
    await state.put(createConversationSessionProjectionFrontierRow({ bindingId: 'binding-2',
      targetSessionId: 'session-2', transcriptCursor: null, lastScannedSeq: 0, revision: 1, now: 0,
    }), { expectedRevision: 'absent' });
    let releaseHeld = () => {};
    const held = new Promise<void>(resolve => { releaseHeld = resolve; });
    const hasRetainedDelivery = heldAction === 'retained delivery' || heldAction === 'unbound retained delivery';
    const origin = { v: 1, producer: 'pluginSession', actor: 'collaborator', sourceAuthority: {
      mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-2',
    } } as const;
    const execute = vi.fn(async (action: string, input: { sessionId: string; cursor?: string | null }) => {
      if (input.sessionId === 'session-1' && action === heldAction) await held;
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      return { ok: true, projection: 'externalShareableV1', sessionId: input.sessionId,
        scannedThroughSeq: input.sessionId === 'session-2' ? 2 : 0,
        nextCursor: input.sessionId === 'session-2' ? '2' : '0', hasMore: false,
        items: input.sessionId !== 'session-2' || input.cursor === '2' ? [] : [1, 2].map(seq => ({
          kind: 'assistantText', sessionId: 'session-2', seq, itemId: `reply-${seq}`, turnId: `turn-${seq}`,
          final: 'completed', text: `Answer ${seq}`, consumedInputs: [{ localId: `input-${seq}`, origin }],
        })),
      };
    });
    const deliver = vi.fn(async (_operation: unknown, request: { deliveryKey: string }) => {
      if (hasRetainedDelivery && request.deliveryKey === 'channels:delivery:v1:stale-custody') await held;
      return { result: { kind: 'delivered', providerMessageIds: ['reply'] }, executionOrigin: providerTransportOrigin };
    });
    const context = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver });
    if (hasRetainedDelivery) {
      const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
        deliveriesCollection: deliveries as never, signal: context.signal, now: () => 0 });
      const obligation: ConversationOutwardDeliveryObligation = heldAction === 'unbound retained delivery'
        ? { ...outwardObligation(), bindingId: undefined, routeAuthority: { connectionAuthorityEpoch: 4 },
          source: { kind: 'controlResponse', controlId: 'retained-control', controlKind: 'recovery' } }
        : outwardObligation();
      expect((await store.ensure(obligation)).kind).toBe('created');
    }
    const expectedAttempts = hasRetainedDelivery ? 3 : 2;
    const running = runConversationOutwardDeliveryCycle({ context, now: () => 100 });
    try {
      await vi.waitFor(() => expect(state.rows.get('projection-frontier:binding-2')?.value.payload).toMatchObject({
        lastScannedSeq: 2, transcriptCursor: '2',
      }));
      expect([...deliveries.rows.values()].filter(row => row.value.terminal === true).map(row => row.value.payload)).toEqual([
        expect.objectContaining({ state: 'delivered', source: expect.objectContaining({ semanticItemId: 'reply-1' }) }),
        expect.objectContaining({ state: 'delivered', source: expect.objectContaining({ semanticItemId: 'reply-2' }) }),
      ]);
      expect(deliver).toHaveBeenCalledTimes(expectedAttempts);
    } finally { releaseHeld(); await running; }
    await runConversationOutwardDeliveryCycle({ context, now: () => 101 });
    expect(deliver).toHaveBeenCalledTimes(expectedAttempts);
  });

  it('projects the public Session transcript through custody once and retains the advanced frontier across a later wake', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const execute = vi.fn(async (action: string, input: Readonly<{ cursor?: string | null }>) => {
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      if (input.cursor === null) {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 1,
          nextCursor: '1',
          hasMore: false,
          items: [{
            kind: 'userText',
            sessionId: 'session-1',
            seq: 1,
            itemId: 'semantic-1',
            localId: 'local-1',
            text: 'A collaborator message.',
            origin: { v: 1, producer: 'pluginSession', actor: 'collaborator' },
          }],
        };
      }
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-1',
        scannedThroughSeq: 1,
        nextCursor: '1',
        hasMore: false,
        items: [],
      };
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['provider-message-1'] },
      executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin });

    await runConversationOutwardDeliveryCycle({
      context,
      now: () => 100,
      createAttemptId: () => 'projection-attempt-1',
    });
    await runConversationOutwardDeliveryCycle({
      context,
      now: () => 101,
      createAttemptId: () => 'projection-attempt-2',
    });

    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledTimes(1);
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledWith(
      providerDeliveryAction,
      expect.objectContaining({ deliveryKey: expect.stringMatching(/^channels:delivery:v1:/u) }),
      expect.objectContaining({ expectedExecutionRouting: getPluginMachineExecutionRouting(providerTransportOrigin) }),
    );
    expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({
      transcriptCursor: '1',
      lastScannedSeq: 1,
    });
  });

  it('delivers projected text beyond the former byte ceiling before advancing its frontier', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const body = '😀'.repeat(60_000);
    const execute = vi.fn(async (action: string, input: Readonly<{ cursor?: string | null }>) => {
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      if (input.cursor === null) {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 1,
          nextCursor: '1',
          hasMore: false,
          items: [{
            kind: 'userText',
            sessionId: 'session-1',
            seq: 1,
            itemId: 'semantic-oversized',
            localId: 'local-oversized',
            text: body,
            origin: { v: 1, producer: 'pluginSession', actor: 'collaborator' },
          }],
        };
      }
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-1',
        scannedThroughSeq: 1,
        nextCursor: '1',
        hasMore: false,
        items: [],
      };
    });
    const deliveredTexts: string[] = [];
    const providerMessageIds: string[] = [];
    let retainedContent: unknown;
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async (
      _operation: unknown, input: ConversationDeliveryInputV1,
    ) => {
      // Consume the real core-produced request at the exact provider boundary.
      const request = ConversationDeliveryInputV1Schema.parse(JSON.parse(JSON.stringify(input)));
      if (deliveredTexts.length === 0) {
        const payload = [...deliveries.rows.values()][0]?.value.payload;
        if (!isChannelStateJsonRecord(payload)) throw new Error('Expected retained outward-delivery payload.');
        retainedContent = payload.content;
      }
      deliveredTexts.push(request.content.text);
      const messageId = `projected-message-${deliveredTexts.length}`;
      providerMessageIds.push(messageId);
      return { result: { kind: 'delivered', providerMessageIds: [messageId] }, executionOrigin: providerTransportOrigin };
    });
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin });

    await runConversationOutwardDeliveryCycle({
      context,
      now: () => 100,
      createAttemptId: () => 'oversized-projection-attempt-1',
    });

    expect(deliveredTexts.join('')).toBe(body);
    expect(deliveredTexts.length).toBeGreaterThan(1);
    expect(deliveredTexts.every(text => Array.from(text).length <= 4_096)).toBe(true);
    expect([...deliveries.rows.values()]).toHaveLength(1);
    expect(ConversationDeliveryContentV1Schema.parse(retainedContent))
      .toEqual({ text: body });
    const settledPayload = [...deliveries.rows.values()][0]?.value.payload;
    if (!isChannelStateJsonRecord(settledPayload)) throw new Error('Expected settled outward-delivery payload.');
    expect(settledPayload.content).toBeNull();
    expect([...deliveries.rows.values()][0]?.value).toMatchObject({
      terminal: true,
      attention: false,
      payload: {
        state: 'delivered',
        attemptCount: 1,
        providerMessageIds,
      },
    });
    expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({
      transcriptCursor: '1',
      lastScannedSeq: 1,
    });
  });

  it('does not let scanner cadence redrive a hintless safe provider failure before its durable fallback due time', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const execute = vi.fn(async () => ({
      ok: true,
      projection: 'externalShareableV1',
      sessionId: 'session-1',
      scannedThroughSeq: 0,
      nextCursor: '0',
      hasMore: false,
      items: [],
    }));
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => ({
      result: { kind: 'notDelivered', retry: 'safe' },
      executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(outwardObligation());
    if (admitted.kind !== 'created') throw new Error('expected retained custody fixture');
    let attempt = 0;
    const createAttemptId = () => `fallback-retry-attempt-${++attempt}`;

    await runConversationOutwardDeliveryCycle({ context, now: () => 1_000, createAttemptId });
    await runConversationOutwardDeliveryCycle({ context, now: () => 2_000, createAttemptId });
    await runConversationOutwardDeliveryCycle({ context, now: () => 3_000, createAttemptId });

    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledTimes(2);
    expect([...deliveries.rows.values()][0]?.value).toMatchObject({
      'retry-not-before': 4_000,
      payload: {
        state: 'retryDue',
        attemptCount: 2,
      },
    });

    await runConversationOutwardDeliveryCycle({ context, now: () => 4_000, createAttemptId });

    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledTimes(3);
    expect([...deliveries.rows.values()][0]?.value).toMatchObject({
      'retry-not-before': 8_000,
      payload: {
        state: 'retryDue',
        attemptCount: 3,
      },
    });
  });

  it('advances a failed frontier CAS from the rejoined terminal custody without a second provider delivery', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const originalBatch = state.batch.bind(state);
    let rejectNextFrontierAdvance = true;
    state.batch = async (operations) => {
      const advancesFrontier = operations.some((operation) => (
        operation.kind === 'put'
        && operation.value !== null
        && typeof operation.value === 'object'
        && (operation.value as Record<string, unknown>)['record-kind'] === 'projection-frontier'
      ));
      if (rejectNextFrontierAdvance && advancesFrontier) {
        rejectNextFrontierAdvance = false;
        return { status: 'conflict' as const, conflicts: [] };
      }
      return await originalBatch(operations);
    };
    const execute = vi.fn(async (action: string, input: Readonly<{ cursor?: string | null }>) => {
      if (action !== 'session.transcript.get') throw new Error(`Unexpected Action ${action}`);
      if (input.cursor === null) {
        return {
          ok: true,
          projection: 'externalShareableV1',
          sessionId: 'session-1',
          scannedThroughSeq: 1,
          nextCursor: '1',
          hasMore: false,
          items: [{
            kind: 'userText',
            sessionId: 'session-1',
            seq: 1,
            itemId: 'semantic-1',
            localId: 'local-1',
            text: 'A collaborator message.',
            origin: { v: 1, producer: 'pluginSession', actor: 'collaborator' },
          }],
        };
      }
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-1',
        scannedThroughSeq: 1,
        nextCursor: '1',
        hasMore: false,
        items: [],
      };
    });
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['provider-message-1'] },
      executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin });

    await runConversationOutwardDeliveryCycle({
      context,
      now: () => 100,
      createAttemptId: () => 'projection-attempt-1',
    });
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledOnce();
    expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({
      transcriptCursor: null,
      lastScannedSeq: 0,
    });

    const currentBinding = state.rows.get('binding-1');
    if (currentBinding === undefined) throw new Error('Expected current projection binding.');
    state.rows.set('binding-1', {
      ...currentBinding,
      revision: currentBinding.revision + 1,
      value: {
        ...currentBinding.value,
        payload: {
          ...currentBinding.value.payload as Record<string, unknown>,
          endpoint: { ...endpoint, id: 'retargeted-provider-destination' },
          linkPreviewPolicy: 'providerDefault',
        },
      },
    });

    await runConversationOutwardDeliveryCycle({
      context,
      now: () => 101,
      createAttemptId: () => 'projection-attempt-2',
    });

    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledOnce();
    expect(state.rows.get('projection-frontier:binding-1')?.value.payload).toMatchObject({
      transcriptCursor: '1',
      lastScannedSeq: 1,
    });
  });

  it.each(['delivered', 'partial', 'notDelivered'] as const)('keeps recovered delivery unknown after a retired %s completion without resending', async (outcome) => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    let releaseSend!: () => void;
    let now = 0;
    let sendStarted!: () => void;
    const heldSend = new Promise<void>(resolve => { releaseSend = resolve; });
    const started = new Promise<void>(resolve => { sendStarted = resolve; });
    const execute = vi.fn(async () => ({ ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
      scannedThroughSeq: 0, nextCursor: '0', hasMore: false, items: [] }));
    const provider = vi.fn(async (operation: typeof providerDeliveryAction) => {
      if (operation === providerDeliveryAction) {
        sendStarted();
        await heldSend;
        const result: ConversationDeliveryResultV1 = outcome === 'delivered'
          ? { kind: 'delivered', providerMessageIds: ['late-receipt'] }
          : outcome === 'partial'
            ? { kind: 'partial', providerMessageIds: ['late-receipt'], failedChunk: 1 }
            : { kind: 'notDelivered', retry: 'safe' };
        return { result, executionOrigin: providerTransportOrigin };
      }
      return { result: { kind: 'outcomeUnknown' }, executionOrigin: providerTransportOrigin };
    });
    const context = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: provider });
    const store = createConversationOutwardDeliveryCollectionStore({ stateCollection: state as never,
      deliveriesCollection: deliveries as never, signal: context.signal, now: () => now });
    await store.ensure(outwardObligation());
    const original = runConversationOutwardDeliveryCycle({ context, now: () => now,
      createAttemptId: () => 'original-attempt' });
    await started;
    try {
      now = 30_001;
      await runConversationOutwardDeliveryCycle({ context, now: () => 30_001 });
      expect([...deliveries.rows.values()][0]?.value.payload).toMatchObject({ state: 'outcomeUnknown',
        attemptCount: 1 });
    } finally { releaseSend(); await original; }
    await runConversationOutwardDeliveryCycle({ context, now: () => 30_002 });
    expect([...deliveries.rows.values()][0]?.value.payload).toMatchObject({
      state: 'outcomeUnknown', providerMessageIds: [], attemptCount: 1, content: null });
    expect(provider.mock.calls.filter(([operation]) => operation === providerDeliveryAction)).toHaveLength(1);
    expect(provider.mock.calls.filter(([operation]) => operation === providerDeliveryReconcileAction)).toHaveLength(1);
  });

  it.each([false, true])('reconciles a stale retained attempt without re-sending and retains a thrown cause (%s)', async (throws) => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const execute = vi.fn(async () => ({
      ok: true,
      projection: 'externalShareableV1',
      sessionId: 'session-1',
      scannedThroughSeq: 0,
      nextCursor: '0',
      hasMore: false,
      items: [],
    }));
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => {
      if (throws) throw new PluginError({ code: 'service_unavailable', retryable: true, message: 'private reconciliation exception' });
      return { result: { kind: 'notDelivered', retry: 'safe' }, executionOrigin: providerTransportOrigin };
    });
    const logger = { warn: vi.fn() };
    const context = backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin, logger });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(outwardObligation());
    if (admitted.kind !== 'created') throw new Error('expected retained custody fixture');
    await store.compareAndSwap({
      custodyId: admitted.record.custodyId,
      expectedRevision: admitted.record.revision,
      custody: {
        state: 'attempting',
        attemptCount: 1,
        attemptId: 'lost-attempt-1',

        providerMessageIds: [],
      },
    });

    await runConversationOutwardDeliveryCycle({
      context,
      now: () => 100,
      createAttemptId: () => 'recovery-attempt-1',
    });

    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledTimes(1);
    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledWith(
      providerDeliveryReconcileAction,
      expect.objectContaining({ deliveryKey: 'channels:delivery:v1:stale-custody' }),
      expect.objectContaining({ expectedExecutionRouting: getPluginMachineExecutionRouting(providerTransportOrigin) }),
    );
    expect([...deliveries.rows.values()][0]?.value.payload).toMatchObject({
      state: throws ? 'outcomeUnknown' : 'retryDue',
      attemptCount: 1,
    });
    expect(logger.warn.mock.calls.map(call => call[1]).filter(detail => detail.custodyId !== undefined)).toEqual([{
      boundary: 'delivery-operation', connectionId: 'connection-1', bindingId: 'binding-1',
      code: throws ? 'channels_delivery_outcomeUnknown' : 'channels_delivery_retryDue', retryable: !throws,
      custodyId: admitted.record.custodyId, attemptCount: 1, settledState: throws ? 'outcomeUnknown' : 'retryDue',
      settlementStatus: 'settled', providerOperation: 'reconcile', providerResultKind: throws ? 'outcomeUnknown' : 'notDelivered',
      ...(throws ? { failureCause: { code: 'service_unavailable', retryable: true } } : { providerRetry: 'safe', retryNotBefore: 1_100 }),
    }]);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private');
  });

  it.each([
    { kind: 'delivered', providerMessageIds: ['provider-message-1'] },
    { kind: 'outcomeUnknown', providerMessageIds: ['provider-message-1'] },
  ])('reports only confirmed outward Automation replies ($kind)', async (result) => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const currentBinding = state.rows.get('binding-1');
    if (currentBinding === undefined) throw new Error('expected binding fixture');
    await state.put({
      ...currentBinding.value,
      payload: {
        ...currentBinding.value.payload as Record<string, unknown>,
        target: {
          kind: 'automation',
          automationId: 'automation-1',
          policy: { resultDelivery: 'finalResult' },
        },
      },
    }, { expectedRevision: currentBinding.revision });
    const execute = vi.fn(async () => ({
      ok: true,
      projection: 'externalShareableV1',
      sessionId: 'session-1',
      scannedThroughSeq: 0,
      nextCursor: '0',
      hasMore: false,
      items: [],
    }));
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => ({
      result,
      executionOrigin: providerTransportOrigin,
    }));
    const reportAutomationReplyDelivered = vi.fn(async () => {});
    const context = backgroundContext({
      state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin, reportAutomationReplyDelivered,
    });
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal: context.signal,
      now: () => 0,
    });
    const admitted = await store.ensure(heldAutomationOutwardObligation());
    if (admitted.kind !== 'created') throw new Error('expected Automation custody fixture');

    await runConversationOutwardDeliveryCycle({
      context,
      now: () => 100,
      createAttemptId: () => 'held-automation-attempt-1',
    });

    expect(executeAdmittedTargetedOperationWithExecutionOrigin).toHaveBeenCalledWith(
      providerDeliveryAction,
      expect.objectContaining({ deliveryKey: 'channels:delivery:v1:stale-custody' }),
      expect.objectContaining({ expectedExecutionRouting: getPluginMachineExecutionRouting(providerTransportOrigin) }),
    );
    expect([...deliveries.rows.values()][0]?.value.payload).toMatchObject({
      state: result.kind,
      attemptCount: 1,
      providerMessageIds: ['provider-message-1'],
    });
    expect(reportAutomationReplyDelivered.mock.calls).toEqual(result.kind === 'delivered'
      ? [[{ runId: 'run-1', handoffId: 'handoff-1' }]]
      : []);
  });

  it('permits exactly one generation runner and fully retires it before a later restart', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const execute = vi.fn();
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn();
    const firstGeneration = new AbortController();
    const replacementGeneration = new AbortController();
    const runCycle = vi.fn(async () => ({}));
    const supervisor = createConversationOutwardDeliverySupervisor({
      reconciliationIntervalMs: 1,
      clock: {
        now: () => 0,
        sleep: async (_delay, signal) => await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => { resolve(); }, { once: true });
        }),
      },
      runCycle,
    });
    const firstContext = {
      ...backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin }),
      signal: firstGeneration.signal,
    } satisfies BackgroundServiceContext;
    const firstRun = supervisor.run(firstContext);
    await vi.waitFor(() => expect(runCycle).toHaveBeenCalledTimes(1));
    await expect(supervisor.run(firstContext)).rejects.toThrow('already running');

    firstGeneration.abort(new Error('first generation retired'));
    await firstRun;
    const replacementContext = {
      ...backgroundContext({ state, deliveries, execute, executeAdmittedTargetedOperationWithExecutionOrigin }),
      signal: replacementGeneration.signal,
    } satisfies BackgroundServiceContext;
    const replacementRun = supervisor.run(replacementContext);
    await vi.waitFor(() => expect(runCycle).toHaveBeenCalledTimes(2));
    replacementGeneration.abort(new Error('replacement generation retired'));
    await replacementRun;
    await supervisor.dispose();
  });

  it('logs a redacted non-abort cycle failure while leaving an abort failure silent', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const execute = vi.fn();
    const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn();
    const generation = new AbortController();
    const logger = { warn: vi.fn() };
    let now = 4_000_000;
    let cycleCalls = 0;
    const runCycle = vi.fn(async () => {
      cycleCalls += 1;
      if (cycleCalls === 1) throw new Error('secret outward cycle detail');
      generation.abort(new Error('test complete'));
      throw new Error('secret abort detail');
    });
    const supervisor = createConversationOutwardDeliverySupervisor({
      reconciliationIntervalMs: 1_000,
      clock: {
        now: () => now,
        async sleep(delayMs) { now += delayMs; },
      },
      runCycle,
    });
    const context = {
      ...backgroundContext({
        state,
        deliveries,
        execute,
        executeAdmittedTargetedOperationWithExecutionOrigin,
        logger,
      }),
      signal: generation.signal,
    } satisfies BackgroundServiceContext;

    await supervisor.run(context);

    expect(cycleCalls).toBe(2);
    expect(now).toBe(4_001_000);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      '[Channels] outward delivery supervisor cycle failed',
      { boundary: 'cycle' },
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
    await supervisor.dispose();
  });

  it('delivers one outward reply on a transcript wake with bounded state reads, 0 delete-finalizer queries, and 0 self-wake cycles', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedProjectionState(state);
    const stateGet = vi.spyOn(state, 'get');
    const stateQuery = vi.spyOn(state, 'query');
    const deliveriesQuery = vi.spyOn(deliveries, 'query');
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      return {
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-1',
        scannedThroughSeq: 1,
        nextCursor: '1',
        hasMore: false,
        items: [{
          kind: 'assistantText',
          sessionId: 'session-1',
          seq: 1,
          itemId: 'reply-1',
          turnId: 'turn-1',
          final: 'completed',
          text: 'Hello from assistant',
          consumedInputs: [],
        }],
      };
    });
    const deliver = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['msg-1'] },
      executionOrigin: providerTransportOrigin,
    }));

    await runConversationOutwardDeliveryCycle({
      context: backgroundContext({
        state,
        deliveries,
        execute,
        executeAdmittedTargetedOperationWithExecutionOrigin: deliver,
      }),
      bindingIds: ['binding-1'],
      runDeleteFinalization: false,
      runDeliveryScan: false,
      now: () => 100,
    });

    expect(deliver).toHaveBeenCalledTimes(1);
    const connectionGets = stateGet.mock.calls.filter(([id]) => id === 'connection-1').length;
    const bindingGets = stateGet.mock.calls.filter(([id]) => id === 'binding-1').length;
    expect(connectionGets).toBeLessThanOrEqual(3);
    expect(bindingGets).toBeLessThanOrEqual(2);
    expect(stateQuery.mock.calls.filter(([q]) => q?.index === 'by-ingress-due')).toHaveLength(0);
    expect(deliveriesQuery.mock.calls.filter(([q]) => q?.index === 'by-retry-due')).toHaveLength(0);
  });

  it('reads each distinct connection once per deliverProjection batch across multiple projected items and re-reads fresh on the next cycle', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    await seedDiscussionProjectionState(state);
    const root = discussionMessage('inbound-1', 1, 'External input', {
      localId: `channels:9:binding-1:${'a'.repeat(43)}`,
    });
    const firstBatchMessages = [
      discussionMessage('batch-reply-1', 2, 'Reply 1', { replyTo: root.id }),
      discussionMessage('batch-reply-2', 3, 'Reply 2', { replyTo: root.id }),
      discussionMessage('batch-reply-3', 4, 'Reply 3', { replyTo: root.id }),
    ];
    const secondBatchMessages = [
      discussionMessage('batch-reply-4', 5, 'Reply 4', { replyTo: root.id }),
    ];
    let inDeliveryBatch = false;
    let connectionGetsInDeliveryBatch = 0;
    const originalGet = state.get.bind(state);
    vi.spyOn(state, 'get').mockImplementation(async (id) => {
      if (inDeliveryBatch && id === 'connection-1') {
        connectionGetsInDeliveryBatch += 1;
      }
      return originalGet(id);
    });
    const execute = vi.fn(async (action: string, input: { afterSeq?: number; messageId?: string }) => {
      if (action !== 'discussion.read') throw new Error(`Unexpected Action ${action}`);
      if (input.messageId === root.id) {
        return { v: 1, serverId: 'srv_account_one', discussionId: 'discussion-1',
          messages: [root], messageSeq: 5, incomplete: false, hasMoreOlder: false };
      }
      inDeliveryBatch = true;
      const batch = (input.afterSeq ?? 0) < 4 ? firstBatchMessages : secondBatchMessages;
      return { v: 1, serverId: 'srv_account_one', discussionId: 'discussion-1',
        messages: batch, messageSeq: batch === firstBatchMessages ? 4 : 5, incomplete: false, hasMoreOlder: false };
    });
    const deliver = vi.fn(async () => ({
      result: { kind: 'delivered', providerMessageIds: ['reply'] },
      executionOrigin: providerTransportOrigin,
    }));
    const context = backgroundContext({
      state,
      deliveries,
      execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: deliver,
    });

    await runConversationOutwardDeliveryCycle({
      context,
      bindingIds: ['binding-1'],
      runDeleteFinalization: false,
      runDeliveryScan: false,
      now: () => 100,
    });
    expect(deliver).toHaveBeenCalledTimes(3);
    // 1 batch-scoped deliverProjection connection read (down from 3) + 3 inner checkCurrentness reads = 4 (down from 6).
    expect(connectionGetsInDeliveryBatch).toBe(4);

    // Next cycle must read the connection row fresh (strictly scoped per deliverProjection batch, no TTL cache).
    inDeliveryBatch = false;
    connectionGetsInDeliveryBatch = 0;
    await runConversationOutwardDeliveryCycle({
      context,
      bindingIds: ['binding-1'],
      runDeleteFinalization: false,
      runDeliveryScan: false,
      now: () => 200,
    });
    expect(deliver).toHaveBeenCalledTimes(4);
    expect(connectionGetsInDeliveryBatch).toBe(2);
  });

  it('reuses discovered binding and connection rows during a discovery wake without N+1 state.get rereads', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const bindingIds = ['binding-1', 'binding-2', 'binding-3'];
    await state.put(connectionRow(), { expectedRevision: 'absent' });
    for (const [index, bindingId] of bindingIds.entries()) {
      const sessionId = `session-${index + 1}`;
      await state.put({
        ...bindingRow(),
        id: bindingId,
        'binding-id': bindingId,
        'session-id': sessionId,
        payload: {
          ...bindingRow().payload,
          endpoint: { ...endpoint, id: `chat-${index + 1}` },
          target: { ...sessionTarget, sessionId },
        },
      }, { expectedRevision: 'absent' });
      await state.put(createConversationSessionProjectionFrontierRow({
        bindingId,
        targetSessionId: sessionId,
        transcriptCursor: null,
        lastScannedSeq: 0,
        revision: 1,
        now: 0,
      }), { expectedRevision: 'absent' });
    }

    const stateGet = vi.spyOn(state, 'get');
    const execute = vi.fn(async (action: string) => {
      if (action === 'session.permission.remote.pending.list') return emptyPendingPermissionPage();
      throw new Error(`Unexpected Action ${action}`);
    });
    const observedSessions = new Set<string>();
    const context = backgroundContext({ state, deliveries, execute,
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn() });

    await runConversationOutwardDeliveryCycle({
      context,
      runDeleteFinalization: false,
      runDeliveryScan: false,
      now: () => 100,
      observeSession: async (sessionId) => { observedSessions.add(sessionId); },
    });

    expect(observedSessions).toEqual(new Set(['session-1', 'session-2', 'session-3']));
    const bindingAndConnectionGets = stateGet.mock.calls.filter(([id]) =>
      id === 'connection-1' || bindingIds.includes(id),
    );
    expect(bindingAndConnectionGets).toHaveLength(0);
  });
});
