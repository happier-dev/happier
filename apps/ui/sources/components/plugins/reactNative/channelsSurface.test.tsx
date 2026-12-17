import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import * as React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { actionInputOptionValueKey } from '@happier-dev/plugin-sdk/actions';
import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_MANAGEMENT_ACTION_IDS_V1,
  CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_ID_V1,
  CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_ID_V1,
  CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_VERSION_V1,
  type ConversationBindingManagementRowV1Schema,
} from '@happier-dev/channels-protocol/v1';
import {
  PluginUiArtifactDigestV1Schema,
  PluginUiExecuteActionRequestV1Schema,
  PluginUiJsonValueV1Schema,
  PluginUiReadSessionRequestV1Schema,
  PluginUiSessionStateV1Schema,
  PluginUiResourceSubscriptionTargetV1Schema,
  PluginUiResourceSubscriptionRequestV1Schema,
  PluginUiSelectActionInputRequestV1Schema,
  type PluginUiSurfaceContextV1,
} from '@happier-dev/protocol/plugins/ui';
import type {
  PluginAccountCollectionDefinition,
  PluginAccountCollectionValue,
  PluginCollectionMutation,
  PluginCollectionRow,
} from '@happier-dev/plugin-sdk/collections';
import type {
  PluginUiTargetedContributionsV1,
  SelectActionInputRequest,
  SelectActionInputResult,
  SurfaceContext,
} from '@happier-dev/plugin-sdk/ui';
import type {
  PluginUiAccountCollectionForDefinition,
  PluginUiDataClient,
} from '@happier-dev/plugin-ui/data';
import { completePresentationPluginUiDataClient } from '@/dev/testkit/pluginUiDataClient';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import {
  createPluginSurfaceHostApi,
  createPluginSurfaceHostApiError,
  readPluginSurfaceHostApiErrorPayload,
  type PluginSurfaceHostApiHandlers,
  type PluginSurfaceHostApiMethodHandler,
} from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import { createCanonicalPluginReactNativeHostApiAdapter } from './hostApi';

import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_DELIVERIES_INDEX_ID,
  CHANNEL_DELIVERIES_RECORD_KIND,
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_INDEX_ID,
  CHANNEL_STATE_RECORD_KIND,
} from '../../../../../../packages/plugins/channels/src/collections';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
  const { StyleSheet } = await import('react-native-web');
  return createReactNativeWebMock({
    Platform: { OS: 'web' },
    StyleSheet,
    ...createCapturingFlatListMock({ renderItems: true }).module,
  });
});

const { flushHookEffects } = await import('@/dev/testkit');
const { StyleSheet } = await import('react-native');

const CHANNELS_SETTINGS_VIEW = { id: 'connections', placement: 'settingsPage' } as const;
const CHANNELS_PAGE_MOUNT = {
  kind: 'destination',
  destination: { pluginId: 'happier.channels', localId: 'conversations' },
  container: 'appPage',
} as const satisfies SurfaceContext['mount'];
const CHANNELS_SETTINGS_MOUNT = {
  kind: 'destination',
  destination: { pluginId: 'happier.channels', localId: 'connections' },
  container: 'settingsPage',
} as const satisfies SurfaceContext['mount'];
const CHANNELS_CONNECTIONS_RESOURCE = {
  pluginId: 'happier.channels',
  localId: 'connections-v1',
} as const;
const CHANNELS_BINDINGS_RESOURCE = {
  pluginId: 'happier.channels',
  localId: 'bindings-v1',
} as const;

type ChannelsHostMethod =
  | 'admitAction'
  | 'executeAction'
  | 'readResource'
  | 'readSession'
  | 'selectActionInput'
  | 'watchContext'
  | 'watchResource';
const mountedHostAdapters: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>[] = [];
type ChannelStateValue = PluginAccountCollectionValue<typeof CHANNEL_STATE_COLLECTION>;
type ChannelStateRow = PluginCollectionRow<ChannelStateValue>;
type ChannelStateMutation = PluginCollectionMutation<ChannelStateValue>;
type ChannelStateCollection = PluginUiAccountCollectionForDefinition<typeof CHANNEL_STATE_COLLECTION>;
type ChannelStateCollectionPage = Awaited<ReturnType<ChannelStateCollection['query']>>;
type ChannelStateBatchResult = Awaited<ReturnType<ChannelStateCollection['batch']>>;
type ChannelDeliveriesValue = PluginAccountCollectionValue<typeof CHANNEL_DELIVERIES_COLLECTION>;
type ChannelDeliveriesRow = PluginCollectionRow<ChannelDeliveriesValue>;
type ChannelDeliveriesCollection = PluginUiAccountCollectionForDefinition<typeof CHANNEL_DELIVERIES_COLLECTION>;
type ChannelDeliveriesCollectionPage = Awaited<ReturnType<ChannelDeliveriesCollection['query']>>;

const refuseSharing = async (): Promise<never> => {
  throw new Error('Channels UI does not share Account Collection rows.');
};
/** Channels UI never reads or writes row sharing; every sharing member refuses. */
const refusedSharing = Object.freeze({ setGrant: refuseSharing, listGrants: refuseSharing, revokeGrant: refuseSharing,
  sharedWithMe: refuseSharing, get: refuseSharing, put: refuseSharing });

function createChannelsSettingsSurfaceContextFixture(
  overrides: Omit<Partial<SurfaceContext>, 'mount' | 'target'> = {},
): SurfaceContext {
  return createPluginSurfaceContextFixture({
    ...overrides,
    mount: CHANNELS_SETTINGS_MOUNT,
    target: { kind: 'app' },
  });
}

function createChannelsPageSurfaceContextFixture(
  overrides: Omit<Partial<SurfaceContext>, 'mount' | 'target'> = {},
): SurfaceContext {
  return createPluginSurfaceContextFixture({
    ...overrides,
    mount: CHANNELS_PAGE_MOUNT,
    target: { kind: 'app' },
  });
}

type ConnectionResourceRow = Readonly<{
  connectionId: string;
  revision: number;
  authorityEpoch: number;
  providerPluginId: string;
  selectedMachineId: string;
  selectedTransport: 'checkpointedPull' | 'socket' | 'durablePush';
  integrationPrincipalLabel?: string;
  enabled: boolean;
  deletionState: 'none' | 'pendingStopReconciliation' | 'finalizingDelete';
  attention: Readonly<{
    historyGap: Readonly<{
      reportedAt: number;
      reason: 'providerHistoryUnavailable' | 'applicationAdmissionLost';
    }> | null;
    bestEffortBeforeDurableAdmission: boolean;
    oldTransportStopUnconfirmed: boolean;
    endpointRetargetOwed: boolean;
    acceptedPossibleLoss: boolean;
    pollFailure:
      | Readonly<{
        phase: 'retryDue';
        attemptCount: 1 | 2 | 3 | 4;
        retryNotBeforeMs: number;
        evidence: Readonly<
          | { kind: 'provider'; reason: string }
          | { kind: 'action'; code: string }
        >;
      }>
      | Readonly<{
        phase: 'blocked';
        attemptCount: 1 | 2 | 3 | 4 | 5;
        retryNotBeforeMs: null;
        evidence: Readonly<
          | { kind: 'provider'; reason: string }
          | { kind: 'action'; code: string }
        >;
      }>
      | null;
    outwardDelivery: Readonly<{
      retryDue: boolean;
      notDelivered: boolean;
      partial: boolean;
      outcomeUnknown: boolean;
    }>;
  }>;
}>;

type ConnectionResourceRowOverrides = Omit<Partial<ConnectionResourceRow>, 'attention'> & Readonly<{
  attention?: Partial<ConnectionResourceRow['attention']>;
}>;

type BindingResourceRow = Readonly<{
  bindingId: string;
  revision: number;
  connectionId: string;
  endpoint: Readonly<{
    label: string;
    audience: 'direct' | 'shared';
  }>;
  target: ReturnType<typeof ConversationBindingManagementRowV1Schema.parse>['target'];
  inputMode: 'directMentionsOnly' | 'addressedMessages' | 'allAllowedMessages';
  deliveryMode: 'repliesOnly' | 'mirrorSession' | 'finalResult' | 'none';
  // Mirrors the canonical closed union the persisted target policy can carry
  // (`channels-protocol` `conversationSessionApprovalPolicyV1` plus the
  // Automation `notApplicable` projection). A fixture arm the Resource cannot
  // publish would exercise a state the parser is right to reject.
  approval:
    | Readonly<{ kind: 'notApplicable' }>
    | Readonly<{ kind: 'off' }>
    | Readonly<{ kind: 'enabled'; maximumScope: 'request' | 'session' }>;
  enabled: boolean;
  deletionState: 'none' | 'finalizingDelete';
}>;

type BindingResourceRowOverrides = Omit<Partial<BindingResourceRow>, 'endpoint' | 'target'> & Readonly<{
  endpoint?: Partial<BindingResourceRow['endpoint']>;
  target?: Partial<BindingResourceRow['target']>;
}>;

type ResourceInvalidationDigest = ReturnType<typeof PluginUiArtifactDigestV1Schema.parse>;

function resourceDigest(digestCharacter: string): ResourceInvalidationDigest {
  return PluginUiArtifactDigestV1Schema.parse(`sha256:${digestCharacter.repeat(64)}`);
}

function connectionResourceContent(connections: readonly ConnectionResourceRow[], digestCharacter?: string) {
  const bytes = new TextEncoder().encode(JSON.stringify({ connections }));
  return {
    contentType: 'application/json',
    // Changed bytes must not impersonate the retained Resource's digest. An
    // explicit digest remains available for tests controlling invalidation hints.
    digest: digestCharacter === undefined
      ? PluginUiArtifactDigestV1Schema.parse(`sha256:${createHash('sha256').update(bytes).digest('hex')}`)
      : resourceDigest(digestCharacter),
    bytes,
  };
}

function bindingResourceContent(bindings: readonly BindingResourceRow[], digestCharacter = 'b') {
  return {
    contentType: 'application/json',
    digest: resourceDigest(digestCharacter),
    bytes: new TextEncoder().encode(JSON.stringify({ bindings })),
  };
}

function channelsProviderTargetedContributions(): PluginUiTargetedContributionsV1 {
  const protocol = {
    id: CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_ID_V1,
    version: CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_VERSION_V1,
  } as const;
  const sharedSetupLocalId = 'arbitrary-provider-setup';
  const alphaContributor = {
    pluginId: 'example.channel.alpha',
    contributionId: 'provider',
    occurrenceId: 'alpha-occurrence-a',
    sourceCustody: { kind: 'development', registeredRootId: 'alpha-provider-root' },
  } as const;
  const betaContributor = {
    pluginId: 'example.channel.beta',
    contributionId: 'provider',
    occurrenceId: 'beta-occurrence-a',
    sourceCustody: { kind: 'development', registeredRootId: 'beta-provider-root' },
  } as const;
  const setupOperation = (contributor: typeof alphaContributor | typeof betaContributor) => ({
    point: { pointId: CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_ID_V1, protocol },
    contributor,
    role: 'setup',
    // Both contributors deliberately use the same arbitrary local Action ID.
    // The exact admitted operation, rather than this string, is the selector key.
    action: { pluginId: contributor.pluginId, localId: sharedSetupLocalId },
  });
  return {
    target: {
      pluginId: 'happier.channels',
      occurrenceId: 'channels-occurrence-a',
      sourceCustody: {
        kind: 'bundled_first_party',
        packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-version-root-a' },
      },
    },
    points: [{
      pointId: CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_ID_V1,
      protocols: [{
        protocol,
        contributions: [{
          contributor: alphaContributor,
          protocol,
          operations: [setupOperation(alphaContributor)],
          surfaces: [],
        }, {
          contributor: betaContributor,
          protocol,
          operations: [setupOperation(betaContributor)],
          surfaces: [],
        }],
      }],
    }],
  };
}

function connectionFixture(overrides: ConnectionResourceRowOverrides = {}): ConnectionResourceRow {
  const { attention: attentionOverrides, ...connectionOverrides } = overrides;
  return {
    connectionId: 'connection-1',
    revision: 4,
    authorityEpoch: 2,
    providerPluginId: 'acme.channel.telegram',
    selectedMachineId: 'machine-1',
    selectedTransport: 'checkpointedPull',
    integrationPrincipalLabel: 'Happier Relay',
    enabled: true,
    deletionState: 'none',
    attention: {
      historyGap: null,
      bestEffortBeforeDurableAdmission: false,
      oldTransportStopUnconfirmed: false,
      endpointRetargetOwed: false,
      acceptedPossibleLoss: false,
      pollFailure: null,
      outwardDelivery: {
        retryDue: false,
        notDelivered: false,
        partial: false,
        outcomeUnknown: false,
      },
      ...attentionOverrides,
    },
    ...connectionOverrides,
  };
}

function connectionFixtures(count: number): readonly ConnectionResourceRow[] {
  return Array.from({ length: count }, (_, index) => connectionFixture({
    connectionId: `connection-${index + 1}`,
    revision: index + 1,
    providerPluginId: `acme.channel.integration-${index + 1}`,
    selectedMachineId: `machine-${index + 1}`,
    integrationPrincipalLabel: `Integration ${index + 1}`,
  }));
}

function bindingFixture(overrides: BindingResourceRowOverrides = {}): BindingResourceRow {
  const { endpoint: endpointOverrides, target: targetOverrides, ...bindingOverrides } = overrides;
  return {
    bindingId: 'binding-1',
    revision: 6,
    connectionId: 'connection-1',
    endpoint: {
      label: 'Support discussion',
      audience: 'shared',
      ...endpointOverrides,
    },
    target: {
      kind: 'session',
      summary: 'session-support',
      ...targetOverrides,
    },
    inputMode: 'addressedMessages',
    deliveryMode: 'mirrorSession',
    approval: { kind: 'off' },
    enabled: true,
    deletionState: 'none',
    ...bindingOverrides,
  };
}

function offlineConnectionStateRow(overrides: Readonly<{
  id?: string;
  revision?: number;
}> = {}): ChannelStateRow {
  const id = overrides.id ?? 'connection-offline-1';
  return {
    rowId: id,
    revision: overrides.revision ?? 4,
    value: {
      id,
      'record-kind': CHANNEL_STATE_RECORD_KIND.connection,
      v: 1,
      'connection-id': id,
      'created-at': 1_000,
      'updated-at': 1_000,
      payload: {
        configurationRevision: overrides.revision ?? 4,
        providerPluginId: 'acme.channel.telegram',
        providerContributionSelection: {
          contributionId: 'provider-private',
        },
        providerSetupInput: { authorizationCode: 'opaque-provider-setup-private' },
        credentialRef: null,
        transportOrigin: {
          serverIdentityId: 'srv_private',
          machineId: 'machine-private',
        },
        transport: { kind: 'socket' },
        overlapSafety: 'safe',
        replayContinuity: 'none',
        outboundTextLimit: { maximum: 4_000, unit: 'unicodeCodePoints' },
        providerConnectionKey: 'connection-key-private',
        providerConfigVersion: 1,
        providerConfig: { token: 'provider-config-private' },
        routingIdentityKey: 'r'.repeat(43),
        integrationPrincipal: { id: 'bot-private', label: 'Support relay' },
        authorityEpoch: 2,
        enabled: true,
        deletionState: 'none',
        pendingOldTransportStop: null,
        historyGap: null,
        pollFailure: null,
      },
    },
  };
}

function offlineBindingStateRow(overrides: Readonly<{
  id?: string;
  connectionId?: string;
  revision?: number;
  enabled?: boolean;
  approval?: 'enabled' | 'off';
  newSession?: 'enabled' | 'off';
}> = {}): ChannelStateRow {
  const id = overrides.id ?? 'binding-offline-1';
  const connectionId = overrides.connectionId ?? 'connection-offline-1';
  return {
    rowId: id,
    revision: overrides.revision ?? 6,
    value: {
      id,
      'record-kind': CHANNEL_STATE_RECORD_KIND.binding,
      v: 1,
      'connection-id': connectionId,
      'binding-id': id,
      'created-at': 1_000,
      'updated-at': 1_000,
      payload: {
        endpoint: {
          kind: 'shared',
          audience: 'shared',
          id: 'endpoint-private',
          label: 'Offline support conversation',
          parentId: 'endpoint-parent-private',
          parentLabel: 'Support',
        },
        target: {
          kind: 'session',
          sessionId: 'session-visible-summary',
          policy: {
            deliveryMode: 'mirrorSession',
            permissionCeiling: 'yolo',
            approvals: overrides.approval === 'off'
              ? { kind: 'off' }
              : {
                kind: 'enabled',
                maximumScope: 'session',
                principalIds: ['approval-principal-private'],
              },
            newSession: overrides.newSession === 'off'
              ? { kind: 'off' }
              : {
                kind: 'enabled',
                principalIds: ['new-session-principal-private'],
                recipe: { command: 'private-recipe' },
              },
          },
        },
        // The persisted policy owner rejects approval and /new principals that
        // are outside this binding allowlist. Keep this offline fixture
        // internally valid while preserving the no-disclosure assertions below.
        allowedPrincipalIds: [
          'allowed-principal-private',
          'approval-principal-private',
          'new-session-principal-private',
        ],
        allowBotSenders: false,
        inputMode: 'addressedMessages',
        inboundDebounceMs: 750,
        linkPreviewPolicy: 'suppress',
        senderFeedback: 'off',
        authorityEpoch: 3,
        enabled: overrides.enabled ?? true,
        deletionState: 'none',
      },
    },
  };
}

function ingressAttentionStateRow(overrides: Readonly<{
  id?: string;
  revision?: number;
  connectionId?: string;
  bindingId?: string;
  attemptCount?: number;
  updatedAt?: number;
}> = {}): ChannelStateRow {
  const id = overrides.id ?? 'I'.repeat(43);
  const connectionId = overrides.connectionId ?? 'connection-1';
  const bindingId = overrides.bindingId ?? 'binding-1';
  return {
    rowId: id,
    revision: overrides.revision ?? 7,
    value: {
      id,
      'record-kind': CHANNEL_STATE_RECORD_KIND.ingressObligation,
      v: 1,
      'connection-id': connectionId,
      'binding-id': bindingId,
      terminal: false,
      attention: true,
      'created-at': 1_700_000_000_000,
      'updated-at': overrides.updatedAt ?? 1_700_000_000_100,
      payload: {
        occurrenceIds: ['occurrence-private'],
        censusId: 'C'.repeat(43),
        target: {
          kind: 'session',
          sessionId: 'session-private',
          idempotencyKey: `channels:input:v1:${id}`,
          requestedPermissionCeiling: 'default',
        },
        sourceAuthority: {
          connectionAuthorityEpoch: 2,
          bindingRevision: 6,
          bindingAuthorityEpoch: 3,
        },
        lifecycle: {
          phase: 'blocked',
          attemptCount: overrides.attemptCount ?? 5,
          dueAt: null,
        },
        disposition: null,
        nonAdmission: null,
      },
    },
  };
}

function terminalIngressAttentionStateRow(overrides: Readonly<{
  id?: string;
  revision?: number;
  connectionId?: string;
  bindingId?: string;
  updatedAt?: number;
}> = {}): ChannelStateRow {
  const id = overrides.id ?? 'T'.repeat(43);
  const connectionId = overrides.connectionId ?? 'connection-1';
  const bindingId = overrides.bindingId ?? 'binding-1';
  return {
    rowId: id,
    revision: overrides.revision ?? 8,
    value: {
      id,
      'record-kind': CHANNEL_STATE_RECORD_KIND.ingressObligation,
      v: 1,
      'connection-id': connectionId,
      'binding-id': bindingId,
      terminal: true,
      attention: true,
      'created-at': 1_700_000_000_000,
      'updated-at': overrides.updatedAt ?? 1_700_000_000_100,
      payload: {
        occurrenceIds: ['occurrence-private'],
        censusId: 'C'.repeat(43),
        target: null,
        sourceAuthority: {
          connectionAuthorityEpoch: 2,
          bindingRevision: 6,
          bindingAuthorityEpoch: 3,
        },
        lifecycle: {
          phase: 'terminal',
          attemptCount: 0,
          dueAt: null,
        },
        disposition: 'rejected',
        nonAdmission: {
          reason: 'messageTooLarge',
          senderFeedbackEligible: true,
        },
      },
    },
  };
}

function createOfflineChannelsDataClient(input: Readonly<{
  rows: readonly ChannelStateRow[];
  queryFailure?: () => unknown;
  batchFailure?: () => unknown;
  batchFailureAfterCommit?: () => unknown;
}>) {
  const rows = new Map(input.rows.map((row) => [row.rowId, row]));
  const get = vi.fn(async (rowId: string): Promise<ChannelStateRow | null> => rows.get(rowId) ?? null);
  const query = vi.fn(async (request: Parameters<ChannelStateCollection['query']>[0]): Promise<ChannelStateCollectionPage> => {
    const failure = input.queryFailure?.();
    if (failure !== undefined) throw failure;
    if (request.index !== CHANNEL_STATE_INDEX_ID.byKind
      && request.index !== CHANNEL_STATE_INDEX_ID.byAttention
      && request.index !== CHANNEL_STATE_INDEX_ID.byConnectionBindingV2) {
      throw new Error(`Unexpected direct Collection index: ${request.index}.`);
    }
    if (request.limit !== undefined && request.limit > 200) {
      throw new Error('Direct Collection query exceeded the Data-owned page limit.');
    }
    const matching = [...rows.values()]
      .filter((row) => {
        // The canonical connection reader joins the ingress-conflict index for
        // every connection it projects. A fixture that only answers `by-kind`
        // makes that read throw, which reads on screen as "no connections"
        // rather than as the missing index it is.
        if (request.index === CHANNEL_STATE_INDEX_ID.byConnectionBindingV2) {
          return row.value['connection-id'] === request.prefix?.[0]
            && (row.value['binding-id'] ?? null) === (request.prefix?.[1] ?? null)
            && row.value['record-kind'] === request.prefix?.[2]
            && row.value.attention === request.prefix?.[3];
        }
        return request.index === CHANNEL_STATE_INDEX_ID.byKind
          ? row.value['record-kind'] === request.prefix?.[0]
          : row.value.attention === request.prefix?.[0];
      })
      .sort((left, right) => (
        request.index === CHANNEL_STATE_INDEX_ID.byAttention
          ? Number(right.value['updated-at']) - Number(left.value['updated-at'])
            || left.rowId.localeCompare(right.rowId)
          : left.rowId.localeCompare(right.rowId)
      ));
    const start = request.cursor === undefined
      ? 0
      : matching.findIndex((row) => row.rowId === request.cursor) + 1;
    const pageSize = request.limit ?? 50;
    const pageRows = matching.slice(Math.max(0, start), Math.max(0, start) + pageSize);
    const next = matching[Math.max(0, start) + pageSize];
    return {
      rows: pageRows,
      ...(next === undefined ? {} : { nextCursor: pageRows.at(-1)?.rowId }),
      changeCursor: 1,
    };
  });
  const deliveryQuery = vi.fn(async (
    request: Parameters<ChannelDeliveriesCollection['query']>[0],
  ): Promise<ChannelDeliveriesCollectionPage> => {
    if (request.index !== CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention
      && request.index !== CHANNEL_DELIVERIES_INDEX_ID.byConnectionAttention) {
      throw new Error(`Unexpected direct delivery Collection index: ${request.index}.`);
    }
    if (request.limit !== undefined && request.limit > 200) {
      throw new Error('Direct delivery Collection query exceeded the Data-owned page limit.');
    }
    return { rows: [], changeCursor: 1 };
  });
  const batch = vi.fn(async (operations: readonly ChannelStateMutation[]): Promise<ChannelStateBatchResult> => {
    const failure = input.batchFailure?.();
    if (failure !== undefined) throw failure;
    for (const operation of operations) {
      const rowId = operation.kind === 'put' ? operation.value.id : operation.rowId;
      if (typeof rowId !== 'string') {
        throw new Error('Expected a direct Collection mutation row ID.');
      }
      const current = rows.get(rowId);
      const expectedRevision = operation.expectedRevision;
      const matches = expectedRevision === 'absent'
        ? current === undefined
        : current?.revision === expectedRevision;
      if (!matches) {
        throw new Error(`Expected exact direct CAS precondition for ${rowId}.`);
      }
    }
    const results = operations.flatMap((operation) => {
      if (operation.kind !== 'put') return [];
      const rowId = operation.value.id;
      if (typeof rowId !== 'string') {
        throw new Error('Expected a direct Collection put row ID.');
      }
      const current = rows.get(rowId);
      const updated: ChannelStateRow = {
        rowId,
        revision: (current?.revision ?? 0) + 1,
        value: operation.value,
      };
      rows.set(updated.rowId, updated);
      return [{ rowId: updated.rowId, revision: updated.revision, deleted: false as const }];
    });
    if (results.length === 0) throw new Error('Expected a direct Collection mutation.');
    const postCommitFailure = input.batchFailureAfterCommit?.();
    if (postCommitFailure !== undefined) throw postCommitFailure;
    return { status: 'updated', results, changeCursor: 2 };
  });
  const put = vi.fn(async (value: ChannelStateValue, options: Readonly<{
    expectedRevision: number | 'absent';
    signal?: AbortSignal;
  }>): Promise<ChannelStateRow> => {
    const result = await batch([{ kind: 'put', value, expectedRevision: options.expectedRevision }]);
    if (result.status !== 'updated') throw new Error('Expected a direct Collection put update result.');
    const persisted = result.results[0];
    if (!persisted || persisted.deleted) throw new Error('Expected a direct Collection put result.');
    const row: ChannelStateRow = { rowId: persisted.rowId, revision: persisted.revision, value };
    return row;
  });
  const remove = vi.fn(async (rowId: string, options: Readonly<{
    expectedRevision: number;
    signal?: AbortSignal;
  }>) => {
    const current = rows.get(rowId);
    if (current?.revision !== options.expectedRevision) throw new Error(`Expected exact direct delete CAS for ${rowId}.`);
    rows.delete(rowId);
    return { rowId, revision: current.revision + 1, deleted: true as const };
  });
  const collection = {
    identityTag: async () => {
      throw new Error('Channels state fixture receives already-derived row identities.');
    },
    get,
    put,
    delete: remove,
    forget: async () => {
      throw new Error('Channels UI does not physically forget state rows; the plugin retention owner owns that proof.');
    },
    query,
    batch,
    limits: async () => {
      throw new Error('Channels offline policy does not size its direct state writes.');
    },
    measureBatch: async () => {
      throw new Error('Channels offline policy does not size its direct state writes.');
    },
    sharing: refusedSharing,
  } satisfies ChannelStateCollection;
  const deliveriesCollection = { query: deliveryQuery };
  const client: PluginUiDataClient = completePresentationPluginUiDataClient({
    collection<TDefinition extends PluginAccountCollectionDefinition>(definition: TDefinition) {
      if (definition.id === CHANNEL_STATE_COLLECTION.id) {
        // The fixture exposes exactly one admitted state Collection; this generic
        // cast stays at the SDK boundary and cannot disguise a second state owner.
        return collection as unknown as PluginUiAccountCollectionForDefinition<TDefinition>;
      }
      if (definition.id === CHANNEL_DELIVERIES_COLLECTION.id) {
        // Delivery attention reads only the canonical owner index. The fixture
        // deliberately supplies no mutable delivery surface to this UI path.
        return deliveriesCollection as unknown as PluginUiAccountCollectionForDefinition<TDefinition>;
      }
      throw new Error('Unexpected direct Account Collection definition.');
    },
    async openCollectionQuery() {
      throw new Error('Channels offline policy uses direct Account Collection queries, not a server-readable UI query.');
    },
  });
  return { client, get, query, deliveryQuery, batch, rows };
}

function deliveryResolutionRow(input: Readonly<{
  custodyId: string;
  revision: number;
  state: 'partial' | 'outcomeUnknown';
}>): ChannelDeliveriesRow {
  const value: ChannelDeliveriesValue = {
    id: input.custodyId,
    'record-kind': CHANNEL_DELIVERIES_RECORD_KIND.outwardDelivery,
    v: 1,
    'connection-id': 'connection-1',
    terminal: true,
    attention: true,
    'created-at': 1_700_000_000_000,
    'updated-at': 1_700_000_000_100,
    payload: {
      source: { kind: 'controlResponse', controlId: 'delivery-resolution-private', controlKind: 'recovery' },
      routeAuthority: { connectionAuthorityEpoch: 4 },
      endpoint: { kind: 'direct', audience: 'direct', id: 'endpoint-private' },
      content: { text: 'Private delivery body that must not reach the management surface.' },
      deliveryKey: 'private-delivery-key',
      replyContext: null,
      linkPreviewPolicy: 'suppress',
      state: input.state,
      attemptCount: 1,
      attemptId: null,
      startedAt: null,
      providerMessageIds: ['provider-message-private'],
      failedChunk: input.state === 'partial' ? 1 : null,
      archiveRecovery: null,
    },
  };
  return { rowId: input.custodyId, revision: input.revision, value };
}

function createDeliveryResolutionDataClient(input: Readonly<{
  rows: readonly ChannelDeliveriesRow[];
}>) {
  const rows = new Map(input.rows.map((row) => [row.rowId, row]));
  const resolvedCustodyIds = new Set<string>();
  const stateQuery = vi.fn(async (
    request: Parameters<ChannelStateCollection['query']>[0],
  ): Promise<ChannelStateCollectionPage> => {
    if (request.index !== CHANNEL_STATE_INDEX_ID.byAttention) {
      throw new Error(`Unexpected direct state Collection index: ${request.index}.`);
    }
    return { rows: [], changeCursor: 1 };
  });
  const query = vi.fn(async (
    request: Parameters<ChannelDeliveriesCollection['query']>[0],
  ): Promise<ChannelDeliveriesCollectionPage> => {
    if (request.index !== CHANNEL_DELIVERIES_INDEX_ID.byConnectionAttention) {
      throw new Error(`Unexpected direct delivery Collection index: ${request.index}.`);
    }
    if (request.range?.lower !== true || request.range?.upper !== true) {
      throw new Error('Expected the canonical unresolved-delivery range on the connection/attention index.');
    }
    if (request.prefix?.[0] !== 'connection-1') {
      throw new Error('Expected the delivery query to stay within the expanded connection.');
    }
    if (request.range?.lower !== true || request.range?.upper !== true) {
      throw new Error('Expected the delivery query to select only attention rows for the expanded connection.');
    }
    if (request.limit !== undefined && request.limit > 200) {
      throw new Error('Direct delivery query exceeded the Data-owned page limit.');
    }
    const matching = [...rows.values()]
      .filter((row) => !resolvedCustodyIds.has(row.rowId))
      .sort((left, right) => left.rowId.localeCompare(right.rowId));
    const start = request.cursor === undefined
      ? 0
      : matching.findIndex((row) => row.rowId === request.cursor) + 1;
    const pageSize = request.limit ?? 50;
    const pageRows = matching.slice(Math.max(0, start), Math.max(0, start) + pageSize);
    const next = matching[Math.max(0, start) + pageSize];
    return {
      rows: pageRows,
      ...(next === undefined ? {} : { nextCursor: pageRows.at(-1)?.rowId }),
      changeCursor: 1,
    };
  });
  const collection = {
    identityTag: async () => {
      throw new Error('Delivery fixture receives already-derived row identities.');
    },
    get: async (rowId: string) => rows.get(rowId) ?? null,
    put: async () => {
      throw new Error('Delivery-resolution UI reads direct Account rows; the Action owns the CAS write.');
    },
    delete: async () => {
      throw new Error('Delivery-resolution UI does not delete retained custody.');
    },
    forget: async () => {
      throw new Error('Delivery-resolution UI does not physically forget retained custody.');
    },
    query,
    batch: async () => {
      throw new Error('Delivery-resolution UI does not batch-mutate retained custody.');
    },
    limits: async () => {
      throw new Error('Delivery-resolution UI does not size retained-custody writes.');
    },
    measureBatch: async () => {
      throw new Error('Delivery-resolution UI does not size retained-custody writes.');
    },
    sharing: refusedSharing,
  } satisfies ChannelDeliveriesCollection;
  const stateCollection = {
    identityTag: async () => {
      throw new Error('State fixture receives already-derived row identities.');
    },
    get: async () => null,
    put: async () => {
      throw new Error('Delivery-resolution UI does not mutate ingress custody directly.');
    },
    delete: async () => {
      throw new Error('Delivery-resolution UI does not delete ingress custody.');
    },
    forget: async () => {
      throw new Error('Delivery-resolution UI does not physically forget ingress custody.');
    },
    query: stateQuery,
    batch: async () => {
      throw new Error('Delivery-resolution UI does not batch-mutate ingress custody.');
    },
    limits: async () => {
      throw new Error('Delivery-resolution UI does not size ingress-custody writes.');
    },
    measureBatch: async () => {
      throw new Error('Delivery-resolution UI does not size ingress-custody writes.');
    },
    sharing: refusedSharing,
  } satisfies ChannelStateCollection;
  const client: PluginUiDataClient = completePresentationPluginUiDataClient({
    collection<TDefinition extends PluginAccountCollectionDefinition>(definition: TDefinition) {
      if (definition.id === CHANNEL_STATE_COLLECTION.id) {
        return stateCollection as unknown as PluginUiAccountCollectionForDefinition<TDefinition>;
      }
      if (definition.id !== CHANNEL_DELIVERIES_COLLECTION.id) {
        throw new Error('Unexpected direct Account Collection definition.');
      }
      // The fixture exposes exactly the data boundary used by the resolution UI.
      return collection as unknown as PluginUiAccountCollectionForDefinition<TDefinition>;
    },
    async openCollectionQuery() {
      throw new Error('Delivery resolution uses the canonical direct Account Collection page reader.');
    },
  });
  return {
    client,
    query,
    stateQuery,
    markResolved(custodyId: string) {
      resolvedCustodyIds.add(custodyId);
    },
  };
}

function createChannelsHostApi(input: Readonly<{
  readResource: (resource: Readonly<{ pluginId: string; localId: string }>) => Promise<ReturnType<typeof connectionResourceContent>>;
  readBindingsResource?: () => Promise<ReturnType<typeof bindingResourceContent>>;
  executeAction?: (actionId: string, payload: unknown) => Promise<unknown>;
  /** The host's present-user confirmation: `{ admitted: false }` is the person declining. */
  admitAction?: (actionId: string) => Promise<Readonly<{ admitted: boolean }>>;
  selectActionInput?: (request: SelectActionInputRequest) => Promise<SelectActionInputResult>;
  /** The host's session read: a schema-shaped state, or `null` for a Session this Account cannot reach. */
  readSession?: (request: Readonly<{ sessionId: string; includeActivity?: boolean }>) => Promise<unknown>;
  methods?: readonly ChannelsHostMethod[];
}>) {
  const methods = input.methods ?? ['executeAction', 'readResource', 'watchContext', 'watchResource'];
  const subscriptions = new Map<string, string>();
  const requestSurface = {
    pluginId: 'happier.channels',
    contributionId: 'channels-renderer',
    surfaceId: 'surface_channels_transport',
    placement: 'appSurface',
    platform: 'ios',
    channel: 'internal',
    resourceScope: [],
    diagnostics: [],
  } satisfies PluginUiSurfaceContextV1;
  const handlers: PluginSurfaceHostApiHandlers = {};
  // Supply the daemon and policy responses at the host boundary. The mounted
  // transport, public SDK adapter, Resource subscription lifecycle and author hooks remain real.
  if (methods.includes('admitAction')) handlers.admitAction = async (request) => {
    const payload = PluginUiExecuteActionRequestV1Schema.parse(request.payload);
    return await input.admitAction?.(String(payload.action)) ?? { admitted: true };
  };
  if (methods.includes('readResource')) handlers.readResource = async (request) => {
    const payload = request.payload;
    if (!isRecord(payload)) throw new Error('Expected a Resource read payload.');
    const resource = PluginUiResourceSubscriptionTargetV1Schema.parse(payload.resource);
    if (typeof resource === 'string' || !('localId' in resource)) throw new Error('Channels sends qualified Resource references.');
    const content = resource.localId === CHANNELS_BINDINGS_RESOURCE.localId
      ? await input.readBindingsResource?.() ?? bindingResourceContent([])
      : await input.readResource(resource);
    return { contentType: content.contentType, digest: content.digest,
      bytesBase64: Buffer.from(content.bytes).toString('base64') };
  };
  if (methods.includes('executeAction')) handlers.executeAction = async (request) => {
    const payload = PluginUiExecuteActionRequestV1Schema.parse(request.payload);
    if (typeof payload.action !== 'string') throw new Error('Channels management uses its local Action ids.');
    const result = await input.executeAction?.(payload.action, payload.input) ?? { kind: 'updated' };
    // Daemon dispatch returns declared host failures; unexpected handler
    // exceptions still become internal_error through the real settlement owner.
    const failure = readPluginSurfaceHostApiErrorPayload(result);
    return failure === null
      ? PluginUiJsonValueV1Schema.parse(result)
      : createPluginSurfaceHostApiError(failure.code, failure.diagnostics, failure.message);
  };
  if (methods.includes('readSession')) handlers.readSession = async (request) => {
    const payload = PluginUiReadSessionRequestV1Schema.parse(request.payload);
    const state = await input.readSession?.(payload) ?? null;
    return state === null ? null : PluginUiSessionStateV1Schema.parse(state);
  };
  if (methods.includes('selectActionInput')) handlers.selectActionInput = async (request) => {
    const payload = PluginUiSelectActionInputRequestV1Schema.parse(request.payload);
    return PluginUiJsonValueV1Schema.parse(
      await input.selectActionInput?.(payload) ?? { kind: 'cancelled' },
    );
  };
  if (methods.includes('watchResource')) {
    handlers.watchResource = (request) => {
      const payload = PluginUiResourceSubscriptionRequestV1Schema.parse(request.payload);
      if (typeof payload.resource === 'string' || !('localId' in payload.resource)) throw new Error('Channels watches qualified Resources.');
      subscriptions.set(payload.resource.localId, payload.subscriptionId);
      return {};
    };
    handlers.disposeHostResource = (request) => {
      const payload = request.payload;
      if (!isRecord(payload) || typeof payload.subscriptionId !== 'string') throw new Error('Expected a subscription disposal.');
      for (const [localId, id] of subscriptions) if (id === payload.subscriptionId) subscriptions.delete(localId);
      return {};
    };
  }
  const owner = createPluginSurfaceHostApi({ surfaceContext: requestSurface, handlers });
  const adapter = createCanonicalPluginReactNativeHostApiAdapter({
    surface: createChannelsSettingsSurfaceContextFixture(),
    requestSurface,
    handleRequest: owner.handleRequest,
    installedMethods: owner.installedMethods,
  });
  mountedHostAdapters.push(adapter);
  const readResource = vi.fn(adapter.api.readResource);
  const executeAction = vi.fn(adapter.api.executeAction);
  const selectActionInput = vi.fn(adapter.api.selectActionInput);
  const watchResource = vi.fn(adapter.api.watchResource);
  return {
    hostApi: { ...adapter.api, readResource, executeAction, selectActionInput, watchResource },
    readResource,
    executeAction,
    selectActionInput,
    watchResource,
    invalidateResource: (
      digest: ResourceInvalidationDigest,
      resourceLocalId: typeof CHANNELS_CONNECTIONS_RESOURCE.localId | typeof CHANNELS_BINDINGS_RESOURCE.localId = CHANNELS_CONNECTIONS_RESOURCE.localId,
    ) => {
      const subscriptionId = subscriptions.get(resourceLocalId);
      if (subscriptionId === undefined) throw new Error('Expected the Resource watch to be established.');
      adapter.publishResourceSubscriptionEvent({ version: 1, subscriptionId, kind: 'invalidated', digest });
    },
  };
}

function findByTestId(node: ReactTestRenderer, testID: string) {
  return node.root.findAll((instance) => instance.props?.testID === testID);
}

/** Host decoding crosses an async import boundary; await the rendered contract, not a microtask count. */
async function waitForChannelsSurface(
  host: Pick<ReturnType<typeof createChannelsHostApi>, 'readResource'>,
  assertion: () => void,
): Promise<void> {
  // Await the actual transport promises inside act so asynchronous decoding
  // cannot publish between the assertion observer's attempts.
  const reads = host.readResource.mock.results
    .filter(result => result.type === 'return')
    .map(result => result.value);
  await act(async () => { await Promise.allSettled(reads); });
  await vi.waitFor(async () => {
    await flushHookEffects();
    assertion();
  });
}

function findPressableByTestId(node: ReactTestRenderer, testID: string) {
  const pressable = findByTestId(node, testID).find(
    (instance) => typeof instance.props?.onPress === 'function',
  );
  if (!pressable) throw new Error(`Expected an interactive control for ${testID}.`);
  return pressable;
}

function findPressableByAccessibilityLabel(node: ReactTestRenderer, label: string) {
  const pressable = node.root.findAll((instance) => (
    instance.props?.accessibilityLabel === label && typeof instance.props?.onPress === 'function'
  ))[0];
  if (!pressable) throw new Error(`Expected an interactive control labelled ${label}.`);
  return pressable;
}

/** A field Select's menu as the shared Dropdown receives it; the test renderer has no menu layer to press. */
function findFieldMenu(node: ReactTestRenderer, testID: string) {
  const menu = findByTestId(node, testID).find((instance) => (
    Array.isArray(instance.props?.items) && typeof instance.props?.onSelect === 'function'
  ));
  if (!menu) throw new Error(`Expected a field menu for ${testID}.`);
  return menu;
}

function findTextFieldByTestId(node: ReactTestRenderer, testID: string) {
  const textField = findByTestId(node, testID).find(
    (instance) => typeof instance.props?.onChangeText === 'function',
  );
  if (!textField) throw new Error(`Expected a text field for ${testID}.`);
  return textField;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function renderedTestIds(node: ReactTestRenderer): readonly string[] {
  return node.root.findAll((instance) => typeof instance.props?.testID === 'string')
    .map((instance) => instance.props.testID as string);
}

function hasRenderedHostType(instance: ReactTestInstance, type: string): boolean {
  return String(instance.type) === type;
}

function hasRenderedAncestor(instance: ReactTestInstance, type: string): boolean {
  let ancestor = instance.parent;
  while (ancestor !== null) {
    if (hasRenderedHostType(ancestor, type)) return true;
    ancestor = ancestor.parent;
  }
  return false;
}

function safeAreaOwnerCount(node: ReactTestRenderer): number {
  return node.root.findAll((instance) => {
    const insets = instance.props?.safeAreaInsets;
    return insets !== undefined
      && insets !== null
      && typeof insets === 'object'
      && 'top' in insets
      && 'right' in insets
      && 'bottom' in insets
      && 'left' in insets;
  }).length;
}

async function renderChannelsSurface(
  hostApi: ReturnType<typeof createChannelsHostApi>['hostApi'],
  surface = createChannelsSettingsSurfaceContextFixture(),
  presentationHost?: unknown,
  dataClient?: PluginUiDataClient,
  subPath?: string,
  existingRenderer?: ReactTestRenderer,
) {
  const { renderSurface } = await import('../../../../../../packages/plugins/channels/src/ui/renderSurface');
  const element = renderSurface({
    plugin: { id: 'happier.channels', version: '0.0.0' },
    view: surface.mount.kind === 'destination' && surface.mount.destination.localId === 'conversations'
      ? { id: 'conversations', placement: 'appPage' }
      : CHANNELS_SETTINGS_VIEW,
    surface,
    hostApi,
    subPath,
    signal: new AbortController().signal,
  } as never);
  if (!React.isValidElement(element)) {
    throw new Error('Channels renderSurface must return a React element.');
  }
  const effectiveDataClient = dataClient ?? createOfflineChannelsDataClient({ rows: [] }).client;
  const privateBindings = {
    ...(presentationHost === undefined ? {} : { presentationHost }),
    dataClient: effectiveDataClient,
  };
  const mountedElement = Object.keys(privateBindings).length === 0
    ? element
    : React.cloneElement(element as React.ReactElement<Record<string, unknown>>, privateBindings);
  let rendered: ReactTestRenderer | undefined;
  await act(async () => {
    if (existingRenderer) {
      existingRenderer.update(mountedElement);
      rendered = existingRenderer;
    } else {
      rendered = create(mountedElement);
    }
  });
  await flushHookEffects();
  if (!rendered) throw new Error('Expected Channels surface to mount.');
  return rendered;
}

function createChannelsBrandPresentationHost(names: Readonly<Record<string, string>>) {
  const resolveBrandDisplayName = vi.fn((pluginId: string) => names[pluginId] ?? 'Unavailable');
  const renderBrandMark = vi.fn((input: Readonly<{
    pluginId: string;
    size?: 'small' | 'medium' | 'large';
    showName?: boolean;
    externallyLabelled?: boolean;
    testID?: string;
  }>) => React.createElement('ProviderBrandMark', {
    testID: input.testID,
    accessible: input.externallyLabelled !== true,
    ...(input.externallyLabelled === true
      ? {}
      : { accessibilityLabel: resolveBrandDisplayName(input.pluginId) }),
  }));
  return {
    presentationHost: {
      brand: { displayName: 'Conversation Channels' },
      resolveBrandDisplayName,
      renderBrandMark,
      renderMarkdown: () => null,
      renderCodeBlock: () => null,
      renderPopover: () => null,
      renderIcon: () => null,
    } as never,
    resolveBrandDisplayName,
    renderBrandMark,
  };
}

function renderChannelsConversation(
  hostApi: ReturnType<typeof createChannelsHostApi>['hostApi'],
  surface = createChannelsPageSurfaceContextFixture(),
  presentationHost?: unknown,
  dataClient?: PluginUiDataClient,
  subPath = 'binding-1',
  existingRenderer?: ReactTestRenderer,
) {
  return renderChannelsSurface(hostApi, surface, presentationHost, dataClient, subPath, existingRenderer);
}

let renderer: ReactTestRenderer | null = null;

afterEach(() => {
  act(() => {
    renderer?.unmount();
  });
  renderer = null;
  for (const adapter of mountedHostAdapters.splice(0)) adapter.dispose();
  vi.restoreAllMocks();
});

describe('Channels settings surface (real source, mounted)', () => {
  it('joins a conversation with its owning connection on the canonical detail page', async () => {
    const connection = connectionFixture({
      attention: {
        outwardDelivery: {
          retryDue: true,
          notDelivered: false,
          partial: false,
          outcomeUnknown: false,
        },
      },
    });
    const binding = bindingFixture();
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
      readBindingsResource: async () => bindingResourceContent([binding]),
    });

    renderer = await renderChannelsConversation(host.hostApi);

    expect(host.watchResource).toHaveBeenCalledWith(
      CHANNELS_BINDINGS_RESOURCE,
      expect.any(Function),
      expect.any(Object),
    );
    expect(host.readResource).toHaveBeenCalledWith(
      CHANNELS_BINDINGS_RESOURCE,
      expect.any(Object),
    );
    // The real adapter lazily loads its response codecs. Join those first
    // reads under act before asserting their rendered result.
    await act(async () => {
      await Promise.all(host.readResource.mock.results.map(result => result.value));
    });
    await vi.waitFor(async () => {
      await flushHookEffects();
      expect(findByTestId(renderer!, 'channels-binding-binding-1').length).toBeGreaterThan(0);
    });
    const detail = JSON.stringify(renderer.toJSON());
    expect(detail).toContain('Support discussion');
    // The Session is named by its read (this host cannot read Sessions), never by the summary's raw id.
    expect(detail).toContain('Session unavailable');
    expect(detail).not.toContain('session-support');
    expect(findByTestId(renderer, 'channels-binding-bot-attention-binding-1').length).toBeGreaterThan(0);
    expect(findPressableByTestId(renderer, 'channels-binding-pause-binding-1').props.disabled).toBe(false);
  });

  it('projects each Session approval scope distinctly without granting or exposing approval authority', async () => {
    const connection = connectionFixture();
    const requestScopeBinding = bindingFixture({
      approval: { kind: 'enabled', maximumScope: 'request' },
    });
    const sessionScopeBinding = bindingFixture({
      bindingId: 'binding-approval-session',
      approval: { kind: 'enabled', maximumScope: 'session' },
    });
    const automationBinding = bindingFixture({
      bindingId: 'binding-automation',
      target: { kind: 'automation', summary: 'automation-daily' },
      deliveryMode: 'finalResult',
      approval: { kind: 'notApplicable' },
    });
    const approvalOffBinding = bindingFixture({
      bindingId: 'binding-approval-off',
      approval: { kind: 'off' },
    });
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
      readBindingsResource: async () => bindingResourceContent([
        requestScopeBinding,
        sessionScopeBinding,
        automationBinding,
        approvalOffBinding,
      ]),
    });

    for (const [bindingId, expected, forbidden] of [
      ['binding-1', 'One request at a time', 'Up to the whole session'],
      ['binding-approval-session', 'Up to the whole session', 'One request at a time'],
      ['binding-automation', undefined, '/allow or /deny'],
      ['binding-approval-off', 'Off', '/allow or /deny'],
    ] as const) {
      if (renderer) act(() => renderer?.unmount());
      renderer = await renderChannelsConversation(host.hostApi, undefined, undefined, undefined, bindingId);
      await vi.waitFor(async () => {
        await flushHookEffects();
        expect(findByTestId(renderer!, `channels-binding-${bindingId}`).length).toBeGreaterThan(0);
      });
      const detail = JSON.stringify(renderer.toJSON());
      if (expected !== undefined) expect(detail).toContain(expected);
      expect(detail).not.toContain(forbidden);
      expect(findPressableByTestId(renderer, 'channels-binding-pause-' + bindingId).props.disabled).toBe(false);
    }

    // Projection never gives the surface authority to answer permissions.
    expect(host.executeAction).not.toHaveBeenCalled();
  });

  it('uses the binding row revision for the canonical enablement Action and rereads its Resource', async () => {
    const connection = connectionFixture();
    let binding = bindingFixture();
    let bindingDigestCharacter = 'b';
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
      readBindingsResource: async () => bindingResourceContent([binding], bindingDigestCharacter),
      executeAction: async (actionId, payload) => {
        expect(actionId).toBe('binding/set-enabled-v1');
        expect(payload).toEqual({
          bindingId: binding.bindingId,
          expectedRevision: binding.revision,
          enabled: false,
        });
        binding = bindingFixture({ revision: 7, enabled: false });
        bindingDigestCharacter = 'd';
        return {
          kind: 'updated',
          bindingId: binding.bindingId,
          revision: binding.revision,
          authorityEpoch: 7,
        };
      },
    });

    renderer = await renderChannelsConversation(host.hostApi);
    await vi.waitFor(async () => {
      await flushHookEffects();
      expect(findByTestId(renderer!, 'channels-binding-binding-1').length).toBeGreaterThan(0);
    });
    const toggle = findPressableByTestId(renderer, 'channels-binding-pause-binding-1');
    expect(toggle.props.disabled).toBe(false);
    expect(toggle.props.title).toBe('Pause');

    await act(async () => {
      toggle.props.onPress();
      await Promise.resolve();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(host.readResource.mock.calls.filter(([resource]) => (
      (resource as Readonly<{ localId: string }>).localId === CHANNELS_BINDINGS_RESOURCE.localId
    )).length).toBeGreaterThanOrEqual(2);
    expect(findByTestId(renderer, 'channels-binding-turn-on-binding-1').length).toBeGreaterThan(0);
  });

  /**
   * The REAL mounted composition — the canonical host-method table plus the
   * canonical React Native adapter — rather than a hand-written host object.
   *
   * A structurally Resource-incapable fake cannot express the outage this
   * product actually has: the adapter deliberately keeps `version().methods`
   * stable across a daemon reconnect and reports transient unreachability per
   * call (`hostApi.test.ts` pins that contract). Building the mount the way
   * `PluginSurfaceHost` builds it is what makes this test able to fail.
   */
  function createRealMountChannelsHostApi(input: Readonly<{
    isDaemonReachable: () => boolean;
    readResource: PluginSurfaceHostApiMethodHandler;
  }>) {
    const requestSurface = {
      pluginId: 'happier.channels',
      contributionId: 'channels-renderer',
      surfaceId: 'surface_channels_outage',
      placement: 'appSurface',
      platform: 'ios',
      channel: 'internal',
      resourceScope: [],
      diagnostics: [],
    } satisfies PluginUiSurfaceContextV1;
    const handlers: PluginSurfaceHostApiHandlers = {
      readResource: input.readResource,
      watchResource: () => ({}),
      disposeHostResource: () => ({}),
      executeAction: () => createPluginSurfaceHostApiError('unavailable', ['channels_outage_fixture']),
    };
    const host = createPluginSurfaceHostApi({
      surfaceContext: requestSurface,
      handlers,
      // Exactly the narrowing the bound controller applies while the daemon is
      // unreachable, mirrored from the deciding adapter test.
      isMethodAvailable: (method) => method === 'context' || input.isDaemonReachable(),
    });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({
      surface: createChannelsPageSurfaceContextFixture({
        machineConnectionPending: false,
        machineExecutionReady: input.isDaemonReachable(),
        requesterExecutionReady: true,
      }),
      requestSurface,
      handleRequest: host.handleRequest,
      installedMethods: host.installedMethods,
      getInstalledMethods: () => host.installedMethods,
      getAdmissionMethods: () => host.admissionMethods,
    });
    return adapter;
  }

  function resourceResponsePayload(content: Readonly<{
    contentType: string;
    digest: string;
    bytes: Uint8Array;
  }>) {
    return {
      contentType: content.contentType,
      digest: content.digest,
      bytesBase64: Buffer.from(content.bytes).toString('base64'),
    };
  }

  it.each(['app page', 'settings'] as const)('offers host Machine recovery from the Channels %s', async (entry) => {
    const adapter = createRealMountChannelsHostApi({
      isDaemonReachable: () => false,
      readResource: vi.fn(),
    });
    const openMachineSetup = vi.fn();
    const { presentationHost } = createChannelsBrandPresentationHost({});
    const hostPresentation = { ...(presentationHost as object),
      readMachineResourceRecovery: () => ({
        description: 'Add a machine to continue.',
        action: { label: 'Add a machine', onPress: openMachineSetup, testID: 'host-add-machine' },
      }),
    };
    const surface = entry === 'app page' ? adapter.getSurfaceContext() : createChannelsSettingsSurfaceContextFixture({
      machineConnectionPending: false, machineExecutionReady: false, requesterExecutionReady: true,
    });
    try {
      renderer = await renderChannelsSurface(adapter.api as never, surface, hostPresentation, undefined, '');
      expect(JSON.stringify(renderer.toJSON())).not.toContain('Resource execution is unavailable');
      await act(async () => { findPressableByTestId(renderer!, 'host-add-machine').props.onPress(); });
      expect(openMachineSetup).toHaveBeenCalledOnce();
    } finally {
      adapter.dispose();
    }
  });

  it('opens the Account-local policy editor during a real mounted daemon outage and returns online on reconnect', async () => {
    const connection = offlineConnectionStateRow();
    const binding = offlineBindingStateRow();
    const data = createOfflineChannelsDataClient({ rows: [connection, binding] });
    let daemonReachable = false;
    const readResource = vi.fn<PluginSurfaceHostApiMethodHandler>((request) => {
      const resource = (request.payload as Readonly<{ resource?: Readonly<{ localId?: string }> }>)?.resource;
      return resourceResponsePayload(resource?.localId === CHANNELS_BINDINGS_RESOURCE.localId
        ? bindingResourceContent([bindingFixture({ bindingId: 'binding-daemon-1' })])
        : connectionResourceContent([connectionFixture()]));
    });
    const adapter = createRealMountChannelsHostApi({
      isDaemonReachable: () => daemonReachable,
      readResource,
    });

    try {
      // The structural contract is what makes this an OUTAGE and not a
      // capability verdict: the mount still advertises the Resource methods.
      expect(adapter.api.version().methods).toContain('readResource');
      expect(adapter.api.version().methods).toContain('watchResource');

      renderer = await renderChannelsConversation(
        adapter.api as never,
        adapter.getSurfaceContext(),
        undefined,
        data.client,
      '',
      );
      await flushHookEffects();

      // Cold offline presentation: the direct Account rows, and none of the
      // daemon-only setup vertical.
      await vi.waitFor(() => {
        expect(findByTestId(renderer!, 'channels-page-row-binding-offline-1').length).toBeGreaterThan(0);
      });
      expect(findByTestId(renderer, 'channels-provider-setup-picker')).toHaveLength(0);
      expect(data.query).toHaveBeenCalled();

      renderer = await renderChannelsConversation(
        adapter.api as never, adapter.getSurfaceContext(), undefined, data.client, 'binding-offline-1', renderer,
      );
      await act(async () => {
        findPressableByTestId(renderer!, 'channels-binding-edit-binding-offline-1').props.onPress();
      });
      await flushHookEffects();
      expect(findByTestId(renderer, 'channels-binding-target-delivery-mode').length).toBeGreaterThan(0);
      renderer = await renderChannelsConversation(
        adapter.api as never, adapter.getSurfaceContext(), undefined, data.client, '', renderer,
      );
      expect(readResource).not.toHaveBeenCalled();

      // The mounted host publishes execution readmission on reconnect; an
      // unclassified settled refusal does not authorize Resource polling.
      await act(async () => {
        daemonReachable = true;
        adapter.pushSurfaceContext(createChannelsPageSurfaceContextFixture({ machineExecutionReady: true }));
      });
      await vi.waitFor(async () => {
        await flushHookEffects();
        expect(findByTestId(renderer!, 'channels-page-row-binding-daemon-1').length).toBeGreaterThan(0);
      }, { timeout: 10_000, interval: 100 });
      expect(findByTestId(renderer, 'channels-page-row-binding-offline-1')).toHaveLength(0);
      expect(readResource).toHaveBeenCalled();
    } finally {
      adapter.dispose();
    }
  });

  it('keeps a reachable daemon on the online surface when its Resource itself fails', async () => {
    const connection = offlineConnectionStateRow();
    const binding = offlineBindingStateRow();
    const data = createOfflineChannelsDataClient({ rows: [connection, binding] });
    const adapter = createRealMountChannelsHostApi({
      isDaemonReachable: () => true,
      readResource: (request) => {
        const resource = (request.payload as Readonly<{ resource?: Readonly<{ localId?: string }> }>)?.resource;
        // A daemon-side refusal of one Resource shares the public
        // `unavailable` code with an outage. Only the method-unavailability
        // diagnostic separates them, and this arm carries a different one.
        return resource?.localId === CHANNELS_BINDINGS_RESOURCE.localId
          ? createPluginSurfaceHostApiError('unavailable', ['plugin_resource_not_declared'])
          : resourceResponsePayload(connectionResourceContent([connectionFixture()]));
      },
    });

    try {
      renderer = await renderChannelsConversation(
        adapter.api as never,
        createChannelsPageSurfaceContextFixture(),
        undefined,
        data.client,
      'binding-offline-1',
      );
      await flushHookEffects();

      // The daemon surface reports the failed binding Resource; the
      // Account-local editor would instead have rendered its own rows, which
      // the direct Data client above is deliberately holding.
      await vi.waitFor(() => {
        expect(findByTestId(renderer!, 'channels-bindings-error').length).toBeGreaterThan(0);
      });
      expect(findByTestId(renderer, 'channels-binding-binding-offline-1')).toHaveLength(0);
    } finally {
      adapter.dispose();
    }
  });

  it('reads and CAS-writes Account-local binding policy cold offline without invoking daemon Resources or Actions', async () => {
    const connection = offlineConnectionStateRow();
    const binding = offlineBindingStateRow({ approval: 'off' });
    const targetedContributions = channelsProviderTargetedContributions();
    const data = createOfflineChannelsDataClient({ rows: [connection, binding] });
    const host = createChannelsHostApi({
      methods: ['admitAction', 'executeAction', 'selectActionInput', 'watchContext'],
      readResource: async () => {
        throw Object.assign(new Error('Daemon Resource must not run in cold offline Account policy mode.'), {
          code: 'unavailable',
        });
      },
      executeAction: async () => {
        throw Object.assign(new Error('Daemon Action must not replace Account-local policy CAS.'), {
          code: 'unavailable',
        });
      },
    });

    renderer = await renderChannelsConversation(
      host.hostApi,
      createChannelsPageSurfaceContextFixture({ targetedContributions }),
      undefined,
      data.client,
      'binding-offline-1',
    );
    await flushHookEffects();

    expect(data.query).toHaveBeenCalledWith(
      expect.objectContaining({
        index: CHANNEL_STATE_INDEX_ID.byKind,
        prefix: [CHANNEL_STATE_RECORD_KIND.binding],
        order: 'asc',
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(host.readResource).not.toHaveBeenCalled();
    expect(host.watchResource).not.toHaveBeenCalled();
    expect(host.selectActionInput).not.toHaveBeenCalled();
    expect(findByTestId(renderer, 'channels-provider-setup-picker')).toHaveLength(0);
    const detail = JSON.stringify(renderer.toJSON());
    expect(detail).toContain('Offline support conversation');
    expect(detail).toContain('Session unavailable');
    expect(detail).not.toContain('session-visible-summary');
    expect(findByTestId(renderer, 'channels-binding-pause-binding-offline-1').length).toBeGreaterThan(0);

    const renderedBeforeWrite = JSON.stringify(renderer.toJSON());
    expect(renderedBeforeWrite).not.toContain('endpoint-private');
    expect(renderedBeforeWrite).not.toContain('allowed-principal-private');
    expect(renderedBeforeWrite).not.toContain('approval-principal-private');
    expect(renderedBeforeWrite).not.toContain('new-session-principal-private');
    expect(renderedBeforeWrite).not.toContain('private-recipe');
    expect(renderedBeforeWrite).not.toContain('provider-config-private');
    expect(renderedBeforeWrite).not.toContain('materialization-private');

    const directReadsBeforeWrite = data.query.mock.calls.length;
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-binding-pause-binding-offline-1').props.onPress();
      await Promise.resolve();
    });
    await flushHookEffects();

    expect(host.executeAction).not.toHaveBeenCalled();
    expect(data.batch).toHaveBeenCalledWith([
      // Turning a binding off changes this connection's delivery demand, so the
      // canonical writer rewrites the owning connection row byte-equal to
      // advance its revision and defeat a concurrent transfer that already
      // scanned the old demand.
      {
        kind: 'put',
        value: connection.value,
        expectedRevision: connection.revision,
      },
      expect.objectContaining({
        kind: 'put',
        expectedRevision: binding.revision,
        value: expect.objectContaining({
          id: binding.rowId,
          'record-kind': CHANNEL_STATE_RECORD_KIND.binding,
          payload: expect.objectContaining({
            enabled: false,
            authorityEpoch: 4,
          }),
        }),
      }),
    ], expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(data.query.mock.calls.length).toBeGreaterThan(directReadsBeforeWrite);
    expect(findByTestId(renderer, 'channels-binding-turn-on-binding-offline-1').length).toBeGreaterThan(0);
    const savedPendingMachineReconciliation = findByTestId(
      renderer,
      'channels-binding-saved-pending-machine-reconciliation',
    )[0];
    expect(savedPendingMachineReconciliation?.props.label).toBe(
      'Saved to your Account. The selected machine will reconcile this policy when it is available.',
    );
  });

  it('reads and CAS-writes Account-local connection policy cold offline without invoking daemon Resources or Actions', async () => {
    const connection = offlineConnectionStateRow();
    const binding = offlineBindingStateRow();
    const data = createOfflineChannelsDataClient({ rows: [connection, binding] });
    const host = createChannelsHostApi({
      methods: ['admitAction', 'executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('Cold offline connection policy must not invoke a daemon Resource.');
      },
      executeAction: async () => {
        throw new Error('Cold offline connection policy must not invoke a daemon Action.');
      },
    });

    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture(),
      undefined,
      data.client,
    );
    await flushHookEffects();

    expect(data.query).toHaveBeenCalledWith(
      expect.objectContaining({
        index: CHANNEL_STATE_INDEX_ID.byKind,
        prefix: [CHANNEL_STATE_RECORD_KIND.connection],
        order: 'asc',
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-offline-1').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-connection-provider-actions-unavailable').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-connection-delete')).toHaveLength(0);
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-enabled').props.onPress();
    });
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    await flushHookEffects();

    expect(host.readResource).not.toHaveBeenCalled();
    expect(host.executeAction).not.toHaveBeenCalled();
    expect(data.batch).toHaveBeenCalledWith([
      expect.objectContaining({
        kind: 'put',
        expectedRevision: connection.revision,
        value: expect.objectContaining({
          id: connection.rowId,
          'record-kind': CHANNEL_STATE_RECORD_KIND.connection,
          payload: expect.objectContaining({
            enabled: false,
            authorityEpoch: 3,
          }),
        }),
      }),
    ], expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(findByTestId(renderer, 'channels-binding-saved-pending-machine-reconciliation').length).toBeGreaterThan(0);
  });

  it.each(['declined', 'failed'] as const)('keeps the edit and sends it when the offline Save is pressed again after it was %s', async (outcome) => {
    const connection = offlineConnectionStateRow();
    let declineConfirmation = outcome === 'declined';
    let batchFailure: unknown = outcome === 'failed'
      ? Object.assign(new Error('The Account is temporarily unavailable.'), { code: 'plugin_collection_unavailable' })
      : undefined;
    const data = createOfflineChannelsDataClient({ rows: [connection], batchFailure: () => batchFailure });
    const host = createChannelsHostApi({
      methods: ['admitAction', 'executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('Offline Save uses the Account Collection.');
      },
      admitAction: async () => ({ admitted: !declineConfirmation }),
    });

    renderer = await renderChannelsSurface(host.hostApi, undefined, undefined, data.client);
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-offline-1').props.onPress();
    });
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-enabled').props.onPress();
    });
    expect(findPressableByTestId(renderer, 'channels-connection-enabled').props.checked).toBe(false);

    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    await flushHookEffects();

    // The person got an outcome and lost nothing: the toggled value is still in the form and Save is offered again.
    expect(data.rows.get(connection.rowId)).toEqual(connection);
    expect(findPressableByTestId(renderer, 'channels-connection-enabled').props.checked).toBe(false);
    expect(findPressableByTestId(renderer, 'channels-connection-save').props.disabled).toBe(false);
    expect(findPressableByTestId(renderer, 'channels-connection-save').props.busy).not.toBe(true);

    declineConfirmation = false;
    batchFailure = undefined;
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    await flushHookEffects();

    expect(data.batch).toHaveBeenLastCalledWith([
      expect.objectContaining({
        kind: 'put',
        expectedRevision: connection.revision,
        value: expect.objectContaining({
          id: connection.rowId,
          payload: expect.objectContaining({ enabled: false }),
        }),
      }),
    ], expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(data.rows.get(connection.rowId)?.revision).toBe(connection.revision + 1);
  });

  it('offers Reload when a newer Account policy wins before the offline Save', async () => {
    const connection = offlineConnectionStateRow();
    let queryFailure: Error | undefined;
    const data = createOfflineChannelsDataClient({ rows: [connection], queryFailure: () => queryFailure });
    const host = createChannelsHostApi({
      methods: ['admitAction', 'executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('Offline Save uses the Account Collection.');
      },
    });

    renderer = await renderChannelsSurface(host.hostApi, undefined, undefined, data.client);
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-offline-1').props.onPress();
    });
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-enabled').props.onPress();
    });
    const newer = offlineConnectionStateRow({ revision: connection.revision + 1 });
    data.rows.set(connection.rowId, newer);
    // Keep the list on the revision the person edited, even during the
    // post-Save refresh. The next get sees the concurrent writer's revision.
    queryFailure = new Error('Temporary Collection query failure');

    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    await flushHookEffects();

    expect(data.rows.get(connection.rowId)).toEqual(newer);
    expect(data.batch).not.toHaveBeenCalled();
    expect(findByTestId(renderer, 'channels-connection-source-changed').length).toBeGreaterThan(0);
    expect(findPressableByTestId(renderer, 'channels-connection-save').props.disabled).toBe(true);
    expect(findByTestId(renderer, 'channels-save-error')).toHaveLength(0);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-source-changed-reload').props.onPress();
    });
    await flushHookEffects();
    expect(findPressableByTestId(renderer, 'channels-connection-save').props.disabled).toBe(true);
    expect(findPressableByTestId(renderer, 'channels-connection-enabled').props.checked).toBe(false);

    queryFailure = undefined;
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-source-changed-reload').props.onPress();
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-connection-source-changed')).toHaveLength(0);
    expect(findPressableByTestId(renderer, 'channels-connection-enabled').props.checked).toBe(true);
  });

  it('paginates the bounded 256-row Account-local binding index through the Data-owned 200-row page ceiling', async () => {
    const connection = offlineConnectionStateRow();
    const bindings = Array.from({ length: 256 }, (_, index) => offlineBindingStateRow({
      id: `binding-offline-${String(index + 1).padStart(3, '0')}`,
      connectionId: connection.rowId,
    }));
    const data = createOfflineChannelsDataClient({ rows: [connection, ...bindings] });
    const host = createChannelsHostApi({
      methods: ['executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('Direct Account policy pagination must not invoke a daemon Resource.');
      },
    });

    renderer = await renderChannelsConversation(
      host.hostApi,
      createChannelsPageSurfaceContextFixture(),
      undefined,
      data.client,
      '',
    );
    await flushHookEffects();

    const bindingQueries = data.query.mock.calls.filter(([request]) => (
      request.prefix?.[0] === CHANNEL_STATE_RECORD_KIND.binding
    ));
    expect(bindingQueries.length).toBeGreaterThanOrEqual(2);
    expect(bindingQueries.every(([request]) => (
      request.index === CHANNEL_STATE_INDEX_ID.byKind
      && request.order === 'asc'
      && request.limit !== undefined
      && request.limit <= 200
    ))).toBe(true);
    expect(bindingQueries.some(([request]) => request.cursor !== undefined)).toBe(true);
    expect(findByTestId(renderer, 'channels-page-row-binding-offline-001').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-page-row-binding-offline-256').length).toBeGreaterThan(0);
    const bindingRows = renderer.root.findAll((instance) => (
      typeof instance.props?.testID === 'string'
      && instance.props.testID.startsWith('channels-page-row-binding-offline-')
    ));
    expect(new Set(bindingRows.map((instance) => instance.props.testID)).size).toBe(256);
    expect(host.readResource).not.toHaveBeenCalled();
  });

  it('keeps advertised daemon Resource failure distinct from Account-policy fallback while retaining direct ingress attention', async () => {
    const data = createOfflineChannelsDataClient({
      rows: [offlineConnectionStateRow(), offlineBindingStateRow()],
    });
    const diagnostic = 'daemon-only resource diagnostic must not reach Account policy UI';
    const host = createChannelsHostApi({
      readResource: async () => {
        throw Object.assign(new Error(diagnostic), { code: 'unavailable' });
      },
      readBindingsResource: async () => {
        throw Object.assign(new Error(diagnostic), { code: 'unavailable' });
      },
    });

    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture(),
      undefined,
      data.client,
    );
    await flushHookEffects();

    expect(host.readResource).toHaveBeenCalled();
    expect(data.query).toHaveBeenCalledWith({
      index: CHANNEL_STATE_INDEX_ID.byAttention,
      prefix: [true],
      order: 'asc',
      limit: 50,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(data.query.mock.calls.every(([request]) => (
      request.index === CHANNEL_STATE_INDEX_ID.byAttention
    ))).toBe(true);
    expect(findByTestId(renderer, 'channels-settings-content').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-binding-create')).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(diagnostic);
  });

  it('keeps direct blocked-ingress recovery available while the advertised binding Resource is unavailable', async () => {
    const obligationId = 'I'.repeat(43);
    const data = createOfflineChannelsDataClient({
      rows: [ingressAttentionStateRow({ id: obligationId, revision: 7 })],
    });
    const host = createChannelsHostApi({
      readResource: async () => {
        throw Object.assign(new Error('Binding Resource details are unavailable.'), { code: 'unavailable' });
      },
      readBindingsResource: async () => {
        throw Object.assign(new Error('Binding Resource details are unavailable.'), { code: 'unavailable' });
      },
      executeAction: async (actionId, payload) => {
        expect(actionId).toBe(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.ingressRetry);
        expect(payload).toEqual({ obligationId, expectedRevision: 7 });
        return { kind: 'retryScheduled', obligationId, revision: 8 };
      },
    });

    renderer = await renderChannelsSurface(host.hostApi, undefined, undefined, data.client);
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-settings-content').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-binding-create')).toHaveLength(0);
    expect(data.query).toHaveBeenCalledWith({
      index: CHANNEL_STATE_INDEX_ID.byAttention,
      prefix: [true],
      order: 'asc',
      limit: 50,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(data.query.mock.calls.every(([request]) => (
      request.index === CHANNEL_STATE_INDEX_ID.byAttention
    ))).toBe(true);
    const resourceReadsBeforeRetry = host.readResource.mock.calls.length;
    await act(async () => {
      await findPressableByTestId(
        renderer!,
        `channels-ingress-attention-retry-${obligationId}`,
      ).props.onPress();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(host.readResource.mock.calls.length).toBe(resourceReadsBeforeRetry);
  });

  it('retains Account-local binding last-known-good rows without disclosing direct Data diagnostics', async () => {
    const connection = offlineConnectionStateRow();
    const binding = offlineBindingStateRow();
    const diagnostic = 'secret Account Data endpoint=never-disclose';
    let queryFailure: unknown;
    const data = createOfflineChannelsDataClient({
      rows: [connection, binding],
      queryFailure: () => queryFailure,
    });
    const host = createChannelsHostApi({
      methods: ['executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('A cold offline Account policy read must not reach the daemon Resource.');
      },
    });

    renderer = await renderChannelsConversation(
      host.hostApi,
      createChannelsPageSurfaceContextFixture(),
      undefined,
      data.client,
      'binding-offline-1',
    );
    queryFailure = Object.assign(new Error(diagnostic), { code: 'unavailable' });
    // The host updates the mounted input signal; the real Account reader
    // rereads the same Collection while retaining its last successful rows.
    renderer = await renderChannelsConversation(
      host.hostApi, undefined, undefined, data.client, 'binding-offline-1', renderer,
    );

    expect(findByTestId(renderer, 'channels-binding-binding-offline-1').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-bindings-resource-stale').length).toBeGreaterThan(0);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(diagnostic);
    expect(host.readResource).not.toHaveBeenCalled();

    queryFailure = undefined;
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-bindings-resource-stale-action').props.onPress();
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-bindings-resource-stale')).toHaveLength(0);
  });

  it('drops Account-local last-known-good rows when the mounted Collection identity is replaced', async () => {
    // The host rebuilds this surface's Data client for a new Account lifetime,
    // so a replacement Collection is a different Account scope. Its first read
    // is made to FAIL here: a successor that answered instantly could not
    // distinguish a dropped last-known-good from a retained one.
    const { renderSurface } = await import('../../../../../../packages/plugins/channels/src/ui/renderSurface');
    const accountA = createOfflineChannelsDataClient({
      rows: [offlineConnectionStateRow(), offlineBindingStateRow()],
    });
    const accountB = createOfflineChannelsDataClient({
      rows: [],
      queryFailure: () => Object.assign(new Error('unavailable'), { code: 'unavailable' }),
    });
    const host = createChannelsHostApi({
      methods: ['executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('A cold offline Account policy read must not reach the daemon Resource.');
      },
    });
    const element = renderSurface({
      plugin: { id: 'happier.channels', version: '0.0.0' },
      view: { id: 'conversations', placement: 'appPage' },
      surface: createChannelsPageSurfaceContextFixture(),
      hostApi: host.hostApi,
      signal: new AbortController().signal,
      subPath: 'binding-offline-1',
    } as never);
    if (!React.isValidElement(element)) {
      throw new Error('Channels renderSurface must return a React element.');
    }
    const mountWith = (dataClient: PluginUiDataClient) => React.cloneElement(
      element as React.ReactElement<Record<string, unknown>>,
      { dataClient },
    );
    await act(async () => {
      renderer = create(mountWith(accountA.client));
    });
    await flushHookEffects();
    expect(findByTestId(renderer!, 'channels-binding-binding-offline-1').length).toBeGreaterThan(0);

    await act(async () => {
      renderer!.update(mountWith(accountB.client));
    });
    await flushHookEffects();

    expect(findByTestId(renderer!, 'channels-binding-binding-offline-1')).toHaveLength(0);
    expect(findByTestId(renderer!, 'channels-bindings-error').length).toBeGreaterThan(0);
  });

  it('does not offer a new-Session recipe control the cold-offline host cannot run', async () => {
    // Cold offline the host installs no daemon-owned `selectActionInput`, so
    // the recipe selector can only report failure after the press. The control
    // must therefore be truthfully disabled rather than presented.
    const connection = offlineConnectionStateRow();
    const binding = offlineBindingStateRow({ newSession: 'off' });
    const data = createOfflineChannelsDataClient({ rows: [connection, binding] });
    const host = createChannelsHostApi({
      methods: ['executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('A cold offline Account policy read must not reach the daemon Resource.');
      },
    });

    renderer = await renderChannelsConversation(
      host.hostApi,
      createChannelsPageSurfaceContextFixture(),
      undefined,
      data.client,
      'binding-offline-1',
    );
    const editBinding = renderer.root.findAll((instance) => (
      instance.props?.testID === 'channels-binding-edit-binding-offline-1' && typeof instance.props?.onPress === 'function'
    ))[0];
    if (!editBinding) throw new Error('Expected an Edit binding control.');
    await act(async () => {
      editBinding.props.onPress();
    });
    await flushHookEffects();

    const readControl = (testID: string) => findByTestId(renderer!, testID)
      .find((instance) => instance.props?.disabled !== undefined);
    // Control: the rest of the Session target policy is editable cold offline,
    // so a blanket `disabled` cannot be what this assertion is reading.
    expect(readControl('channels-binding-target-delivery-mode')?.props.disabled).toBe(false);
    expect(readControl('channels-binding-target-configure-new-session')?.props.disabled).toBe(true);
  });

  it('blocks a direct Account-local binding retry after an unknown mutation outcome until an explicit reread settles', async () => {
    const connection = offlineConnectionStateRow();
    const binding = offlineBindingStateRow({ approval: 'off' });
    let batchFailure: unknown = Object.assign(
      new Error('The binding change may have reached the Account.'),
      { code: 'channels_binding_set_enabled_cancelled' },
    );
    const data = createOfflineChannelsDataClient({
      rows: [connection, binding],
      batchFailure: () => batchFailure,
    });
    const host = createChannelsHostApi({
      methods: ['admitAction', 'executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('A cold offline Account policy mutation must not reach the daemon Resource.');
      },
    });

    renderer = await renderChannelsConversation(
      host.hostApi,
      createChannelsPageSurfaceContextFixture(),
      undefined,
      data.client,
      'binding-offline-1',
    );
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-binding-pause-binding-offline-1').props.onPress();
      await Promise.resolve();
    });
    await flushHookEffects();

    expect(data.batch).toHaveBeenCalledTimes(1);
    expect(findPressableByTestId(renderer, 'channels-binding-pause-binding-offline-1').props.disabled).toBe(true);
    const reconcile = findPressableByTestId(
      renderer,
      'channels-binding-outcome-unknown-reconcile-binding-offline-1',
    );
    const readsBeforeExplicitReread = data.query.mock.calls.length;
    batchFailure = undefined;
    await act(async () => {
      reconcile.props.onPress();
    });
    await flushHookEffects();

    expect(data.query.mock.calls.length).toBeGreaterThan(readsBeforeExplicitReread);
    expect(findByTestId(renderer, 'channels-binding-outcome-unknown-reconcile-binding-offline-1')).toHaveLength(0);
    expect(findPressableByTestId(renderer, 'channels-binding-pause-binding-offline-1').props.disabled).toBe(false);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-binding-pause-binding-offline-1').props.onPress();
      await Promise.resolve();
    });
    await flushHookEffects();

    expect(data.batch).toHaveBeenCalledTimes(2);
    expect(findByTestId(renderer, 'channels-binding-turn-on-binding-offline-1').length).toBeGreaterThan(0);
    expect(host.readResource).not.toHaveBeenCalled();
  });

  it('requires an explicit reread after the direct Account writer loses a committed binding CAS response', async () => {
    const connection = offlineConnectionStateRow();
    const binding = offlineBindingStateRow({ approval: 'off' });
    let batchFailureAfterCommit: unknown = Object.assign(
      new Error('The direct Account mutation response was cancelled after commit.'),
      { code: 'plugin_collection_cancelled' },
    );
    const data = createOfflineChannelsDataClient({
      rows: [connection, binding],
      batchFailureAfterCommit: () => batchFailureAfterCommit,
    });
    const host = createChannelsHostApi({
      methods: ['admitAction', 'executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('A cold offline Account policy mutation must not reach the daemon Resource.');
      },
    });

    renderer = await renderChannelsConversation(
      host.hostApi,
      createChannelsPageSurfaceContextFixture(),
      undefined,
      data.client,
      'binding-offline-1',
    );
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-binding-pause-binding-offline-1').props.onPress();
      await Promise.resolve();
    });
    await flushHookEffects();

    expect(data.rows.get(binding.rowId)).toMatchObject({
      revision: binding.revision + 1,
      value: {
        payload: { enabled: false, authorityEpoch: 4 },
      },
    });
    expect(host.executeAction).not.toHaveBeenCalled();
    expect(findPressableByTestId(renderer, 'channels-binding-pause-binding-offline-1').props.disabled).toBe(true);
    const reconcile = findPressableByTestId(
      renderer,
      'channels-binding-outcome-unknown-reconcile-binding-offline-1',
    );
    const readsBeforeExplicitReread = data.query.mock.calls.length;
    batchFailureAfterCommit = undefined;
    await act(async () => {
      reconcile.props.onPress();
    });
    await flushHookEffects();

    expect(data.query.mock.calls.length).toBeGreaterThan(readsBeforeExplicitReread);
    expect(findByTestId(renderer, 'channels-binding-outcome-unknown-reconcile-binding-offline-1')).toHaveLength(0);
    expect(findByTestId(renderer, 'channels-binding-turn-on-binding-offline-1').length).toBeGreaterThan(0);
    expect(host.readResource).not.toHaveBeenCalled();
  });

  it('requires an explicit reread after the direct Account writer loses a committed connection-policy CAS response', async () => {
    const connection = offlineConnectionStateRow();
    const binding = offlineBindingStateRow();
    let batchFailureAfterCommit: unknown = Object.assign(
      new Error('The direct Account mutation response was cancelled after commit.'),
      { code: 'plugin_collection_cancelled' },
    );
    const data = createOfflineChannelsDataClient({
      rows: [connection, binding],
      batchFailureAfterCommit: () => batchFailureAfterCommit,
    });
    const host = createChannelsHostApi({
      methods: ['admitAction', 'executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('A cold offline Account policy mutation must not reach the daemon Resource.');
      },
    });

    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture(),
      undefined,
      data.client,
    );
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-offline-1').props.onPress();
    });
    await flushHookEffects();
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-enabled').props.onPress();
    });
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    await flushHookEffects();

    expect(data.rows.get(connection.rowId)).toMatchObject({
      revision: connection.revision + 1,
      value: {
        payload: {
          enabled: false,
          authorityEpoch: 3,
        },
      },
    });
    expect(host.executeAction).not.toHaveBeenCalled();
    expect(findByTestId(renderer, 'channels-save-outcome-unknown').length).toBeGreaterThan(0);
    expect(findPressableByTestId(renderer, 'channels-connection-save').props.disabled).toBe(true);
    const reconcile = findPressableByTestId(renderer, 'channels-save-outcome-unknown-reconcile');
    const readsBeforeExplicitReread = data.query.mock.calls.length;
    batchFailureAfterCommit = undefined;
    await act(async () => {
      reconcile.props.onPress();
    });
    await flushHookEffects();

    expect(data.query.mock.calls.length).toBeGreaterThan(readsBeforeExplicitReread);
    expect(findByTestId(renderer, 'channels-save-outcome-unknown')).toHaveLength(0);
    expect(findPressableByTestId(renderer, 'channels-connection-enabled').props.checked).toBe(false);
    expect(host.readResource).not.toHaveBeenCalled();
  });

  it('retains binding last-known-good rows without disclosing Resource diagnostics', async () => {
    const connection = connectionFixture();
    const binding = bindingFixture();
    const diagnostic = 'secret: Account binding token=shh';
    let failBindingRefresh = false;
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
      readBindingsResource: async () => {
        if (failBindingRefresh) {
          throw Object.assign(new Error(diagnostic), { code: 'plugin_resource_unavailable' });
        }
        return bindingResourceContent([binding]);
      },
    });

    renderer = await renderChannelsConversation(host.hostApi);
    failBindingRefresh = true;
    await act(async () => {
      host.invalidateResource(resourceDigest('d'), CHANNELS_BINDINGS_RESOURCE.localId);
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-binding-binding-1').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-bindings-resource-stale').length).toBeGreaterThan(0);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(diagnostic);

    failBindingRefresh = false;
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-bindings-resource-stale-action').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-bindings-resource-stale')).toHaveLength(0);
  });

  it('blocks binding resubmission after an unknown outcome until a requested fresh reread settles', async () => {
    const connection = connectionFixture();
    const binding = bindingFixture();
    let deferReconciliationRead = false;
    let resolveReconciliationRead: ((content: ReturnType<typeof bindingResourceContent>) => void) | undefined;
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
      readBindingsResource: async () => {
        if (deferReconciliationRead) {
          deferReconciliationRead = false;
          return new Promise<ReturnType<typeof bindingResourceContent>>((resolve) => {
            resolveReconciliationRead = resolve;
          });
        }
        return bindingResourceContent([binding]);
      },
      executeAction: async () => {
        return createPluginSurfaceHostApiError('timeout');
      },
    });

    renderer = await renderChannelsConversation(host.hostApi);
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-binding-pause-binding-1').props.onPress();
      await Promise.resolve();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(findPressableByTestId(renderer, 'channels-binding-pause-binding-1').props.disabled).toBe(true);
    const reconcile = findPressableByTestId(
      renderer,
      'channels-binding-outcome-unknown-reconcile-binding-1',
    );
    const readsBeforeExplicitRefresh = host.readResource.mock.calls.length;
    deferReconciliationRead = true;
    await act(async () => {
      reconcile.props.onPress();
    });
    await flushHookEffects();

    expect(host.readResource.mock.calls.length).toBeGreaterThan(readsBeforeExplicitRefresh);
    expect(resolveReconciliationRead).toBeDefined();
    expect(findByTestId(renderer, 'channels-binding-outcome-unknown-reconcile-binding-1').length).toBeGreaterThan(0);
    expect(findPressableByTestId(renderer, 'channels-binding-pause-binding-1').props.disabled).toBe(true);
    await act(async () => {
      resolveReconciliationRead?.(bindingResourceContent([binding]));
    });
    await flushHookEffects();

    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-binding-outcome-unknown-reconcile-binding-1')).toHaveLength(0);
      expect(findPressableByTestId(renderer!, 'channels-binding-pause-binding-1').props.disabled).toBe(false);
    });
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-binding-pause-binding-1').props.onPress();
      await Promise.resolve();
    });
    await flushHookEffects();
    expect(host.executeAction).toHaveBeenCalledTimes(2);
  });

  it('keeps unknown binding outcome reconciliation visible when a live reread removes that row', async () => {
    const connection = connectionFixture();
    const firstBinding = bindingFixture();
    const secondBinding = bindingFixture({
      bindingId: 'binding-2',
      endpoint: { label: 'Build discussion' },
    });
    let bindings: readonly BindingResourceRow[] = [firstBinding, secondBinding];
    let bindingDigestCharacter = 'b';
    let deferReconciliationRead = false;
    let resolveReconciliationRead: ((content: ReturnType<typeof bindingResourceContent>) => void) | undefined;
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
      readBindingsResource: async () => {
        if (deferReconciliationRead) {
          deferReconciliationRead = false;
          return new Promise<ReturnType<typeof bindingResourceContent>>((resolve) => {
            resolveReconciliationRead = resolve;
          });
        }
        return bindingResourceContent(bindings, bindingDigestCharacter);
      },
      executeAction: async () => {
        return createPluginSurfaceHostApiError('timeout');
      },
    });

    renderer = await renderChannelsConversation(host.hostApi);
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-binding-pause-binding-1').props.onPress();
      await Promise.resolve();
    });
    await flushHookEffects();

    bindings = [secondBinding];
    bindingDigestCharacter = 'd';
    await act(async () => {
      host.invalidateResource(
        resourceDigest(bindingDigestCharacter),
        CHANNELS_BINDINGS_RESOURCE.localId,
      );
    });
    await flushHookEffects();

    renderer = await renderChannelsConversation(host.hostApi, undefined, undefined, undefined, 'binding-2', renderer);
    expect(findByTestId(renderer, 'channels-binding-binding-1')).toHaveLength(0);
    expect(findPressableByTestId(renderer, 'channels-binding-pause-binding-2').props.disabled).toBe(true);
    const reconcile = findPressableByTestId(renderer, 'channels-binding-outcome-unknown-reconcile');
    deferReconciliationRead = true;
    await act(async () => {
      reconcile.props.onPress();
    });
    await flushHookEffects();

    expect(resolveReconciliationRead).toBeDefined();
    expect(findByTestId(renderer, 'channels-binding-outcome-unknown-reconcile').length).toBeGreaterThan(0);
    expect(findPressableByTestId(renderer, 'channels-binding-pause-binding-2').props.disabled).toBe(true);
    await act(async () => {
      resolveReconciliationRead?.(bindingResourceContent(bindings, bindingDigestCharacter));
    });
    await flushHookEffects();

    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-binding-outcome-unknown-reconcile')).toHaveLength(0);
      expect(findPressableByTestId(renderer!, 'channels-binding-pause-binding-2').props.disabled).toBe(false);
    });
  });

  it('keeps conversations joined to the exact bot when provider types differ', async () => {
    const firstConnection = connectionFixture({
      providerPluginId: 'example.channel.alpha',
      integrationPrincipalLabel: 'Alpha Relay',
    });
    const firstBinding = bindingFixture();
    const singleProviderHost = createChannelsHostApi({
      readResource: async () => connectionResourceContent([firstConnection]),
      readBindingsResource: async () => bindingResourceContent([firstBinding]),
    });
    renderer = await renderChannelsSurface(singleProviderHost.hostApi, createChannelsPageSurfaceContextFixture());
    expect(findByTestId(renderer, 'channels-page-row-binding-1').length).toBeGreaterThan(0);

    act(() => renderer?.unmount());
    renderer = null;
    const secondConnection = connectionFixture({
      connectionId: 'connection-2',
      providerPluginId: 'example.channel.beta',
      integrationPrincipalLabel: 'Beta Relay',
    });
    const secondBinding = bindingFixture({
      bindingId: 'binding-2',
      connectionId: secondConnection.connectionId,
      endpoint: { label: 'Build discussion' },
    });
    const multiProviderHost = createChannelsHostApi({
      readResource: async () => connectionResourceContent([firstConnection, secondConnection]),
      readBindingsResource: async () => bindingResourceContent([firstBinding, secondBinding]),
    });
    renderer = await renderChannelsSurface(multiProviderHost.hostApi, createChannelsPageSurfaceContextFixture());

    expect(findByTestId(renderer, 'channels-page-row-binding-1').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-page-row-binding-2').length).toBeGreaterThan(0);
    renderer = await renderChannelsConversation(multiProviderHost.hostApi, undefined, undefined, undefined, 'binding-1', renderer);
    expect(JSON.stringify(renderer.toJSON())).toContain('Alpha Relay');
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Beta Relay');
    renderer = await renderChannelsConversation(multiProviderHost.hostApi, undefined, undefined, undefined, 'binding-2', renderer);
    expect(JSON.stringify(renderer.toJSON())).toContain('Beta Relay');
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Alpha Relay');
    expect(multiProviderHost.executeAction).not.toHaveBeenCalled();
  });

  it('groups page conversations by provider and bot identity while Settings owns setup', async () => {
    const targetedContributions = channelsProviderTargetedContributions();
    const alpha = 'example.channel.alpha';
    const beta = 'example.channel.beta';
    const connections = [
      connectionFixture({ connectionId: 'alpha-1', providerPluginId: alpha, integrationPrincipalLabel: 'Zulu bot' }),
      connectionFixture({ connectionId: 'alpha-2', providerPluginId: alpha, integrationPrincipalLabel: 'Another bot' }),
      connectionFixture({ connectionId: 'beta-1', providerPluginId: beta, integrationPrincipalLabel: 'Beta bot' }),
    ];
    const bindings = connections.map((connection, index) => bindingFixture({
      bindingId: `binding-${index}`, connectionId: connection.connectionId,
    }));
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'selectActionInput', 'watchContext', 'watchResource'],
      readResource: async () => connectionResourceContent(connections),
      readBindingsResource: async () => bindingResourceContent(bindings),
      selectActionInput: async () => ({ kind: 'cancelled' }),
    });
    const brands = createChannelsBrandPresentationHost({ [alpha]: 'Alpha Provider', [beta]: 'Beta Provider' });
    renderer = await renderChannelsSurface(host.hostApi, createChannelsSettingsSurfaceContextFixture({ targetedContributions }), brands.presentationHost);
    // Both apps are connected: Settings offers another connection rather than each app again.
    for (const providerId of [alpha, beta]) {
      expect(findByTestId(renderer, `channels-provider-setup-${providerId}-provider`)).toHaveLength(0);
    }
    expect(findPressableByTestId(renderer, 'channels-provider-setup-another')).toBeDefined();
    expect(findByTestId(renderer, 'channels-settings-open-channels').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-page-row-binding-0')).toHaveLength(0);
    act(() => renderer?.unmount());
    renderer = await renderChannelsSurface(host.hostApi, createChannelsPageSurfaceContextFixture(), brands.presentationHost);
    for (const binding of bindings) {
      expect(findByTestId(renderer, `channels-page-row-${binding.bindingId}`).length).toBeGreaterThan(0);
    }
    // Multiple bots group by bot identity; a sole bot groups by provider brand.
    for (const title of ['Zulu bot', 'Another bot', 'Beta Provider']) {
      expect(renderer.root.findAll((instance) => instance.props.title === title).length).toBeGreaterThan(0);
    }
    for (const pluginId of [alpha, beta]) {
      expect(brands.resolveBrandDisplayName).toHaveBeenCalledWith(pluginId);
      expect(brands.renderBrandMark).toHaveBeenCalledWith(expect.objectContaining({ pluginId, externallyLabelled: true }));
    }
    expect(findByTestId(renderer, 'channels-binding-provider-filters')).toHaveLength(0);
    for (const [index, providerLabel, otherProviderLabel] of [[0, 'Alpha Provider', 'Beta Provider'], [2, 'Beta Provider', 'Alpha Provider']] as const) {
      const bindingId = bindings[index]!.bindingId;
      renderer = await renderChannelsConversation(host.hostApi, createChannelsPageSurfaceContextFixture({ targetedContributions }),
        brands.presentationHost, undefined, bindingId, renderer);
      expect(JSON.stringify(renderer.toJSON())).toContain(providerLabel);
      expect(JSON.stringify(renderer.toJSON())).toContain(connections[index]!.integrationPrincipalLabel);
      expect(JSON.stringify(renderer.toJSON())).not.toContain(otherProviderLabel);
      expect(findByTestId(renderer, `channels-provider-brand-binding-${bindingId}`).some(
        (instance) => instance.props.accessible === false && instance.props.accessibilityLabel === undefined,
      )).toBe(true);
    }
  });

  it('uses neutral provider group labels when no canonical presentation is mounted', async () => {
    const connections = [
      connectionFixture({ connectionId: 'connection-alpha', providerPluginId: 'example.channel.alpha', integrationPrincipalLabel: 'Connection-only Alpha label' }),
      connectionFixture({ connectionId: 'connection-beta', providerPluginId: 'example.channel.beta', integrationPrincipalLabel: 'Connection-only Beta label' }),
    ];
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent(connections),
      readBindingsResource: async () => bindingResourceContent(connections.map((connection, index) => bindingFixture({
        bindingId: `binding-${index}`, connectionId: connection.connectionId,
      }))),
    });
    renderer = await renderChannelsSurface(host.hostApi, createChannelsPageSurfaceContextFixture());
    expect(new Set(renderedTestIds(renderer).filter((id) => id.startsWith('channels-page-row-'))).size).toBe(2);
    expect(renderer.root.findAll((instance) => instance.props.title === 'Integration provider').length).toBeGreaterThan(0);
    const rendered = JSON.stringify(renderer.toJSON());
    expect(rendered).not.toContain('Connection-only Alpha label');
    expect(rendered).not.toContain('Connection-only Beta label');

    renderer = await renderChannelsConversation(host.hostApi, undefined, undefined, undefined, 'binding-0', renderer);
    expect(JSON.stringify(renderer.toJSON())).toContain('Integration provider');
    expect(JSON.stringify(renderer.toJSON())).toContain(connections[0]!.integrationPrincipalLabel);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(connections[1]!.integrationPrincipalLabel);
    renderer = await renderChannelsConversation(host.hostApi, undefined, undefined, undefined, 'binding-1', renderer);
    expect(JSON.stringify(renderer.toJSON())).toContain('Integration provider');
    expect(JSON.stringify(renderer.toJSON())).toContain(connections[1]!.integrationPrincipalLabel);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(connections[0]!.integrationPrincipalLabel);
    expect(host.executeAction).not.toHaveBeenCalled();
  });

  it('keeps every conversation in a representative large index and exposes its selected pause control', async () => {
    const connection = connectionFixture();
    const bindings = Array.from({ length: 256 }, (_unused, index) => bindingFixture({
      bindingId: `binding-${String(index + 1).padStart(3, '0')}`, revision: index + 1,
      endpoint: { label: `External discussion ${index + 1}` },
    }));
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
      readBindingsResource: async () => bindingResourceContent(bindings),
    });
    renderer = await renderChannelsSurface(host.hostApi, createChannelsPageSurfaceContextFixture());
    const rows = new Set(renderedTestIds(renderer).filter((id) => /^channels-page-row-binding-\d{3}$/u.test(id)));
    expect(rows.size).toBe(256);
    expect(findPressableByTestId(renderer, 'channels-page-row-binding-001').props.onPress).toEqual(expect.any(Function));
    act(() => renderer?.unmount());
    renderer = await renderChannelsConversation(host.hostApi, undefined, undefined, undefined, 'binding-001');
    expect(findPressableByTestId(renderer, 'channels-binding-pause-binding-001').props.disabled).toBe(false);
    expect(findByTestId(renderer, 'channels-binding-pause-binding-001').some((instance) => (
      instance.props.role === 'button' && instance.props.accessibilityLabel === 'Pause'
    ))).toBe(true);
    expect(host.executeAction).not.toHaveBeenCalled();
  });

  it('keeps healthy connection management usable while only the binding Resource fails', async () => {
    // The two Resources are separate daemon capabilities. A binding read that
    // fails must not hide connection management, provider setup, or the
    // connection rows the user needs to repair the Account.
    const connection = connectionFixture();
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
      readBindingsResource: async () => {
        throw Object.assign(new Error('binding read failed'), { code: 'unavailable' });
      },
    });

    renderer = await renderChannelsSurface(host.hostApi);
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-settings-content').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-binding-create')).toHaveLength(0);
    expect(findByTestId(renderer, 'channels-connections-list').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-connection-connection-1').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-connections-add').length).toBeGreaterThan(0);
  });

  it('uses the management Resource row and its revision for the canonical update action', async () => {
    const connection = connectionFixture();
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
      executeAction: async (actionId, payload) => {
        expect(actionId).toBe('connection/update-v1');
        expect(payload).toEqual({
          connectionId: connection.connectionId,
          expectedRevision: connection.revision,
          enabled: false,
        });
        return {
          kind: 'updated',
          connectionId: connection.connectionId,
          revision: 5,
          authorityEpoch: 2,
        };
      },
    });
    const brands = createChannelsBrandPresentationHost({
      [connection.providerPluginId]: 'Telegram Business',
    });

    renderer = await renderChannelsSurface(host.hostApi, undefined, brands.presentationHost);

    expect(host.watchResource).toHaveBeenCalledWith(
      CHANNELS_CONNECTIONS_RESOURCE,
      expect.any(Function),
      expect.any(Object),
    );
    expect(host.readResource).toHaveBeenCalledWith(
      CHANNELS_CONNECTIONS_RESOURCE,
      expect.any(Object),
    );
    const connectionRow = findPressableByTestId(renderer, 'channels-connection-connection-1');
    expect(connectionRow.props.accessibilityLabel).toContain('Telegram Business');
    expect(connectionRow.props.accessibilityLabel).not.toContain(connection.providerPluginId);
    expect(connectionRow.props.accessibilityLabel).not.toContain(connection.selectedMachineId);
    expect(connectionRow.props.accessibilityLabel).not.toContain(connection.selectedTransport);
    expect(findByTestId(renderer, 'channels-provider-monogram-connection-1')).toHaveLength(0);
    expect(findByTestId(renderer, 'channels-provider-brand-connection-1').some(
      (instance) => instance.props.accessible === false && instance.props.accessibilityLabel === undefined,
    )).toBe(true);
    // A settings connection is a catalog record: its mark takes the catalog row's identity size.
    expect(brands.renderBrandMark).toHaveBeenCalledWith(expect.objectContaining({
      pluginId: connection.providerPluginId,
      pixelSize: 28,
      showName: false,
      externallyLabelled: true,
      testID: 'channels-provider-brand-connection-1',
    }));

    await act(async () => {
      connectionRow.props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-connection-connection-1').length).toBeGreaterThan(0);
    expect(findPressableByTestId(renderer, 'channels-connection-connection-1').props.accessibilityExpanded).toBe(true);
    expect(findByTestId(renderer, 'channels-connection-detail').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-connection-back')).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(connection.providerPluginId);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-enabled').props.onPress();
    });
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(host.executeAction.mock.calls.map(([actionId]) => actionId)).not.toContain(
      'connection/set-enabled-v1',
    );
    expect(host.readResource.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(findByTestId(renderer, 'channels-save-outcome').some(
      (instance) => instance.props?.accessibilityLiveRegion === 'polite',
    )).toBe(true);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-connection-detail')).toHaveLength(0);
    expect(findPressableByTestId(renderer, 'channels-connection-connection-1').props.accessibilityExpanded).toBe(false);
  });

  it('places an early selected connection form immediately after its row in a full list', async () => {
    const connections = connectionFixtures(32);
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent(connections),
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();

    const testIds = renderedTestIds(renderer);
    const selectedRow = testIds.indexOf('channels-connection-connection-1');
    const detail = testIds.indexOf('channels-connection-detail');
    const firstFormControl = testIds.indexOf('channels-connection-enabled');
    const nextRow = testIds.indexOf('channels-connection-connection-2');
    expect(selectedRow).toBeGreaterThanOrEqual(0);
    expect(detail).toBeGreaterThan(selectedRow);
    expect(firstFormControl).toBeGreaterThan(detail);
    expect(firstFormControl).toBeLessThan(nextRow);
    expect(findPressableByTestId(renderer, 'channels-connection-connection-1').props.accessibilityExpanded).toBe(true);
    expect(findByTestId(renderer, 'channels-connection-back')).toHaveLength(0);
    const detailHasListItemAncestor = findByTestId(renderer, 'channels-connection-detail').some((detailInstance) => {
      let ancestor = detailInstance.parent;
      while (ancestor !== null) {
        if (ancestor.props?.role === 'listitem') return true;
        ancestor = ancestor.parent;
      }
      return false;
    });
    // The detail follows its row as a region of the list, never as another list item: its own sections hold
    // list items, and a list item inside a list item is invalid markup.
    expect(detailHasListItemAncestor).toBe(false);
  });

  it('sorts current attention before user-facing labels rather than Resource collection order', async () => {
    let connections = [
      connectionFixture({
        connectionId: 'connection-zulu',
        integrationPrincipalLabel: 'Zulu',
      }),
      connectionFixture({
        connectionId: 'connection-alpha',
        integrationPrincipalLabel: 'Alpha',
      }),
      connectionFixture({
        connectionId: 'connection-live-zinnia',
        integrationPrincipalLabel: 'Zinnia',
        attention: { bestEffortBeforeDurableAdmission: true },
      }),
      connectionFixture({
        connectionId: 'connection-danger-bravo',
        integrationPrincipalLabel: 'Bravo',
        attention: {
          outwardDelivery: { retryDue: false, notDelivered: false, partial: true, outcomeUnknown: false },
          historyGap: {
            reportedAt: 1_700_000_000_000,
            reason: 'applicationAdmissionLost',
          },
        },
      }),
      connectionFixture({
        connectionId: 'connection-warning-charlie',
        integrationPrincipalLabel: 'Charlie',
        attention: { pollFailure: {
          phase: 'blocked', attemptCount: 5, retryNotBeforeMs: null,
          evidence: { kind: 'provider', reason: 'credentialInvalid' },
        } },
      }),
    ];
    let digestCharacter = 'c';
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent(connections, digestCharacter),
    });
    renderer = await renderChannelsSurface(host.hostApi);

    const rowOrder = [...new Set(renderedTestIds(renderer).filter(
      (testID) => testID.startsWith('channels-connection-') && !testID.startsWith('channels-connection-status-')
        && !testID.startsWith('channels-connection-line-'),
    ))];
    expect(rowOrder).toEqual([
      'channels-connection-connection-danger-bravo',
      'channels-connection-connection-warning-charlie',
      'channels-connection-connection-alpha',
      'channels-connection-connection-live-zinnia',
      'channels-connection-connection-zulu',
    ]);

    connections = [
      connectionFixture({
        connectionId: 'connection-zulu',
        integrationPrincipalLabel: 'Zulu',
      }),
      connectionFixture({
        connectionId: 'connection-alpha',
        integrationPrincipalLabel: 'Alpha',
        attention: {
          outwardDelivery: { retryDue: false, notDelivered: false, partial: true, outcomeUnknown: false },
          historyGap: {
            reportedAt: 1_700_000_000_000,
            reason: 'applicationAdmissionLost',
          },
        },
      }),
      connectionFixture({
        connectionId: 'connection-live-zinnia',
        integrationPrincipalLabel: 'Zinnia',
        attention: { bestEffortBeforeDurableAdmission: true },
      }),
      connectionFixture({
        connectionId: 'connection-danger-bravo',
        integrationPrincipalLabel: 'Bravo',
      }),
      connectionFixture({
        connectionId: 'connection-warning-charlie',
        integrationPrincipalLabel: 'Charlie',
        attention: { pollFailure: {
          phase: 'blocked', attemptCount: 5, retryNotBeforeMs: null,
          evidence: { kind: 'provider', reason: 'credentialInvalid' },
        } },
      }),
    ];
    digestCharacter = 'd';
    await act(async () => {
      host.invalidateResource(resourceDigest(digestCharacter));
    });
    await flushHookEffects();

    await waitForChannelsSurface(host, () => {
      const refreshedRowOrder = [...new Set(renderedTestIds(renderer!).filter(
        (testID) => testID.startsWith('channels-connection-') && !testID.startsWith('channels-connection-status-')
          && !testID.startsWith('channels-connection-line-'),
      ))];
      expect(refreshedRowOrder).toEqual([
        'channels-connection-connection-alpha',
        'channels-connection-connection-warning-charlie',
        'channels-connection-connection-danger-bravo',
        'channels-connection-connection-live-zinnia',
        'channels-connection-connection-zulu',
      ]);
    });
  });

  it('unlocks an unknown update only after a requested fresh reread, even when its digest is unchanged', async () => {
    const connection = connectionFixture();
    let deferReconciliationRead = false;
    let resolveReconciliationRead: ((content: ReturnType<typeof connectionResourceContent>) => void) | undefined;
    const host = createChannelsHostApi({
      readResource: async () => {
        if (deferReconciliationRead) {
          deferReconciliationRead = false;
          return new Promise<ReturnType<typeof connectionResourceContent>>((resolve) => {
            resolveReconciliationRead = resolve;
          });
        }
        return connectionResourceContent([connection]);
      },
      executeAction: async () => {
        return createPluginSurfaceHostApiError('timeout');
      },
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(findByTestId(renderer, 'channels-save-outcome-unknown').length).toBeGreaterThan(0);
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    expect(host.executeAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-connection-detail')).toHaveLength(0);
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-save-outcome-unknown').length).toBeGreaterThan(0);
    expect(findPressableByTestId(renderer, 'channels-connection-save').props.disabled).toBe(true);

    const readsBeforeExplicitRefresh = host.readResource.mock.calls.length;
    deferReconciliationRead = true;
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-save-outcome-unknown-reconcile').props.onPress();
    });
    await flushHookEffects();

    expect(host.readResource.mock.calls.length).toBeGreaterThan(readsBeforeExplicitRefresh);
    expect(resolveReconciliationRead).toBeDefined();
    expect(findByTestId(renderer, 'channels-save-outcome-unknown').length).toBeGreaterThan(0);
    expect(findPressableByTestId(renderer, 'channels-connection-save').props.disabled).toBe(true);
    await act(async () => {
      resolveReconciliationRead?.(connectionResourceContent([connection]));
    });
    await flushHookEffects();

    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-save-outcome-unknown')).toHaveLength(0);
      expect(findPressableByTestId(renderer!, 'channels-connection-save').props.disabled).toBe(false);
    });
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    expect(host.executeAction).toHaveBeenCalledTimes(2);
  });

  it('arms one unknown-outcome reconciliation press from a stale Resource snapshot', async () => {
    const connection = connectionFixture();
    let failRefresh = false;
    let deferReconciliationRead = false;
    let resolveReconciliationRead: ((content: ReturnType<typeof connectionResourceContent>) => void) | undefined;
    const host = createChannelsHostApi({
      readResource: async () => {
        if (failRefresh) {
          throw Object.assign(new Error('stale diagnostic should not reach the surface'), {
            code: 'plugin_resource_unavailable',
          });
        }
        if (deferReconciliationRead) {
          deferReconciliationRead = false;
          return new Promise<ReturnType<typeof connectionResourceContent>>((resolve) => {
            resolveReconciliationRead = resolve;
          });
        }
        return connectionResourceContent([connection]);
      },
      executeAction: async () => {
        return createPluginSurfaceHostApiError('timeout');
      },
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    failRefresh = true;
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-detail-resource-refresh').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-resource-stale').length).toBeGreaterThan(0);

    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-save-outcome-unknown').length).toBeGreaterThan(0);

    failRefresh = false;
    deferReconciliationRead = true;
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-save-outcome-unknown-reconcile').props.onPress();
    });
    await flushHookEffects();
    expect(resolveReconciliationRead).toBeDefined();
    expect(findByTestId(renderer, 'channels-save-outcome-unknown').length).toBeGreaterThan(0);
    expect(findPressableByTestId(renderer, 'channels-connection-save').props.disabled).toBe(true);
    await act(async () => {
      resolveReconciliationRead?.(connectionResourceContent([connection]));
    });
    await flushHookEffects();

    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-save-outcome-unknown')).toHaveLength(0);
      expect(findPressableByTestId(renderer!, 'channels-connection-save').props.disabled).toBe(false);
    });
  });

  it('keeps an unknown update locked across a live revision until the user requests a reread', async () => {
    let connection = connectionFixture();
    let digestCharacter = 'c';
    let deferReconciliationRead = false;
    let resolveReconciliationRead: ((content: ReturnType<typeof connectionResourceContent>) => void) | undefined;
    const host = createChannelsHostApi({
      readResource: async () => {
        if (deferReconciliationRead) {
          deferReconciliationRead = false;
          return new Promise<ReturnType<typeof connectionResourceContent>>((resolve) => {
            resolveReconciliationRead = resolve;
          });
        }
        return connectionResourceContent([connection], digestCharacter);
      },
      executeAction: async () => {
        return createPluginSurfaceHostApiError('timeout');
      },
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-save-outcome-unknown').length).toBeGreaterThan(0);

    connection = connectionFixture({
      revision: 5,
      enabled: false,
    });
    digestCharacter = 'd';
    await act(async () => {
      host.invalidateResource(resourceDigest(digestCharacter));
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-save-outcome-unknown').length).toBeGreaterThan(0);
    expect(findPressableByTestId(renderer, 'channels-connection-save').props.disabled).toBe(true);
    await waitForChannelsSurface(host, () => {
      expect(findPressableByTestId(renderer!, 'channels-connection-enabled').props.checked).toBe(false);
    });

    deferReconciliationRead = true;
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-save-outcome-unknown-reconcile').props.onPress();
    });
    await flushHookEffects();
    expect(resolveReconciliationRead).toBeDefined();
    await act(async () => {
      resolveReconciliationRead?.(connectionResourceContent([connection], digestCharacter));
    });
    await flushHookEffects();

    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-save-outcome-unknown')).toHaveLength(0);
    });
  });

  it('preserves a connection policy draft when its row collapses and reopens', async () => {
    const connection = connectionFixture();
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-enabled').props.onPress();
    });

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();

    expect(findPressableByTestId(renderer, 'channels-connection-enabled').props.checked).toBe(false);
  });

  it('preserves an unsaved connection draft and blocks it from overwriting a newer revision', async () => {
    let connection = connectionFixture();
    let digestCharacter = 'c';
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection], digestCharacter),
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-enabled').props.onPress();
    });

    connection = connectionFixture({
      revision: 5,
    });
    digestCharacter = 'd';
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-detail-resource-refresh').props.onPress();
    });
    await flushHookEffects();

    expect(findPressableByTestId(renderer, 'channels-connection-enabled').props.checked).toBe(false);
    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-connection-source-changed').length).toBeGreaterThan(0);
      expect(findPressableByTestId(renderer!, 'channels-connection-save').props.disabled).toBe(true);
    });
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    expect(host.executeAction).not.toHaveBeenCalled();
  });

  it('waits for the queued unknown-outcome reread when one Resource refresh is already pending', async () => {
    const connection = connectionFixture();
    let holdReads = false;
    const deferredReads: Array<(content: ReturnType<typeof connectionResourceContent>) => void> = [];
    const host = createChannelsHostApi({
      readResource: async () => {
        if (!holdReads) return connectionResourceContent([connection]);
        return new Promise<ReturnType<typeof connectionResourceContent>>((resolve) => {
          deferredReads.push(resolve);
        });
      },
      executeAction: async () => {
        return createPluginSurfaceHostApiError('timeout');
      },
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    holdReads = true;
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-detail-resource-refresh').props.onPress();
    });
    await flushHookEffects();
    expect(deferredReads).toHaveLength(1);

    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-save').props.onPress();
    });
    await flushHookEffects();
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-save-outcome-unknown-reconcile').props.onPress();
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-save-outcome-unknown').length).toBeGreaterThan(0);
    const resolvePreexistingRead = deferredReads.shift();
    if (!resolvePreexistingRead) throw new Error('Expected the preexisting Resource refresh.');
    await act(async () => {
      resolvePreexistingRead(connectionResourceContent([connection]));
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-save-outcome-unknown').length).toBeGreaterThan(0);
    await vi.waitFor(async () => {
      await flushHookEffects();
      expect(deferredReads).toHaveLength(1);
    });
    const resolveRequestedRead = deferredReads.shift();
    if (!resolveRequestedRead) throw new Error('Expected the requested Resource reread.');
    await act(async () => {
      resolveRequestedRead(connectionResourceContent([connection]));
    });
    await flushHookEffects();

    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-save-outcome-unknown')).toHaveLength(0);
    });
  });

  it('retains a last-known-good list and offers a refresh after a Resource refresh error', async () => {
    const connection = connectionFixture();
    let failRefresh = false;
    const host = createChannelsHostApi({
      readResource: async () => {
        if (failRefresh) {
          throw Object.assign(new Error('The Account resource is temporarily unavailable.'), {
            code: 'plugin_resource_unavailable',
          });
        }
        return connectionResourceContent([connection]);
      },
    });

    renderer = await renderChannelsSurface(host.hostApi);
    failRefresh = true;

    await act(async () => {
      host.invalidateResource(resourceDigest('e'));
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-connection-connection-1').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-resource-stale').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-resource-stale-action').length).toBeGreaterThan(0);

    failRefresh = false;
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-resource-stale-action').props.onPress();
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-resource-stale')).toHaveLength(0);
  });

  it('does not disclose Resource error diagnostics in stale or unavailable states', async () => {
    const diagnostic = 'secret: account-token=shh; machine-id=machine-sensitive';
    const connection = connectionFixture();
    let failRefresh = false;
    const staleHost = createChannelsHostApi({
      readResource: async () => {
        if (failRefresh) {
          throw Object.assign(new Error(diagnostic), { code: 'plugin_resource_unavailable' });
        }
        return connectionResourceContent([connection]);
      },
    });
    renderer = await renderChannelsSurface(staleHost.hostApi);
    failRefresh = true;
    await act(async () => {
      staleHost.invalidateResource(resourceDigest('e'));
    });
    await flushHookEffects();

    const staleOutput = JSON.stringify(renderer.toJSON());
    expect(staleOutput).toContain('Showing last known connection details');
    expect(staleOutput).not.toContain(diagnostic);

    act(() => renderer?.unmount());
    renderer = null;
    const unavailableHost = createChannelsHostApi({
      readResource: async () => {
        throw Object.assign(new Error(diagnostic), { code: 'plugin_resource_unavailable' });
      },
    });
    renderer = await renderChannelsSurface(unavailableHost.hostApi);

    const unavailableOutput = JSON.stringify(renderer.toJSON());
    expect(unavailableOutput).toContain('Refresh to try reading the current Account connection policy again.');
    expect(unavailableOutput).not.toContain(diagnostic);
  });

  it('keeps an empty Resource snapshot visible with its freshness notice after a refresh error', async () => {
    const data = createOfflineChannelsDataClient({ rows: [] });
    let failRefresh = false;
    const host = createChannelsHostApi({
      readResource: async () => {
        if (failRefresh) {
          throw Object.assign(new Error('The Account resource is temporarily unavailable.'), {
            code: 'plugin_resource_unavailable',
          });
        }
        return connectionResourceContent([]);
      },
    });
    renderer = await renderChannelsSurface(host.hostApi, undefined, undefined, data.client);
    const attentionReads = () => data.query.mock.calls.filter(([request]) => request.index === CHANNEL_STATE_INDEX_ID.byAttention);

    expect(findByTestId(renderer, 'channels-connections-empty').length).toBeGreaterThan(0);
    expect(attentionReads()).toHaveLength(0);
    failRefresh = true;
    await act(async () => {
      host.invalidateResource(resourceDigest('e'));
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-connections-empty').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-resource-stale').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-resource-stale-action').length).toBeGreaterThan(0);
    expect(attentionReads()).toHaveLength(1);
  });

  it('opens only the exact admitted Channels setup Action through the host-owned input selector', async () => {
    const targetedContributions = channelsProviderTargetedContributions();
    const betaSetupOperation = targetedContributions.points[0]!
      .protocols[0]!
      .contributions[1]!
      .operations[0]!;
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'selectActionInput', 'watchContext', 'watchResource'],
      readResource: async () => connectionResourceContent([]),
      selectActionInput: async (request) => {
        // This must remain the exact mounted object, including beta's committed
        // contributor generation, even though alpha shares its local Action ID.
        if (!('operation' in request)) {
          throw new Error('Expected a targeted operation selection request.');
        }
        expect(request.operation).toEqual(betaSetupOperation);
        return { kind: 'cancelled' };
      },
    });
    const brands = createChannelsBrandPresentationHost({
      'example.channel.alpha': 'Alpha Channels',
      'example.channel.beta': 'Beta Channels',
    });

    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture({
        targetedContributions,
      }),
      brands.presentationHost,
    );

    const betaPicker = findPressableByTestId(
      renderer,
      'channels-provider-setup-example.channel.beta-provider',
    );
    expect(betaPicker.props.accessibilityLabel).toBe('Connect Beta Channels');
    expect(findByTestId(renderer, 'channels-provider-setup-brand-example.channel.beta-provider').some(
      (instance) => instance.props.accessible === false && instance.props.accessibilityLabel === undefined,
    )).toBe(true);

    await act(async () => {
      await betaPicker.props.onPress();
    });
    await flushHookEffects();

    expect(host.selectActionInput).toHaveBeenCalledWith(
      { operation: betaSetupOperation },
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(host.executeAction).not.toHaveBeenCalled();
    for (const state of ['stale', 'invalid', 'unavailable']) {
      expect(findByTestId(renderer, `channels-provider-setup-selection-${state}`)).toHaveLength(0);
    }
  });

  it.each([false, true])('prepares a submitted provider and presents its known failure (%s)', async (fails) => {
    const targetedContributions = channelsProviderTargetedContributions();
    const betaSetupOperation = targetedContributions.points[0]!
      .protocols[0]!
      .contributions[1]!
      .operations[0]!;
    const selection = {
      target: {
        pluginId: targetedContributions.target.pluginId,
        sourceCustody: targetedContributions.target.sourceCustody,
      },
      point: betaSetupOperation.point,
      contributor: {
        pluginId: betaSetupOperation.contributor.pluginId,
        contributionId: betaSetupOperation.contributor.contributionId,
        sourceCustody: betaSetupOperation.contributor.sourceCustody,
      },
    };
    const providerSetupInput = { authorizationCode: 'opaque-provider-input' };
    let preparedPayload: unknown;
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'selectActionInput', 'watchContext', 'watchResource'],
      readResource: async () => connectionResourceContent([]),
      selectActionInput: async (request) => {
        if (!('operation' in request)) {
          throw new Error('Expected a targeted operation selection request.');
        }
        expect(request.operation).toEqual(betaSetupOperation);
        return {
          kind: 'submitted',
          action: betaSetupOperation.action,
          input: providerSetupInput,
          selection,
          connectedAccount: { kind: 'none' },
          presentation: { connectedAccountLabel: null, machineDisplayName: 'Development Mac' },
        };
      },
      executeAction: async (actionId, payload) => {
        expect(actionId).toBe('connection/prepare-v1');
        preparedPayload = payload;
        if (fails) return createPluginSurfaceHostApiError('unavailable', ['integration_account_needs_reauth'], 'Reconnect the integration account before continuing.');
        return { kind: 'ready' };
      },
    });

    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture({
        targetedContributions,
      }),
    );

    await act(async () => {
      await findPressableByTestId(
        renderer!,
        'channels-provider-setup-example.channel.beta-provider',
      ).props.onPress();
    });
    await flushHookEffects();

    expect(host.selectActionInput).toHaveBeenCalledWith(
      { operation: betaSetupOperation },
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(preparedPayload).toEqual({
      providerSelection: selection,
      providerSetupInput,
      credentialRef: null,
    });
    if (!isRecord(preparedPayload)) {
      throw new Error('Expected the management prepare input to be an object.');
    }
    expect(preparedPayload.providerSelection).toEqual(selection);
    expect(preparedPayload.providerSetupInput).toEqual(providerSetupInput);
    expect(preparedPayload).not.toHaveProperty('action');
    expect(preparedPayload).not.toHaveProperty('localId');
    expect(preparedPayload).not.toHaveProperty('providerSetupAction');
    if (fails) {
      const feedback = findByTestId(renderer!, 'channels-provider-setup-preparation-unavailable');
      expect(feedback.some(instance => instance.props.description === 'Reconnect the integration account before continuing.')).toBe(true);
    }
  });

  it('unlocks an ambiguous provider preparation only after an explicit fresh Resource reread', async () => {
    const targetedContributions = channelsProviderTargetedContributions();
    const betaSetupOperation = targetedContributions.points[0]!
      .protocols[0]!
      .contributions[1]!
      .operations[0]!;
    const selection = {
      target: {
        pluginId: targetedContributions.target.pluginId,
        sourceCustody: targetedContributions.target.sourceCustody,
      },
      point: betaSetupOperation.point,
      contributor: {
        pluginId: betaSetupOperation.contributor.pluginId,
        contributionId: betaSetupOperation.contributor.contributionId,
        sourceCustody: betaSetupOperation.contributor.sourceCustody,
      },
    };
    let deferReconciliationRead = false;
    let resolveReconciliationRead: ((content: ReturnType<typeof connectionResourceContent>) => void) | undefined;
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'selectActionInput', 'watchContext', 'watchResource'],
      readResource: async () => {
        if (deferReconciliationRead) {
          deferReconciliationRead = false;
          return new Promise<ReturnType<typeof connectionResourceContent>>((resolve) => {
            resolveReconciliationRead = resolve;
          });
        }
        return connectionResourceContent([]);
      },
      selectActionInput: async () => ({
        kind: 'submitted',
        action: betaSetupOperation.action,
        input: { authorizationCode: 'opaque-provider-input' },
        selection,
        connectedAccount: { kind: 'none' },
        presentation: { connectedAccountLabel: null, machineDisplayName: 'Development Mac' },
      }),
      executeAction: async () => {
        return createPluginSurfaceHostApiError('timeout');
      },
    });

    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture({ targetedContributions }),
    );
    await act(async () => {
      await findPressableByTestId(
        renderer!,
        'channels-provider-setup-example.channel.beta-provider',
      ).props.onPress();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(findPressableByTestId(
      renderer,
      'channels-provider-setup-example.channel.beta-provider',
    ).props.disabled).toBe(true);

    deferReconciliationRead = true;
    const reconcile = findPressableByTestId(
      renderer,
      'channels-provider-setup-outcome-unknown-reconcile',
    );
    await act(async () => {
      reconcile.props.onPress();
    });
    await flushHookEffects();

    expect(resolveReconciliationRead).toBeDefined();
    await act(async () => {
      resolveReconciliationRead?.(connectionResourceContent([], 'd'));
    });
    await flushHookEffects();

    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-provider-setup-outcome-unknown')).toHaveLength(0);
    });
    expect(findPressableByTestId(
      renderer,
      'channels-provider-setup-example.channel.beta-provider',
    ).props.disabled).toBe(false);
    await act(async () => {
      await findPressableByTestId(
        renderer!,
        'channels-provider-setup-example.channel.beta-provider',
      ).props.onPress();
    });
    expect(host.executeAction).toHaveBeenCalledTimes(2);
  });

  it('creates a non-durable connection only after preparation, using the exact selected transport and host selection', async () => {
    const targetedContributions = channelsProviderTargetedContributions();
    const betaSetupOperation = targetedContributions.points[0]!
      .protocols[0]!
      .contributions[1]!
      .operations[0]!;
    const selection = {
      target: {
        pluginId: targetedContributions.target.pluginId,
        sourceCustody: targetedContributions.target.sourceCustody,
      },
      point: betaSetupOperation.point,
      contributor: {
        pluginId: betaSetupOperation.contributor.pluginId,
        contributionId: betaSetupOperation.contributor.contributionId,
        sourceCustody: betaSetupOperation.contributor.sourceCustody,
      },
    };
    const providerSetupInput = { authorizationCode: 'opaque-provider-input' };
    const credentialRef = {
      service: { pluginId: 'example.channel.beta', localId: 'account-service' },
      accountId: 'account-primary',
    };
    let connections: readonly ConnectionResourceRow[] = [];
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'selectActionInput', 'watchContext', 'watchResource'],
      readResource: async () => connectionResourceContent(connections, connections.length === 0 ? 'c' : 'd'),
      selectActionInput: async () => ({
        kind: 'submitted',
        action: betaSetupOperation.action,
        input: providerSetupInput,
        selection,
        connectedAccount: {
          kind: 'selected',
          fieldPath: '/credential',
          ref: credentialRef,
        },
        presentation: { connectedAccountLabel: 'Work account', machineDisplayName: 'Development Mac' },
      }),
      executeAction: async (actionId, payload) => {
        if (actionId === CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPrepare) {
          expect(payload).toEqual({
            providerSelection: selection,
            providerSetupInput,
            credentialRef,
          });
          return {
            kind: 'ready',
            supportedTransports: ['checkpointedPull', 'socket'],
            recommendedTransport: 'socket',
            overlapSafety: 'safe',
            replayContinuity: 'none',
            outboundTextLimit: { maximum: 4_000, unit: 'unicodeCodePoints' },
            destinationLabel: 'Beta relay',
          };
        }
        expect(actionId).toBe(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionCreate);
        expect(payload).toEqual({
          providerSelection: selection,
          providerSetupInput,
          credentialRef,
          selectedTransport: 'checkpointedPull',
        });
        if (!isRecord(payload)) throw new Error('Expected a connection-create input object.');
        expect(payload.providerSelection).toEqual(selection);
        expect(payload.providerSetupInput).toEqual(providerSetupInput);
        expect(payload.credentialRef).toEqual(credentialRef);
        expect(payload).not.toHaveProperty('action');
        expect(payload).not.toHaveProperty('providerSetupAction');
        connections = [connectionFixture({
          connectionId: 'connection-created',
          revision: 1,
          authorityEpoch: 1,
          integrationPrincipalLabel: 'Beta relay',
        })];
        return { kind: 'created', connectionId: 'connection-created' };
      },
    });

    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture({ targetedContributions }),
    );

    await act(async () => {
      await findPressableByTestId(
        renderer!,
        'channels-provider-setup-example.channel.beta-provider',
      ).props.onPress();
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-provider-setup-connection-form')).not.toHaveLength(0);
    expect(findByTestId(renderer, 'channels-provider-setup-transport-durablePush')).toHaveLength(0);
    const transportFieldId = 'channels-provider-setup-transport';
    const transportOptionId = actionInputOptionValueKey('checkpointedPull');
    await act(async () => {
      findFieldMenu(renderer!, transportFieldId).props.onOpenChange(true);
    });
    const transportMenu = findFieldMenu(renderer, transportFieldId);
    expect(transportMenu.props.items).toContainEqual(expect.objectContaining({ id: transportOptionId, disabled: false }));
    await act(async () => {
      transportMenu.props.onSelect(transportOptionId);
    });
    expect(findFieldMenu(renderer, transportFieldId).props.radioGroups[0].selectedId).toBe(transportOptionId);
    const readsBeforeCreate = host.readResource.mock.calls.length;
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-provider-setup-create').props.onPress();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(2);
    expect(host.readResource.mock.calls.length).toBeGreaterThan(readsBeforeCreate);
    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-connection-connection-created')).not.toHaveLength(0);
      expect(findByTestId(renderer!, 'channels-connection-detail')).not.toHaveLength(0);
    });
  });

  it('locks an ambiguous connection creation until an explicit fresh Resource reread completes', async () => {
    const targetedContributions = channelsProviderTargetedContributions();
    const betaSetupOperation = targetedContributions.points[0]!
      .protocols[0]!
      .contributions[1]!
      .operations[0]!;
    const selection = {
      target: {
        pluginId: targetedContributions.target.pluginId,
        sourceCustody: targetedContributions.target.sourceCustody,
      },
      point: betaSetupOperation.point,
      contributor: {
        pluginId: betaSetupOperation.contributor.pluginId,
        contributionId: betaSetupOperation.contributor.contributionId,
        sourceCustody: betaSetupOperation.contributor.sourceCustody,
      },
    };
    let deferReconciliationRead = false;
    let resolveReconciliationRead: ((content: ReturnType<typeof connectionResourceContent>) => void) | undefined;
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'selectActionInput', 'watchContext', 'watchResource'],
      readResource: async () => {
        if (deferReconciliationRead) {
          deferReconciliationRead = false;
          return new Promise<ReturnType<typeof connectionResourceContent>>((resolve) => {
            resolveReconciliationRead = resolve;
          });
        }
        return connectionResourceContent([]);
      },
      selectActionInput: async () => ({
        kind: 'submitted',
        action: betaSetupOperation.action,
        input: { authorizationCode: 'opaque-provider-input' },
        selection,
        connectedAccount: { kind: 'none' },
        presentation: { connectedAccountLabel: null, machineDisplayName: 'Development Mac' },
      }),
      executeAction: async (actionId) => {
        if (actionId === CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPrepare) {
          return {
            kind: 'ready',
            supportedTransports: ['checkpointedPull'],
            recommendedTransport: 'checkpointedPull',
            overlapSafety: 'safe',
            replayContinuity: 'none',
            outboundTextLimit: { maximum: 4_000, unit: 'unicodeCodePoints' },
          };
        }
        expect(actionId).toBe(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionCreate);
        return createPluginSurfaceHostApiError('timeout');
      },
    });

    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture({ targetedContributions }),
    );
    await act(async () => {
      await findPressableByTestId(
        renderer!,
        'channels-provider-setup-example.channel.beta-provider',
      ).props.onPress();
    });
    await flushHookEffects();

    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-provider-setup-create').props.onPress();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(2);
    expect(findPressableByTestId(renderer, 'channels-provider-setup-create').props.disabled).toBe(true);
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-provider-setup-create').props.onPress();
    });
    expect(host.executeAction).toHaveBeenCalledTimes(2);

    deferReconciliationRead = true;
    const reconcile = findPressableByTestId(
      renderer,
      'channels-provider-setup-creation-outcome-unknown-reconcile',
    );
    await act(async () => {
      reconcile.props.onPress();
    });
    await flushHookEffects();

    expect(resolveReconciliationRead).toBeDefined();
    await act(async () => {
      resolveReconciliationRead?.(connectionResourceContent([], 'd'));
    });
    await flushHookEffects();

    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-provider-setup-creation-outcome-unknown')).toHaveLength(0);
    });
    expect(findByTestId(renderer, 'channels-provider-setup-connection-form')).toHaveLength(0);
  });

  it('passes the host-selected Connected Account unchanged into provider preparation', async () => {
    const targetedContributions = channelsProviderTargetedContributions();
    const betaSetupOperation = targetedContributions.points[0]!
      .protocols[0]!
      .contributions[1]!
      .operations[0]!;
    const selection = {
      target: {
        pluginId: targetedContributions.target.pluginId,
        sourceCustody: targetedContributions.target.sourceCustody,
      },
      point: betaSetupOperation.point,
      contributor: {
        pluginId: betaSetupOperation.contributor.pluginId,
        contributionId: betaSetupOperation.contributor.contributionId,
        sourceCustody: betaSetupOperation.contributor.sourceCustody,
      },
    };
    const credentialRef = {
      service: { pluginId: 'example.channel.beta', localId: 'account-service' },
      accountId: 'account-primary',
    };
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'selectActionInput', 'watchContext', 'watchResource'],
      readResource: async () => connectionResourceContent([]),
      selectActionInput: async () => ({
        kind: 'submitted',
        action: betaSetupOperation.action,
        input: { authorizationCode: 'opaque-provider-input' },
        selection,
        connectedAccount: {
          kind: 'selected',
          fieldPath: '/credential',
          ref: credentialRef,
        },
        presentation: { connectedAccountLabel: 'Work account', machineDisplayName: 'Development Mac' },
      }),
    });

    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture({
        targetedContributions,
      }),
    );

    await act(async () => {
      await findPressableByTestId(
        renderer!,
        'channels-provider-setup-example.channel.beta-provider',
      ).props.onPress();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledWith(
      'connection/prepare-v1',
      {
        providerSelection: selection,
        providerSetupInput: { authorizationCode: 'opaque-provider-input' },
        credentialRef,
      },
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        selectedActionInput: {
          operation: betaSetupOperation,
          result: expect.objectContaining({
            connectedAccount: { kind: 'selected', fieldPath: '/credential', ref: credentialRef },
            input: { authorizationCode: 'opaque-provider-input' },
            selection,
          }),
        },
      }),
    );
    const preparedPayload = host.executeAction.mock.calls[0]?.[1];
    if (!isRecord(preparedPayload)) {
      throw new Error('Expected the management prepare input to be an object.');
    }
    expect(preparedPayload.credentialRef).toEqual(credentialRef);
  });

  it('renders core preparation remediation without creating a connection', async () => {
    const targetedContributions = channelsProviderTargetedContributions();
    const betaSetupOperation = targetedContributions.points[0]!
      .protocols[0]!
      .contributions[1]!
      .operations[0]!;
    const selection = {
      target: {
        pluginId: targetedContributions.target.pluginId,
        sourceCustody: targetedContributions.target.sourceCustody,
      },
      point: betaSetupOperation.point,
      contributor: {
        pluginId: betaSetupOperation.contributor.pluginId,
        contributionId: betaSetupOperation.contributor.contributionId,
        sourceCustody: betaSetupOperation.contributor.sourceCustody,
      },
    };
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'selectActionInput', 'watchContext', 'watchResource'],
      readResource: async () => connectionResourceContent([]),
      selectActionInput: async () => ({
        kind: 'submitted',
        action: betaSetupOperation.action,
        input: { authorizationCode: 'opaque-provider-input' },
        selection,
        connectedAccount: { kind: 'none' },
        presentation: { connectedAccountLabel: null, machineDisplayName: 'Development Mac' },
      }),
      executeAction: async (actionId) => {
        expect(actionId).toBe('connection/prepare-v1');
        // The canonical remediation result is a closed `{ kind }` object: the
        // provider's private conflict is deliberately not disclosed to this
        // surface. An extra field here is rejected by the same schema the
        // daemon parses, which settles as `preparationUnavailable` instead and
        // silently stops exercising the remediation path at all.
        return { kind: 'requiresRemediation' };
      },
    });

    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture({
        targetedContributions,
      }),
    );

    await act(async () => {
      await findPressableByTestId(
        renderer!,
        'channels-provider-setup-example.channel.beta-provider',
      ).props.onPress();
    });
    await flushHookEffects();

    const remediation = findByTestId(renderer, 'channels-provider-setup-remediation');
    expect(remediation.some((instance) => (
      instance.props?.role === 'alert' && instance.props?.accessibilityLiveRegion === 'assertive'
    ))).toBe(true);
    expect(JSON.stringify(renderer.toJSON())).toContain('Finish the provider setup before creating a connection.');
    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(host.executeAction).not.toHaveBeenCalledWith('connection/create-v1', expect.anything());
  });

  it('fails closed and visibly remediates when an admitted setup handle retires before selection', async () => {
    const targetedContributions = channelsProviderTargetedContributions();
    const betaSetupOperation = targetedContributions.points[0]!
      .protocols[0]!
      .contributions[1]!
      .operations[0]!;
    const diagnostic = 'provider generation retired; never render this host diagnostic';
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'selectActionInput', 'watchContext', 'watchResource'],
      readResource: async () => connectionResourceContent([]),
      selectActionInput: async () => {
        throw new PluginError({ code: 'stale_surface', message: diagnostic,
          diagnostics: [{ code: 'action_retired', severity: 'error' }] });
      },
    });

    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture({
        targetedContributions,
      }),
    );

    await act(async () => {
      await findPressableByTestId(
        renderer!,
        'channels-provider-setup-example.channel.beta-provider',
      ).props.onPress();
    });
    await flushHookEffects();

    expect(host.selectActionInput).toHaveBeenCalledWith(
      { operation: betaSetupOperation },
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(host.executeAction).not.toHaveBeenCalled();
    expect(findByTestId(renderer, 'channels-provider-setup-selection-stale').length).toBeGreaterThan(0);
    expect(renderer!.root.findAll((instance) => (
      instance.props?.role === 'alert' && instance.props?.accessibilityLiveRegion === 'assertive'
    )).length).toBeGreaterThan(0);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(diagnostic);
  });

  it('offers the Connect sheet from the Connections header and lists only the apps not connected yet', async () => {
    const targetedContributions = channelsProviderTargetedContributions();
    const betaSetupOperation = targetedContributions.points[0]!.protocols[0]!.contributions[1]!.operations[0]!;
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'selectActionInput', 'watchContext', 'watchResource'],
      readResource: async () => connectionResourceContent([
        connectionFixture({ providerPluginId: 'example.channel.alpha', integrationPrincipalLabel: '@storefront_ops_bot' }),
      ]),
      selectActionInput: async () => ({ kind: 'cancelled' }),
    });
    const brands = createChannelsBrandPresentationHost({
      'example.channel.alpha': 'Alpha Channels',
      'example.channel.beta': 'Beta Channels',
    });
    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture({ targetedContributions }),
      brands.presentationHost,
    );

    // "Connect an app": the app not connected yet, and one row for another connection to an app in use.
    expect(findByTestId(renderer, 'channels-provider-setup-example.channel.alpha-provider')).toHaveLength(0);
    expect(findPressableByTestId(renderer, 'channels-provider-setup-example.channel.beta-provider').props.accessibilityLabel)
      .toBe('Connect Beta Channels');
    expect(findPressableByTestId(renderer, 'channels-provider-setup-another')).toBeDefined();

    // The Connections header's "+" opens the Connect sheet at its app step; Continue opens that app's setup.
    const sheetOpen = () => findByTestId(renderer!, 'channels-connect-app-sheet').some((instance) => instance.props.open === true);
    expect(sheetOpen()).toBe(false);
    await act(async () => { await findPressableByTestId(renderer!, 'channels-connections-add').props.onPress(); });
    await flushHookEffects();
    expect(sheetOpen()).toBe(true);
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connect-app-example.channel.beta-provider').props.onPress();
    });
    await act(async () => { await findPressableByTestId(renderer!, 'channels-connect-app-continue').props.onPress(); });
    await flushHookEffects();

    expect(host.selectActionInput).toHaveBeenCalledWith(
      { operation: betaSetupOperation },
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(sheetOpen()).toBe(false);
  });

  it('shows each linked Session by its own title in Settings, read without its activity', async () => {
    const connections = [connectionFixture({ integrationPrincipalLabel: 'Acme workspace' })];
    const bindings = [bindingFixture({ bindingId: 'binding-title', target: { sessionId: 'session-title', summary: 'session-support' } })];
    const reads: Array<Readonly<{ sessionId: string; includeActivity?: boolean }>> = [];
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'readSession', 'watchContext', 'watchResource'],
      readResource: async () => connectionResourceContent(connections),
      readBindingsResource: async () => bindingResourceContent(bindings),
      readSession: async (request) => {
        reads.push(request);
        return { sessionId: request.sessionId, title: 'Checkout page is slow on phones', lifecycle: 'active', runtime: 'working',
          operational: 'working', pendingPermissions: [],
          workStatus: { state: 'working', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' } };
      },
    });
    renderer = await renderChannelsSurface(host.hostApi);
    await waitForChannelsSurface(host, () => {
      expect(JSON.stringify(renderer!.toJSON())).toContain('Checkout page is slow on phones');
    });
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((request) => request.sessionId === 'session-title' && request.includeActivity === false)).toBe(true);
  });

  it('names an untitled linked Session in Settings without showing its id', async () => {
    const connections = [connectionFixture({ integrationPrincipalLabel: 'Acme workspace' })];
    const bindings = [bindingFixture({ bindingId: 'binding-untitled', target: { sessionId: 'session-untitled', summary: 'session-untitled' } })];
    const host = createChannelsHostApi({
      methods: ['executeAction', 'readResource', 'readSession', 'watchContext', 'watchResource'],
      readResource: async () => connectionResourceContent(connections),
      readBindingsResource: async () => bindingResourceContent(bindings),
      readSession: async (request) => ({ sessionId: request.sessionId, lifecycle: 'active', runtime: 'idle',
        operational: 'none', pendingPermissions: [],
        workStatus: { state: 'waiting', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Idle' } }),
    });
    renderer = await renderChannelsSurface(host.hostApi);
    await waitForChannelsSurface(host, () => {
      expect(JSON.stringify(renderer!.toJSON())).toContain('Untitled session');
    });
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('session-untitled');
  });

  it('says a connection\'s one cause after its app on line 2 and keeps only its fix at the row\'s end', async () => {
    // The Resource row carries the recovery owner's recommendation for a blocked poll: retry it. Fix opens that repair.
    const connections = [{
      ...connectionFixture({ attention: { pollFailure: { phase: 'blocked', attemptCount: 5, retryNotBeforeMs: null,
        evidence: { kind: 'provider', reason: 'credentialInvalid' } } } }),
      recommendedRecovery: {
        action: { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPollRetry },
        input: { connectionId: 'connection-1' },
        reason: 'pollBlocked',
      },
    }];
    const host = createChannelsHostApi({ readResource: async () => connectionResourceContent(connections) });
    renderer = await renderChannelsSurface(host.hostApi);
    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-connection-line-connection-1').length).toBeGreaterThan(0);
    });
    const textOf = (node: ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(textOf).join('');
    const line = textOf(findByTestId(renderer!, 'channels-connection-line-connection-1')[0]!);
    // One cause on the row's second line, the specific one; the page's chip already says where connections run.
    expect(line).toContain('Selected machine is not receiving messages');
    expect(line).not.toContain('Connection needs attention');
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('Runs on your selected machine');
    await act(async () => { await findPressableByTestId(renderer!, 'channels-connection-fix-connection-1').props.onPress(); });
    await vi.waitFor(() => {
      expect(findByTestId(renderer!, 'channels-connection-connection-1')
        .some((instance) => instance.props?.accessibilityExpanded === true || instance.props?.accessibilityState?.expanded === true)).toBe(true);
    });
  });

  it('ends Settings with Connect an app, after the connections and the conversations', async () => {
    const connections = [connectionFixture()];
    const bindings = [bindingFixture({ bindingId: 'binding-order', target: { sessionId: 'session-order', summary: 'session-order' } })];
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent(connections),
      readBindingsResource: async () => bindingResourceContent(bindings),
    });
    renderer = await renderChannelsSurface(host.hostApi);
    await waitForChannelsSurface(host, () => {
      expect(renderedTestIds(renderer!).some((id) => id.startsWith('channels-provider-setup'))).toBe(true);
    });
    const ids = renderedTestIds(renderer!);
    const connectionsAt = ids.indexOf('channels-connections-section');
    const conversationsAt = ids.indexOf('channels-settings-conversations');
    const connectAppAt = ids.findIndex((id) => id.startsWith('channels-provider-setup'));
    expect(connectionsAt).toBeGreaterThanOrEqual(0);
    expect(conversationsAt).toBeGreaterThan(connectionsAt);
    expect(connectAppAt).toBeGreaterThan(conversationsAt);
  });

  it('keeps Connect an app in its place with rows still to come while the connections load', async () => {
    const host = createChannelsHostApi({ readResource: () => new Promise<never>(() => {}) });
    renderer = await renderChannelsSurface(host.hostApi);
    await vi.waitFor(async () => {
      await flushHookEffects();
      expect(findByTestId(renderer!, 'channels-provider-setup-loading').length).toBeGreaterThan(0);
    });
    const ids = renderedTestIds(renderer!);
    expect(ids.indexOf('channels-provider-setup-loading')).toBeGreaterThan(ids.indexOf('channels-connections-section'));
  });

  it('names the installed apps in the surface locale on the empty Channels page', async () => {
    const host = createChannelsHostApi({ readResource: async () => connectionResourceContent([]) });
    const brands = createChannelsBrandPresentationHost({
      'example.channel.alpha': 'Alpha Provider', 'example.channel.beta': 'Beta Provider',
    });
    const title = async (locale: string) => {
      renderer = await renderChannelsSurface(host.hostApi, createChannelsPageSurfaceContextFixture({
        locale, targetedContributions: channelsProviderTargetedContributions(),
      }), brands.presentationHost);
      let value = '';
      await waitForChannelsSurface(host, () => {
        value = String(findByTestId(renderer!, 'channels-page-no-bots')[0]?.props.title ?? '');
        expect(value).not.toBe('');
      });
      act(() => renderer?.unmount());
      renderer = null;
      return value;
    };
    expect(await title('en')).toContain('Alpha Provider or Beta Provider');
    // The host process's own locale is English; the surface's French locale decides the list's conjunction.
    expect(await title('fr')).toContain('Alpha Provider ou Beta Provider');
  });

  it('lists linked conversations by chat and connection, sending the rest to Channels', async () => {
    const connections = [connectionFixture({ integrationPrincipalLabel: 'Acme workspace' })];
    const bindings = Array.from({ length: 7 }, (_, index) => bindingFixture({
      bindingId: `binding-${index}`,
      endpoint: { label: `#channel-${index}` },
    }));
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent(connections),
      readBindingsResource: async () => bindingResourceContent(bindings),
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-settings-conversation-binding-0').length).toBeGreaterThan(0);
    });
    const rows = bindings.filter((binding) => findByTestId(renderer!, `channels-settings-conversation-${binding.bindingId}`).length > 0);
    expect(rows).toHaveLength(5);
    const rendered = JSON.stringify(renderer.toJSON());
    expect(rendered).toContain('#channel-0');
    expect(rendered).toContain('Acme workspace');
    expect(findByTestId(renderer, 'channels-settings-conversations-more').length).toBeGreaterThan(0);
    expect(rendered).toContain('2 more in Channels');
    expect(findByTestId(renderer, 'channels-settings-open-channels').length).toBeGreaterThan(0);
  });

  it('renders explicit empty and unavailable states instead of a blank settings page', async () => {
    const emptyHost = createChannelsHostApi({
      readResource: async () => connectionResourceContent([]),
    });
    renderer = await renderChannelsSurface(emptyHost.hostApi);

    expect(findByTestId(renderer, 'channels-connections-empty').length).toBeGreaterThan(0);
    act(() => renderer?.unmount());
    renderer = null;

    const unavailableHost = createChannelsHostApi({
      readResource: async () => {
        throw Object.assign(new Error('The connections Resource is unavailable.'), {
          code: 'plugin_resource_unavailable',
        });
      },
    });
    renderer = await renderChannelsSurface(unavailableHost.hostApi);

    expect(findByTestId(renderer, 'channels-connections-error').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-connections-retry').length).toBeGreaterThan(0);
  });

  it('keeps a retained pending deletion visible as explicit cleanup recovery', async () => {
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([
        connectionFixture({ deletionState: 'pendingStopReconciliation' }),
      ]),
    });

    renderer = await renderChannelsSurface(host.hostApi);

    expect(findByTestId(renderer, 'channels-connection-status-connection-1').length).toBeGreaterThan(0);
    expect(JSON.stringify(renderer.toJSON())).toContain('Delete again to finish cleanup');
  });

  it('discloses a scheduled poll retry without offering a duplicate manual retry', async () => {
    const diagnostic = 'provider action diagnostic that must not reach the Channels management surface';
    const connection = {
      ...connectionFixture(),
      attention: {
        ...connectionFixture().attention,
        pollFailure: {
          phase: 'retryDue' as const,
          attemptCount: 2 as const,
          retryNotBeforeMs: 1_700_000_000_000,
          evidence: {
            kind: 'action' as const,
            code: 'provider_transport_exploded',
            message: diagnostic,
          },
        },
      },
    } as ConnectionResourceRow;
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();

    const disclosure = findByTestId(renderer, 'channels-poll-retry-due-disclosure');
    expect(disclosure.some((instance) => (
      instance.props?.role === 'alert' && instance.props?.accessibilityLiveRegion === 'assertive'
    ))).toBe(true);
    expect(JSON.stringify(renderer.toJSON())).toContain('Happier will retry this connection automatically.');
    expect(JSON.stringify(renderer.toJSON())).not.toContain(diagnostic);
    expect(findByTestId(renderer, 'channels-connection-poll-retry')).toHaveLength(0);
    expect(host.executeAction).not.toHaveBeenCalled();
  });

  it('retries the blocked connection through the owner Action and rereads its current state', async () => {
    let connection = connectionFixture({
      revision: 8,
      authorityEpoch: 5,
      attention: {
        pollFailure: {
          phase: 'blocked',
          attemptCount: 5,
          retryNotBeforeMs: null,
          evidence: { kind: 'provider', reason: 'credentialInvalid' },
        },
      },
    });
    let digestCharacter = 'c';
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection], digestCharacter),
      executeAction: async (actionId, payload) => {
        expect(actionId).toBe(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPollRetry);
        // The Action owner reads the current poll state; callers supply only
        // its connection identity, never a competing revision/epoch check.
        expect(payload).toEqual({
          connectionId: 'connection-1',
        });
        connection = connectionFixture({
          revision: 9,
          authorityEpoch: 5,
          attention: { pollFailure: null },
        });
        digestCharacter = 'd';
        return {
          kind: 'retryScheduled',
          connectionId: 'connection-1',
          revision: 9,
          authorityEpoch: 5,
        };
      },
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();

    const disclosure = findByTestId(renderer, 'channels-poll-blocked-disclosure');
    expect(disclosure.some((instance) => (
      instance.props?.role === 'alert' && instance.props?.accessibilityLiveRegion === 'assertive'
    ))).toBe(true);
    expect(JSON.stringify(renderer.toJSON())).toContain('Connection needs attention');
    expect(JSON.stringify(renderer.toJSON())).not.toContain('credentialInvalid');
    const retry = findPressableByTestId(renderer, 'channels-connection-poll-retry');
    expect(retry.props.accessibilityLabel).toBe('Retry connection');

    const readsBeforeRetry = host.readResource.mock.calls.length;
    await act(async () => {
      await retry.props.onPress();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(host.readResource.mock.calls.length).toBeGreaterThan(readsBeforeRetry);
    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-poll-blocked-disclosure')).toHaveLength(0);
      expect(findByTestId(renderer!, 'channels-connection-poll-retry')).toHaveLength(0);
    });
  });

  it('deletes an active connection through its canonical Action and rereads current lifecycle state', async () => {
    let connection = connectionFixture();
    let digestCharacter = 'c';
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection], digestCharacter),
      executeAction: async (actionId, payload) => {
        expect(actionId).toBe(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionDelete);
        expect(payload).toEqual({ connectionId: 'connection-1', expectedRevision: 4 });
        connection = connectionFixture({
          revision: 5,
          authorityEpoch: 3,
          enabled: false,
          deletionState: 'pendingStopReconciliation',
          attention: { oldTransportStopUnconfirmed: true },
        });
        digestCharacter = 'd';
        return {
          kind: 'deletePending',
          connectionId: 'connection-1',
          revision: 5,
          authorityEpoch: 3,
        };
      },
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-connection-detail').length).toBeGreaterThan(0);
    const readsBeforeDelete = host.readResource.mock.calls.length;
    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-delete').props.onPress();
    });
    await flushHookEffects();

    // The mounted Action consumes shared policy; there is no second caller approval.
    expect(findByTestId(renderer, 'channels-connection-lifecycle-confirmation')).toHaveLength(0);
    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(host.readResource.mock.calls.length).toBeGreaterThan(readsBeforeDelete);
    await waitForChannelsSurface(host, () => {
      // Pending cleanup is recovered by Delete again, never an accept-loss journey.
      expect(JSON.stringify(renderer!.toJSON())).toContain('Delete again to finish cleanup');
      expect(findByTestId(renderer!, 'channels-connection-delete').length).toBeGreaterThan(0);
      expect(findByTestId(renderer!, 'channels-connection-accept-loss')).toHaveLength(0);
      expect(findPressableByTestId(renderer!, 'channels-connection-save').props.disabled).toBe(true);
    });
  });

  it('announces deletion once only after the post-Action Resource reread omits the connection', async () => {
    let connections: readonly ConnectionResourceRow[] = [connectionFixture()];
    let digestCharacter = 'c';
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent(connections, digestCharacter),
      executeAction: async (actionId, payload) => {
        expect(actionId).toBe(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionDelete);
        expect(payload).toEqual({ connectionId: 'connection-1', expectedRevision: 4 });
        connections = [];
        digestCharacter = 'd';
        return {
          kind: 'deleteFinalizing',
          connectionId: 'connection-1',
          revision: 5,
          authorityEpoch: 3,
        };
      },
    });
    renderer = await renderChannelsSurface(host.hostApi);
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-connection-deleted-announcement')).toHaveLength(0);

    await act(async () => {
      await findPressableByTestId(renderer!, 'channels-connection-delete').props.onPress();
    });
    await flushHookEffects();
    const announcements = findByTestId(renderer, 'channels-connection-deleted-announcement');
    expect(announcements.some((instance) => (
      instance.props?.role === 'status' && instance.props?.accessibilityLiveRegion === 'polite'
    ))).toBe(true);
    expect(JSON.stringify(renderer.toJSON())).toContain('Connection deleted');
    expect(findByTestId(renderer, 'channels-connections-empty').length).toBeGreaterThan(0);
  });

  it('recovers a retained pending deletion through explicit Delete without an accept-loss journey', async () => {
    let pendingConnection = connectionFixture({
      revision: 7,
      deletionState: 'pendingStopReconciliation',
      attention: { oldTransportStopUnconfirmed: true },
    });
    let digestCharacter = 'c';
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([pendingConnection], digestCharacter),
      executeAction: async (actionId, payload) => {
        expect(actionId).toBe(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionDelete);
        expect(payload).toEqual({ connectionId: 'connection-1', expectedRevision: 7 });
        pendingConnection = connectionFixture({
          revision: 8,
          authorityEpoch: 3,
          enabled: false,
          deletionState: 'finalizingDelete',
          attention: {},
        });
        digestCharacter = 'd';
        return {
          kind: 'deleteFinalizing',
          connectionId: 'connection-1',
          revision: 8,
          authorityEpoch: 3,
          acceptedPossibleLoss: false,
        };
      },
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();

    const deleteConnection = findPressableByTestId(renderer!, 'channels-connection-delete');
    expect(findByTestId(renderer, 'channels-connection-accept-loss')).toHaveLength(0);
    expect(findByTestId(renderer, 'channels-old-transport-stop-unconfirmed')).toHaveLength(0);

    await act(async () => {
      await deleteConnection.props.onPress();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(findByTestId(renderer, 'channels-connection-accept-loss')).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).toContain('Deletion cleanup in progress');
  });

  it('keeps retained transfer attention inert and presents only real deletion cleanup', async () => {
    const pendingTransfer = connectionFixture({
      revision: 7,
      attention: { oldTransportStopUnconfirmed: true },
    });
    const transferHost = createChannelsHostApi({
      readResource: async () => connectionResourceContent([pendingTransfer]),
    });
    renderer = await renderChannelsSurface(transferHost.hostApi);
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-connection-delete').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, 'channels-connection-accept-loss')).toHaveLength(0);
    expect(findByTestId(renderer, 'channels-old-transport-stop-unconfirmed')).toHaveLength(0);
    expect(transferHost.executeAction).not.toHaveBeenCalled();

    act(() => renderer?.unmount());
    renderer = null;
    const finalizingHost = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connectionFixture({
        deletionState: 'finalizingDelete',
        attention: {
          oldTransportStopUnconfirmed: true,
          acceptedPossibleLoss: true,
        },
      })]),
    });
    renderer = await renderChannelsSurface(finalizingHost.hostApi);
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-connection-delete')).toHaveLength(0);
    expect(findByTestId(renderer, 'channels-connection-accept-loss')).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).toContain('Deletion cleanup in progress');
    expect(findByTestId(renderer, 'channels-old-transport-stop-unconfirmed')).toHaveLength(0);
    expect(finalizingHost.executeAction).not.toHaveBeenCalled();
  });

  it('collapses an absent finalized row and treats a recreated connection ID as a new identity', async () => {
    let connections: readonly ConnectionResourceRow[] = [connectionFixture({ connectionId: 'connection-old' })];
    let digestCharacter = 'c';
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent(connections, digestCharacter),
    });
    renderer = await renderChannelsSurface(host.hostApi);
    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-old').props.onPress();
    });
    await flushHookEffects();
    expect(findByTestId(renderer, 'channels-connection-detail').length).toBeGreaterThan(0);

    connections = [];
    digestCharacter = 'd';
    await act(async () => {
      host.invalidateResource(resourceDigest(digestCharacter));
    });
    await flushHookEffects();
    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-connection-detail')).toHaveLength(0);
      expect(findByTestId(renderer!, 'channels-connections-empty').length).toBeGreaterThan(0);
    });

    connections = [connectionFixture({ connectionId: 'connection-new', revision: 1 })];
    digestCharacter = 'e';
    await act(async () => {
      host.invalidateResource(resourceDigest(digestCharacter));
    });
    await flushHookEffects();
    await waitForChannelsSurface(host, () => {
      expect(findByTestId(renderer!, 'channels-connection-connection-new').length).toBeGreaterThan(0);
      expect(findPressableByTestId(renderer!, 'channels-connection-connection-new').props.accessibilityExpanded).toBe(false);
      expect(findByTestId(renderer!, 'channels-connection-detail')).toHaveLength(0);
    });
  });

  it('keeps independent socket and history-gap continuity disclosures humanized and accessible', async () => {
    const reportedAt = 1_700_000_000_000;
    const connection = connectionFixture({
      selectedTransport: 'socket',
      attention: {
        historyGap: {
          reportedAt,
          reason: 'applicationAdmissionLost',
        },
        bestEffortBeforeDurableAdmission: true,
      },
    });
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();

    const bestEffortDisclosure = findByTestId(renderer, 'channels-best-effort-before-durable-admission');
    const historyGapDisclosure = findByTestId(renderer, 'channels-history-gap-disclosure');
    expect(bestEffortDisclosure.length).toBeGreaterThan(0);
    expect(historyGapDisclosure.length).toBeGreaterThan(0);
    expect(bestEffortDisclosure.some((instance) => (
      instance.props?.role === 'status' && instance.props?.accessibilityLiveRegion === 'polite'
    ))).toBe(true);
    // A reported historical gap is informational, not a new actionable failure.
    expect(historyGapDisclosure.some((instance) => instance.props?.role === 'alert')).toBe(false);
    expect(historyGapDisclosure.some((instance) => (
      instance.props?.role === 'status' && instance.props?.accessibilityLiveRegion === 'polite'
    ))).toBe(true);

    const rendered = JSON.stringify(renderer.toJSON());
    expect(rendered).toContain('Messages that arrive while the selected machine is offline or restarting may not reach Happier.');
    // OWNER-RULINGS TRI-05: reportedAt is observation time, not an imported-history cutoff.
    expect(rendered).toContain('Older messages may not have been imported');
    expect(rendered).not.toContain(new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(reportedAt)));
    expect(rendered).not.toContain('applicationAdmissionLost');
    expect(rendered).not.toContain(String(reportedAt));
  });

  it('pages blocked ingress custody directly and retries the exact saved obligation through the canonical Action', async () => {
    const obligationId = 'I'.repeat(43);
    const data = createOfflineChannelsDataClient({
      rows: [ingressAttentionStateRow({ id: obligationId, revision: 7, attemptCount: 5 })],
    });
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connectionFixture()]),
      executeAction: async (actionId, payload) => {
        expect(actionId).toBe(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.ingressRetry);
        expect(payload).toEqual({
          obligationId,
          expectedRevision: 7,
        });
        return {
          kind: 'retryScheduled',
          obligationId,
          revision: 8,
        };
      },
    });
    renderer = await renderChannelsSurface(host.hostApi, undefined, undefined, data.client);
    await flushHookEffects();

    expect(data.query).toHaveBeenCalledWith({
      index: CHANNEL_STATE_INDEX_ID.byAttention,
      prefix: [true],
      order: 'asc',
      limit: 50,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(findByTestId(renderer, 'channels-ingress-attention-controls').length).toBeGreaterThan(0);
    const retry = findPressableByTestId(renderer, `channels-ingress-attention-retry-${obligationId}`);
    // The retry names the saved input's conversation, so identical buttons stay distinguishable.
    expect(retry.props.accessibilityLabel).toMatch(/^Retry saved input \(.+\)$/);
    const resourceReadsBeforeRetry = host.readResource.mock.calls.length;
    const attentionReadsBeforeRetry = data.query.mock.calls.filter(([request]) => (
      request.index === CHANNEL_STATE_INDEX_ID.byAttention
    )).length;

    await act(async () => {
      await retry.props.onPress();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(host.readResource.mock.calls.length).toBe(resourceReadsBeforeRetry);
    expect(data.query.mock.calls.filter(([request]) => (
      request.index === CHANNEL_STATE_INDEX_ID.byAttention
    )).length).toBeGreaterThan(attentionReadsBeforeRetry);
    const rendered = JSON.stringify(renderer.toJSON());
    expect(rendered).toContain('Incoming messages need attention');
    expect(rendered).toContain('Retry stopped after 5 attempts');
    expect(rendered).not.toContain('session-private');
    expect(rendered).not.toContain('occurrence-private');
  });

  it('keeps a blocked ingress retry locked after an unknown Action outcome until its direct attention reread settles', async () => {
    const obligationId = 'I'.repeat(43);
    const data = createOfflineChannelsDataClient({
      rows: [ingressAttentionStateRow({ id: obligationId, revision: 7 })],
    });
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connectionFixture()]),
      executeAction: async () => {
        return createPluginSurfaceHostApiError('timeout');
      },
    });
    renderer = await renderChannelsSurface(host.hostApi, undefined, undefined, data.client);
    await flushHookEffects();

    await act(async () => {
      await findPressableByTestId(
        renderer!,
        `channels-ingress-attention-retry-${obligationId}`,
      ).props.onPress();
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-ingress-attention-outcome-unknown').length).toBeGreaterThan(0);
    expect(findPressableByTestId(
      renderer,
      `channels-ingress-attention-retry-${obligationId}`,
    ).props.disabled).toBe(true);
    await act(async () => {
      await findPressableByTestId(
        renderer!,
        `channels-ingress-attention-retry-${obligationId}`,
      ).props.onPress();
    });
    expect(host.executeAction).toHaveBeenCalledTimes(1);

    const attentionReadsBeforeReconciliation = data.query.mock.calls.filter(([request]) => (
      request.index === CHANNEL_STATE_INDEX_ID.byAttention
    )).length;
    await act(async () => {
      findPressableByTestId(
        renderer!,
        'channels-ingress-attention-outcome-unknown-reconcile',
      ).props.onPress();
    });
    await flushHookEffects();

    expect(data.query.mock.calls.filter(([request]) => (
      request.index === CHANNEL_STATE_INDEX_ID.byAttention
    )).length).toBeGreaterThan(attentionReadsBeforeReconciliation);
    expect(findByTestId(renderer, 'channels-ingress-attention-outcome-unknown')).toHaveLength(0);
    expect(findPressableByTestId(
      renderer,
      `channels-ingress-attention-retry-${obligationId}`,
    ).props.disabled).toBe(false);
  });

  it('surfaces terminal ingress attention without offering a retry or disclosing private refusal facts', async () => {
    const obligationId = 'T'.repeat(43);
    const data = createOfflineChannelsDataClient({
      rows: [terminalIngressAttentionStateRow({ id: obligationId, revision: 8 })],
    });
    const host = createChannelsHostApi({
      methods: ['executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('Terminal ingress attention does not use a daemon Resource offline.');
      },
    });
    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture(),
      undefined,
      data.client,
    );
    await flushHookEffects();

    expect(findByTestId(renderer, `channels-ingress-attention-${obligationId}`).length).toBeGreaterThan(0);
    expect(findByTestId(renderer, `channels-ingress-attention-retry-${obligationId}`)).toHaveLength(0);
    expect(findByTestId(renderer, 'channels-ingress-attention-actions-unavailable')).toHaveLength(0);
    const rendered = JSON.stringify(renderer.toJSON());
    expect(rendered).toContain('An incoming message was not accepted.');
    expect(rendered).not.toContain('messageTooLarge');
    expect(rendered).not.toContain('occurrence-private');
    expect(rendered).not.toContain('session-private');
    expect(host.executeAction).not.toHaveBeenCalled();
    expect(host.readResource).not.toHaveBeenCalled();
  });

  it('pages all blocked ingress custody and keeps its retry action unavailable in cold offline Account mode', async () => {
    const connection = offlineConnectionStateRow();
    const binding = offlineBindingStateRow({ connectionId: connection.rowId });
    const obligations = Array.from({ length: 51 }, (_, index) => ingressAttentionStateRow({
      id: `I${String(index + 1).padStart(42, '0')}`,
      connectionId: connection.rowId,
      bindingId: binding.rowId,
      updatedAt: 1_700_000_000_100 - index,
    }));
    const data = createOfflineChannelsDataClient({ rows: [connection, binding, ...obligations] });
    const host = createChannelsHostApi({
      methods: ['executeAction', 'watchContext'],
      readResource: async () => {
        throw new Error('Cold offline ingress custody must not use a daemon Resource.');
      },
      executeAction: async () => {
        throw new Error('Cold offline ingress custody must not invoke a daemon Action.');
      },
    });
    renderer = await renderChannelsSurface(
      host.hostApi,
      createChannelsSettingsSurfaceContextFixture(),
      undefined,
      data.client,
    );
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-ingress-attention-controls').length).toBeGreaterThan(0);
    expect(findByTestId(renderer, `channels-ingress-attention-${obligations[0]!.rowId}`).length).toBeGreaterThan(0);
    expect(findByTestId(renderer, `channels-ingress-attention-${obligations[50]!.rowId}`)).toHaveLength(0);
    expect(findByTestId(renderer, `channels-ingress-attention-retry-${obligations[0]!.rowId}`)).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).toContain('Connect the selected machine to retry these saved inputs.');

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-ingress-attention-load-more').props.onPress();
    });
    await flushHookEffects();

    const attentionQueries = data.query.mock.calls.filter(([request]) => (
      request.index === CHANNEL_STATE_INDEX_ID.byAttention
    ));
    expect(attentionQueries).toHaveLength(2);
    expect(attentionQueries[1]?.[0]).toEqual(expect.objectContaining({
      cursor: obligations[49]!.rowId,
      limit: 50,
    }));
    expect(findByTestId(renderer, `channels-ingress-attention-${obligations[50]!.rowId}`).length).toBeGreaterThan(0);
    expect(host.readResource).not.toHaveBeenCalled();
    expect(host.executeAction).not.toHaveBeenCalled();
  });

  it('reports retained outward delivery retry and ambiguous custody without exposing provider delivery details', async () => {
    const deliveryData = createDeliveryResolutionDataClient({
      rows: [
        deliveryResolutionRow({ custodyId: 'P'.repeat(43), revision: 7, state: 'partial' }),
        deliveryResolutionRow({ custodyId: 'U'.repeat(43), revision: 8, state: 'outcomeUnknown' }),
      ],
    });
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connectionFixture({
        attention: {
          outwardDelivery: {
            retryDue: true,
            notDelivered: true,
            partial: true,
            outcomeUnknown: true,
          },
        },
      })]),
    });
    renderer = await renderChannelsSurface(host.hostApi, undefined, undefined, deliveryData.client);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();

    const disclosureIds = [
      'channels-delivery-retry-due-disclosure',
      'channels-delivery-not-delivered-disclosure',
      'channels-delivery-partial-disclosure',
      'channels-delivery-outcome-unknown-disclosure',
    ];
    for (const testID of disclosureIds) {
      const disclosure = findByTestId(renderer, testID);
      expect(disclosure.length).toBeGreaterThan(0);
      expect(disclosure.some((instance) => (
        instance.props?.role === 'alert' && instance.props?.accessibilityLiveRegion === 'assertive'
      ))).toBe(true);
    }

    const rendered = JSON.stringify(renderer.toJSON());
    expect(rendered).toContain('A message delivery is waiting to retry');
    expect(rendered).toContain('A message delivery was not sent');
    expect(rendered).toContain('A message delivery was only partly sent');
    expect(rendered).toContain('A message delivery needs confirmation');
    expect(rendered).toContain('It will not resend it automatically.');
    expect(rendered).not.toContain('message-1');
    expect(rendered).not.toContain('Private delivery body that must not reach the management surface.');
    expect(rendered).not.toContain('provider-message-private');
  });

  it('resolves an exact retained ambiguous custody row through the present-user Action and rereads both canonical views', async () => {
    const partialCustodyId = 'P'.repeat(43);
    const unknownCustodyId = 'U'.repeat(43);
    const deliveryData = createDeliveryResolutionDataClient({
      rows: [
        deliveryResolutionRow({ custodyId: partialCustodyId, revision: 7, state: 'partial' }),
        deliveryResolutionRow({ custodyId: unknownCustodyId, revision: 8, state: 'outcomeUnknown' }),
      ],
    });
    let connection = connectionFixture({
      attention: {
        outwardDelivery: {
          retryDue: false,
          notDelivered: false,
          partial: true,
          outcomeUnknown: true,
        },
      },
    });
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connection]),
      executeAction: async (actionId, payload) => {
        expect(actionId).toBe(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryResolve);
        expect(payload).toEqual({
          custodyId: partialCustodyId,
          expectedRevision: 7,
          resolution: 'accepted',
        });
        deliveryData.markResolved(partialCustodyId);
        connection = connectionFixture({
          attention: {
            outwardDelivery: {
              retryDue: false,
              notDelivered: false,
              partial: false,
              outcomeUnknown: true,
            },
          },
        });
        return {
          kind: 'resolved',
          custodyId: partialCustodyId,
          revision: 8,
          resolution: 'accepted',
        };
      },
    });
    renderer = await renderChannelsSurface(host.hostApi, undefined, undefined, deliveryData.client);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    // Each undecided delivery is a folded row; its decision mounts when the row opens.
    for (const custodyId of [partialCustodyId, unknownCustodyId]) {
      await act(async () => {
        findPressableByTestId(renderer!, `channels-delivery-resolution-${custodyId}.header`).props.onPress();
      });
    }
    await flushHookEffects();

    const accept = findPressableByTestId(
      renderer,
      `channels-delivery-resolution-accept-${partialCustodyId}`,
    );
    expect(findByTestId(
      renderer,
      `channels-delivery-resolution-accept-${partialCustodyId}`,
    ).some((instance) => (
      // A delivery is named by when it was sent, never by its custody id.
      instance.props?.role === 'button'
        && typeof instance.props?.accessibilityLabel === 'string'
        && instance.props.accessibilityLabel.startsWith('Accept as sent (Delivery sent ')
        && !instance.props.accessibilityLabel.includes(partialCustodyId.slice(0, 8))
    ))).toBe(true);
    expect(findByTestId(
      renderer,
      `channels-delivery-resolution-discard-${unknownCustodyId}`,
    ).some((instance) => instance.props?.role === 'button')).toBe(true);

    const readsBeforeResolution = host.readResource.mock.calls.length;
    await act(async () => {
      await accept.props.onPress();
    });
    await flushHookEffects();

    expect(host.executeAction).toHaveBeenCalledTimes(1);
    expect(deliveryData.query).toHaveBeenCalledWith({
      index: CHANNEL_DELIVERIES_INDEX_ID.byConnectionAttention,
      prefix: ['connection-1'],
      range: { lower: true, upper: true },
      order: 'asc',
      limit: 50,
    }, expect.any(Object));
    expect(host.readResource.mock.calls.length).toBeGreaterThan(readsBeforeResolution);
    expect(findByTestId(
      renderer,
      `channels-delivery-resolution-accept-${partialCustodyId}`,
    )).toHaveLength(0);
    expect(findPressableByTestId(
      renderer,
      `channels-delivery-resolution-accept-${unknownCustodyId}`,
    ).props.disabled).toBe(false);
    const rendered = JSON.stringify(renderer.toJSON());
    expect(rendered).not.toContain('Private delivery body that must not reach the management surface.');
    expect(rendered).not.toContain('provider-message-private');
  });

  it('keeps an ambiguous delivery decision locked until an explicit direct custody reread completes', async () => {
    const custodyId = 'P'.repeat(43);
    const deliveryData = createDeliveryResolutionDataClient({
      rows: [deliveryResolutionRow({ custodyId, revision: 7, state: 'partial' })],
    });
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connectionFixture({
        attention: {
          outwardDelivery: {
            retryDue: false,
            notDelivered: false,
            partial: true,
            outcomeUnknown: false,
          },
        },
      })]),
      executeAction: async () => {
        return createPluginSurfaceHostApiError('timeout');
      },
    });
    renderer = await renderChannelsSurface(host.hostApi, undefined, undefined, deliveryData.client);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();
    await act(async () => {
      findPressableByTestId(renderer!, `channels-delivery-resolution-${custodyId}.header`).props.onPress();
    });
    await flushHookEffects();
    await act(async () => {
      await findPressableByTestId(
        renderer!,
        `channels-delivery-resolution-accept-${custodyId}`,
      ).props.onPress();
    });
    await flushHookEffects();

    expect(findByTestId(renderer, 'channels-delivery-resolution-outcome-unknown').length).toBeGreaterThan(0);
    expect(findPressableByTestId(
      renderer,
      `channels-delivery-resolution-accept-${custodyId}`,
    ).props.disabled).toBe(true);
    await act(async () => {
      await findPressableByTestId(
        renderer!,
        `channels-delivery-resolution-discard-${custodyId}`,
      ).props.onPress();
    });
    expect(host.executeAction).toHaveBeenCalledTimes(1);

    const readsBeforeReconciliation = deliveryData.query.mock.calls.length;
    await act(async () => {
      findPressableByTestId(
        renderer!,
        'channels-delivery-resolution-outcome-unknown-reconcile',
      ).props.onPress();
    });
    await flushHookEffects();

    expect(deliveryData.query.mock.calls.length).toBeGreaterThan(readsBeforeReconciliation);
    expect(findByTestId(renderer, 'channels-delivery-resolution-outcome-unknown')).toHaveLength(0);
    expect(findPressableByTestId(
      renderer,
      `channels-delivery-resolution-accept-${custodyId}`,
    ).props.disabled).toBe(false);
  });

  it('reads retained old-transport loss fields without projecting a stop journey or transport details', async () => {
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connectionFixture({
        attention: {
          oldTransportStopUnconfirmed: true,
          acceptedPossibleLoss: true,
        },
      })]),
    });
    renderer = await renderChannelsSurface(host.hostApi);

    await act(async () => {
      findPressableByTestId(renderer!, 'channels-connection-connection-1').props.onPress();
    });
    await flushHookEffects();

    const disclosure = findByTestId(renderer, 'channels-old-transport-stop-unconfirmed');
    expect(disclosure).toHaveLength(0);

    const rendered = JSON.stringify(renderer.toJSON());
    expect(findByTestId(renderer, 'channels-connection-accept-loss')).toHaveLength(0);
    expect(rendered).not.toContain('materializationId');
    expect(rendered).not.toContain('serverIdentityId');
  });

  it('assigns safe-area insets to exactly one layout owner in loading, error, invalid, and populated states', async () => {
    const populatedHost = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connectionFixture()]),
    });
    renderer = await renderChannelsSurface(populatedHost.hostApi);
    expect(safeAreaOwnerCount(renderer)).toBe(1);
    act(() => renderer?.unmount());
    renderer = null;

    const unavailableHost = createChannelsHostApi({
      readResource: async () => {
        throw new Error('Resource unavailable');
      },
    });
    renderer = await renderChannelsSurface(unavailableHost.hostApi);
    expect(findByTestId(renderer, 'channels-connections-error').length).toBeGreaterThan(0);
    expect(safeAreaOwnerCount(renderer)).toBe(1);
    act(() => renderer?.unmount());
    renderer = null;

    const invalidHost = createChannelsHostApi({
      readResource: async () => ({
        contentType: 'text/plain',
        digest: resourceDigest('i'),
        bytes: new TextEncoder().encode('not-json'),
      }),
    });
    renderer = await renderChannelsSurface(invalidHost.hostApi);
    expect(findByTestId(renderer, 'channels-connections-error').length).toBeGreaterThan(0);
    expect(safeAreaOwnerCount(renderer)).toBe(1);
    act(() => renderer?.unmount());
    renderer = null;

    const loadingHost = createChannelsHostApi({
      readResource: async () => new Promise<ReturnType<typeof connectionResourceContent>>(() => {}),
    });
    renderer = await renderChannelsSurface(loadingHost.hostApi);
    expect(findByTestId(renderer, 'channels-connections-loading').length).toBeGreaterThan(0);
    expect(safeAreaOwnerCount(renderer)).toBe(1);
  });

  it('preserves each nonzero safe-area inset before Settings scroll content on RNW', async () => {
    const safeAreaInsets = { top: 44, right: 7, bottom: 34, left: 9 } as const;
    const surface = createChannelsSettingsSurfaceContextFixture({
      safeAreaInsets,
    });
    const host = createChannelsHostApi({
      readResource: async () => connectionResourceContent([connectionFixture()]),
      readBindingsResource: async () => bindingResourceContent([bindingFixture()]),
    });
    renderer = await renderChannelsSurface(host.hostApi, surface);

    expect(safeAreaOwnerCount(renderer)).toBe(1);
    const safeAreaOwners = renderer.root.findAll((instance) => instance.props?.safeAreaInsets !== undefined);
    expect(safeAreaOwners).toHaveLength(1);
    expect(safeAreaOwners[0]?.props.safeAreaInsets).toEqual(safeAreaInsets);
    const settingsContent = findByTestId(renderer, 'channels-settings-content')[0];
    expect(settingsContent).toBeDefined();
    expect(hasRenderedAncestor(settingsContent!, 'ScrollView')).toBe(true);
    const screen = findByTestId(renderer, 'channels-surface').find(instance => hasRenderedHostType(instance, 'View'));
    expect(StyleSheet.flatten(screen?.props.style)).toMatchObject({
      paddingTop: safeAreaInsets.top,
      paddingRight: safeAreaInsets.right,
      paddingBottom: safeAreaInsets.bottom,
      paddingLeft: safeAreaInsets.left,
    });
    act(() => renderer?.unmount());
    renderer = await renderChannelsSurface(host.hostApi, createChannelsPageSurfaceContextFixture());
    expect(findByTestId(renderer, 'channels-page-row-binding-1').length).toBeGreaterThan(0);
  });
});
