import {
  isPluginError,
  type JsonValue,
  type PluginInvocationCaller,
  type PluginInvocationContext,
} from '@happier-dev/plugin-sdk';
import {
  getPluginMachineExecutionRouting,
  type PluginMachineExecutionRoutingV1,
} from '@happier-dev/plugin-sdk/actions';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, type PluginCollectionQuery } from '@happier-dev/plugin-sdk/collections';
import type {
  ConversationEndpointAudienceV1,
  ConversationProviderConnectionInputV1,
  ConversationProviderConnectionReadInputV1,
  ConversationProviderConnectionReadResultV1,
  ConversationProviderConnectionReconciliationSnapshotV1,
  ConversationProviderConnectionsListInputV1,
  ConversationProviderConnectionsSnapshotV1,
  ConversationTransportKindV1,
} from '@happier-dev/channels-protocol/v1';
import {
  isConversationBindingInputModeDeliverableV1,
} from '@happier-dev/channels-protocol/v1';

import type { ConversationBindingInputModeV1 } from '@happier-dev/channels-protocol/v1';
import {
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_FIELD,
  CHANNEL_STATE_INDEX_ID,
  CHANNEL_STATE_RECORD_KIND,
} from './collections.js';
import type { PersistedConversationProviderContributionSelection } from './collections.js';
import { readCurrentProviderContributionForPersistedSelection } from './providerContributions.js';
import { projectInboundObservationBindings, readBindingsForConnection } from './inboundObservationBindings.js';
import { requireChannelsAccountStorage } from './requiredAccountStorage.js';
import type { ConversationPairingManager } from './pairing.js';
import { asChannelStateRow, readConversationConnectionUpdateRow, type ChannelStateRow } from './accountLocalBindingPolicy.js';
import {
  areConversationConnectionTransportOriginsEqual,
  getSelfStampedPluginCallerExecutionOrigin,
  getConversationConnectionExecutionRouting,
  type ConversationConnectionTransportOriginV1,
} from './connectionLifecycle.js';

type ReconciliationCollectionRead = Readonly<{
  values: readonly JsonValue[];
}>;

type WithoutConnectionIdentity<T> = T extends unknown
  ? Omit<T, 'connectionId' | 'v'>
  : never;

type ChannelStateConnectionRecordV1 = Readonly<{
  'record-kind': typeof CHANNEL_STATE_RECORD_KIND.connection;
  'connection-id': string;
  v: 1;
  payload: WithoutConnectionIdentity<PersistedReconciliationConnectionState>;
}>;

type ChannelStateBindingRecordV1 = Readonly<{
  'record-kind': typeof CHANNEL_STATE_RECORD_KIND.binding;
  'connection-id': string;
  payload: Readonly<{
    enabled: boolean;
    endpoint: Readonly<{ audience: ConversationEndpointAudienceV1 }>;
    inputMode: ConversationBindingInputModeV1;
  }>;
}>;

/**
 * The current persisted connection row facts needed for reconciliation. Its
 * transport origin is input authority only: it is checked against the
 * host-stamped caller and never copied into a provider-facing snapshot.
 */
type WithoutReconciliationDemand<T> = T extends unknown
  ? Omit<T, 'requiresFullSharedMessageContent'>
  : never;

export type ConversationReconciliationConnectionStateV1 =
  WithoutReconciliationDemand<ConversationProviderConnectionReconciliationSnapshotV1> & Readonly<{
    providerPluginId: string;
    overlapSafety: 'safe' | 'providerExclusive';
    transport: Readonly<{ kind: ConversationTransportKindV1; webhookEndpointId?: string; webhookSourceInstanceId?: string }>;
    transportOrigin: ConversationConnectionTransportOriginV1;
    historyGap: JsonValue | null;
  }>;

type PersistedReconciliationConnectionState = ConversationReconciliationConnectionStateV1 & Readonly<{
  providerContributionSelection: PersistedConversationProviderContributionSelection;
  transport: Readonly<{ kind: ConversationTransportKindV1; webhookEndpointId?: string }>;
}>;

/**
 * Minimal current binding policy needed by the core to derive reconciliation
 * demand. It is private input to this owner, not a provider-facing binding or
 * audience projection and is never persisted as the derived result.
 */
export type ConversationReconciliationBindingPolicyStateV1 = Readonly<{
  connectionId: string;
  enabled: boolean;
  endpointAudience: ConversationEndpointAudienceV1;
  inputMode: ConversationBindingInputModeV1;
}>;

/**
 * The one host-stamped routing predicate shared by reconciliation projections
 * and provider transport facts. The daemon caller producer supplies the full
 * origin or refuses dispatch; an unstamped materialization has no Home proof.
 */
export function hasCurrentConversationTransportCaller(input: Readonly<{
  caller: PluginInvocationCaller | undefined;
  providerPluginId: string;
  transportOrigin: ConversationReconciliationConnectionStateV1['transportOrigin'];
}>): boolean {
  const caller = input.caller;
  if (caller?.kind !== 'plugin' || caller.pluginId !== input.providerPluginId) return false;
  const origin = getSelfStampedPluginCallerExecutionOrigin(caller);
  if (origin === undefined) return false;
  const callerRouting = getPluginMachineExecutionRouting(origin);
  return callerRouting.pluginId === input.providerPluginId
    && areConversationConnectionTransportOriginsEqual(callerRouting, input.transportOrigin);
}

/** Core background work uses its own host stamp, never the provider's target stamp. */
export async function hasCurrentConversationExecutionPlacement(
  context: Pick<PluginInvocationContext, 'services' | 'signal'>,
  transportOrigin: ConversationConnectionTransportOriginV1,
  currentRouting?: PluginMachineExecutionRoutingV1 | null,
): Promise<boolean> {
  if (context.signal.aborted) return false;
  const routing = currentRouting !== undefined
    ? currentRouting
    : await context.services.actions?.getCurrentExecutionRouting?.({ signal: context.signal });
  return routing != null
    && !context.signal.aborted
    && areConversationConnectionTransportOriginsEqual(routing, transportOrigin);
}

/** Resolve placement from this boundary's connection read before background work. */
export async function isConversationConnectionPlacedForInvocation(
  context: Pick<PluginInvocationContext, 'services' | 'signal'>,
  connectionId: string,
  storedConnection?: ChannelStateRow,
  currentRouting?: PluginMachineExecutionRoutingV1 | null,
): Promise<boolean> {
  const stored = storedConnection ?? await requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION)
    .get(connectionId, { signal: context.signal });
  const row = asChannelStateRow(stored);
  if (row === undefined) return false;
  const connection = readConversationConnectionUpdateRow({ row, connectionId });
  return await hasCurrentConversationExecutionPlacement(context, connection.transportOrigin, currentRouting);
}

/**
 * The input modes an enabled binding of this connection still promises that the
 * provider's CURRENT authenticated capability can no longer deliver.
 *
 * One core-owned answer for every caller that must decide whether a saved
 * policy is still honourable: the retest that re-observes an existing
 * connection and the transfer that replaces its credential. Deliverability
 * itself stays at the single protocol owner the binding writer and the surface
 * already share, so a person can never be told three different things about the
 * same promise. An empty result means every enabled binding is still
 * satisfiable.
 */
function bindingInputModesNoLongerDeliverable(input: Readonly<{
  connectionId: string;
  bindingPolicies: readonly ConversationReconciliationBindingPolicyStateV1[];
  sharedEndpointInputModes: readonly ConversationBindingInputModeV1[];
}>): readonly ConversationBindingInputModeV1[] {
  const unsatisfiable: ConversationBindingInputModeV1[] = [];
  for (const binding of input.bindingPolicies) {
    if (binding.connectionId !== input.connectionId || !binding.enabled) continue;
    if (isConversationBindingInputModeDeliverableV1({
      audience: binding.endpointAudience,
      inputMode: binding.inputMode,
      sharedEndpointInputModes: input.sharedEndpointInputModes,
    })) continue;
    if (!unsatisfiable.includes(binding.inputMode)) unsatisfiable.push(binding.inputMode);
  }
  return unsatisfiable;
}

/**
 * The one core-owned answer to "can this connection's saved bindings still be
 * delivered by the capability the provider proves right now?", for the two
 * callers that re-observe an existing connection: the present-user retest and
 * the credential transfer.
 *
 * Bindings are read through the same bounded Account index and the same row
 * projection the reconciliation snapshot already uses, so this adds no second
 * binding reader or index.
 */
export async function readConversationBindingInputModesNoLongerDeliverable(input: Readonly<{
  context: PluginInvocationContext;
  connectionId: string;
  sharedEndpointInputModes: readonly ConversationBindingInputModeV1[] | undefined;
}>): Promise<readonly ConversationBindingInputModeV1[]> {
  // A provider that declares no shared-endpoint restriction can deliver every
  // mode by definition, so there is nothing to compare and no binding read to
  // pay for. This is the same rule the protocol deliverability owner applies;
  // stating it here keeps the read off the common path without a second answer.
  if (input.sharedEndpointInputModes === undefined) return [];
  const read = await readCollectionValues(input.context, {
    index: CHANNEL_STATE_INDEX_ID.byConnectionKindV1,
    prefix: [input.connectionId, CHANNEL_STATE_RECORD_KIND.binding],
  });
  return bindingInputModesNoLongerDeliverable({
    connectionId: input.connectionId,
    bindingPolicies: read.values.flatMap((value) => {
      const binding = bindingPolicyFromCollectionValue(value);
      return binding === undefined ? [] : [binding];
    }),
    sharedEndpointInputModes: input.sharedEndpointInputModes,
  });
}

function requiresFullSharedMessageContent(
  connectionId: string,
  bindingPolicies: readonly ConversationReconciliationBindingPolicyStateV1[],
): boolean {
  return bindingPolicies.some((binding) => (
    binding.connectionId === connectionId
    && binding.enabled
    && binding.endpointAudience === 'shared'
    && (binding.inputMode === 'addressedMessages' || binding.inputMode === 'allAllowedMessages')
  ));
}

function projectProviderConnectionInput(
  connection: ConversationReconciliationConnectionStateV1,
): ConversationProviderConnectionInputV1 {
  return {
    v: connection.v,
    connectionId: connection.connectionId,
    providerConnectionKey: connection.providerConnectionKey,
    providerConfigVersion: connection.providerConfigVersion,
    providerConfig: connection.providerConfig,
    credentialRef: connection.credentialRef,
  };
}

/**
 * The sole list/read projection gate. The persisted current row and the
 * immediate host-stamped caller must carry the same Home/Machine/plugin route;
 * output retains the existing webhook binding for Automation source authoring, never transport provenance authority.
 *
 * Eligibility does not depend on the connection's persisted transport kind:
 * every truthful kind (checkpointedPull, socket, durablePush) is listable so
 * providers such as Telegram observe their own checkpointed-pull connection
 * through source setup. Caller placement is the gate; retained old-stop
 * disclosures grant or withhold no current transport authority.
 */
function projectReconciliationSnapshotForVerifiedConnection(
  connection: ConversationReconciliationConnectionStateV1,
  derivedDemand: boolean,
): ConversationProviderConnectionReconciliationSnapshotV1 {
  const snapshot = {
    ...projectProviderConnectionInput(connection),
    authorityEpoch: connection.authorityEpoch,
    requiresFullSharedMessageContent: derivedDemand,
    ...(connection.transport.kind === 'durablePush' && connection.transport.webhookEndpointId && connection.transport.webhookSourceInstanceId
      ? { webhookEndpoint: { webhookEndpointId: connection.transport.webhookEndpointId, sourceInstanceId: connection.transport.webhookSourceInstanceId } } : {}),
  };
  return connection.deletionState === 'none'
    ? { ...snapshot, enabled: connection.enabled, deletionState: 'none' }
    : { ...snapshot, enabled: false, deletionState: connection.deletionState };
}

function projectReconciliationSnapshotForCaller(
  connection: ConversationReconciliationConnectionStateV1,
  caller: PluginInvocationCaller | undefined,
  bindingPolicies: readonly ConversationReconciliationBindingPolicyStateV1[],
  pairing?: ConversationPairingManager,
): ConversationProviderConnectionReconciliationSnapshotV1 | undefined {
  if (
    !hasCurrentConversationTransportCaller({
      caller,
      providerPluginId: connection.providerPluginId,
      transportOrigin: connection.transportOrigin,
    })
  ) return undefined;

  const derivedDemand = pairing?.requiresFullSharedMessageContent(connection.connectionId) === true || requiresFullSharedMessageContent(
    connection.connectionId,
    bindingPolicies,
  );
  return projectReconciliationSnapshotForVerifiedConnection(connection, derivedDemand);
}

function reconciliationSnapshotMap(
  snapshots: readonly ConversationProviderConnectionReconciliationSnapshotV1[],
): ConversationProviderConnectionsSnapshotV1 {
  const result = Object.create(null) as Record<
    string,
    ConversationProviderConnectionReconciliationSnapshotV1
  >;
  for (const snapshot of snapshots) {
    if (typeof snapshot.connectionId !== 'string' || Object.hasOwn(result, snapshot.connectionId)) {
      throw new Error('Channel reconciliation snapshot must have one exact key per connection ID.');
    }
    Object.defineProperty(result, snapshot.connectionId, {
      value: snapshot,
      enumerable: true,
      configurable: false,
      writable: false,
    });
  }
  return result;
}

function isJsonRecord(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Account Collections validate the full manifest schema before this core
 * receives a row. These narrowings only select the two reconciliation families
 * and deliberately do not introduce a second persisted-row parser.
 */
function connectionStateFromCollectionValue(
  value: JsonValue,
): PersistedReconciliationConnectionState | undefined {
  if (
    !isJsonRecord(value)
    || value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.connection
  ) return undefined;
  const row = value as unknown as ChannelStateConnectionRecordV1;
  return {
    ...row.payload,
    connectionId: row['connection-id'],
    v: row.v,
  };
}

/** Project one already schema-validated Collection row selected by the hosted delivery binding. */
export function projectHostedChannelsDeliveryConnection(
  row: Readonly<{ rowId: string; revision: number; value: JsonValue }>,
  scope: Readonly<{ connectionId: string; connectionRevision: number; providerPluginId: string }>,
): ConversationProviderConnectionInputV1 | null {
  if (row.rowId !== scope.connectionId || row.revision !== scope.connectionRevision) return null;
  const connection = connectionStateFromCollectionValue(row.value);
  if (!connection || connection.connectionId !== scope.connectionId || connection.providerPluginId !== scope.providerPluginId
    || !connection.enabled || connection.deletionState !== 'none') return null;
  return projectProviderConnectionInput(connection);
}

function bindingPolicyFromCollectionValue(
  value: JsonValue,
): ConversationReconciliationBindingPolicyStateV1 | undefined {
  if (
    !isJsonRecord(value)
    || value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.binding
  ) return undefined;
  const row = value as unknown as ChannelStateBindingRecordV1;
  return {
    connectionId: row['connection-id'],
    enabled: row.payload.enabled,
    endpointAudience: row.payload.endpoint.audience,
    inputMode: row.payload.inputMode,
  };
}

async function readCollectionValues(
  context: PluginInvocationContext,
  query: Pick<PluginCollectionQuery<
    typeof CHANNEL_STATE_INDEX_ID.byKind | typeof CHANNEL_STATE_INDEX_ID.byConnectionKindV1
  >, 'index' | 'prefix' | 'prefixes'>,
): Promise<ReconciliationCollectionRead> {
  const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  const values: JsonValue[] = [];
  let cursor: string | undefined;

  for (;;) {
    const page = await collection.query({
      ...query,
      order: 'asc',
      limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
      ...(cursor === undefined ? {} : { cursor }),
    }, { signal: context.signal });
    values.push(...page.rows.map((row) => row.value));
    if (page.nextCursor === undefined) {
      return { values };
    }
    cursor = page.nextCursor;
  }
}

function fullSharedContentBindingConnectionId(
  value: JsonValue,
  expectedConnectionId?: string,
): string | undefined {
  if (
    !isJsonRecord(value)
    || value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.binding
  ) return undefined;
  const row = value as unknown as ChannelStateBindingRecordV1;
  const rowConnectionId = row['connection-id'];
  if (expectedConnectionId !== undefined && rowConnectionId !== expectedConnectionId) return undefined;
  const payload = row.payload;
  return payload.enabled
    && payload.endpoint.audience === 'shared'
    && (payload.inputMode === 'addressedMessages' || payload.inputMode === 'allAllowedMessages')
    ? rowConnectionId
    : undefined;
}

async function readSingleConnectionRow(
  context: PluginInvocationContext,
  connectionId: string,
): Promise<PersistedReconciliationConnectionState | undefined> {
  const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  if (typeof collection.get === 'function') {
    const stored = await collection.get(connectionId, { signal: context.signal });
    return stored == null ? undefined : connectionStateFromCollectionValue(stored.value);
  }
  const page = await collection.query({
    index: CHANNEL_STATE_INDEX_ID.byConnectionKindV1,
    prefix: [connectionId, CHANNEL_STATE_RECORD_KIND.connection],
    order: 'asc',
    limit: 1,
  }, { signal: context.signal });
  const first = page.rows[0];
  return first === undefined ? undefined : connectionStateFromCollectionValue(first.value);
}

async function hasFullSharedMessageContentBindingForConnection(
  context: PluginInvocationContext,
  connectionId: string,
): Promise<boolean> {
  const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  let cursor: string | undefined;
  let limit = 1;
  for (;;) {
    const page = await collection.query({
      index: CHANNEL_STATE_INDEX_ID.byConnectionKindV1,
      prefix: [connectionId, CHANNEL_STATE_RECORD_KIND.binding],
      order: 'asc',
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    }, { signal: context.signal });
    for (const row of page.rows) {
      if (fullSharedContentBindingConnectionId(row.value, connectionId) !== undefined) {
        return true;
      }
    }
    if (page.nextCursor === undefined) return false;
    cursor = page.nextCursor;
    limit = PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1;
  }
}

export function listConversationProviderConnectionsForCaller(input: Readonly<{
  caller: PluginInvocationCaller | undefined;
  connections: readonly ConversationReconciliationConnectionStateV1[];
  bindingPolicies: readonly ConversationReconciliationBindingPolicyStateV1[];
  pairing?: ConversationPairingManager;
}>): ConversationProviderConnectionsSnapshotV1 {
  const caller = input.caller;
  if (caller?.kind !== 'plugin') return reconciliationSnapshotMap([]);
  const origin = getSelfStampedPluginCallerExecutionOrigin(caller);
  if (origin === undefined) return reconciliationSnapshotMap([]);
  const callerRouting = getPluginMachineExecutionRouting(origin);

  const fullSharedContentConnectionIds = new Set<string>();
  for (const binding of input.bindingPolicies) {
    if (
      binding.enabled
      && binding.endpointAudience === 'shared'
      && (binding.inputMode === 'addressedMessages' || binding.inputMode === 'allAllowedMessages')
    ) {
      fullSharedContentConnectionIds.add(binding.connectionId);
    }
  }

  const snapshots: ConversationProviderConnectionReconciliationSnapshotV1[] = [];
  for (const connection of input.connections) {
    if (
      connection.providerPluginId !== caller.pluginId
      || connection.providerPluginId !== callerRouting.pluginId
      || !areConversationConnectionTransportOriginsEqual(callerRouting, connection.transportOrigin)
    ) continue;
    const derivedDemand = input.pairing?.requiresFullSharedMessageContent(connection.connectionId) === true
      || fullSharedContentConnectionIds.has(connection.connectionId);
    snapshots.push(projectReconciliationSnapshotForVerifiedConnection(connection, derivedDemand));
  }
  return reconciliationSnapshotMap(snapshots);
}

/**
 * An empty result intentionally conflates missing and caller-ineligible rows so a
 * provider cannot use this Action as a cross-materialization state oracle.
 */
export function readConversationProviderConnectionForCaller(input: Readonly<{
  caller: PluginInvocationCaller | undefined;
  connections: readonly ConversationReconciliationConnectionStateV1[];
  bindingPolicies: readonly ConversationReconciliationBindingPolicyStateV1[];
  connectionId: string;
  pairing?: ConversationPairingManager;
}>): ConversationProviderConnectionReadResultV1 {
  const connection = input.connections.find((candidate) => candidate.connectionId === input.connectionId);
  if (connection === undefined) return reconciliationSnapshotMap([]);
  const snapshot = projectReconciliationSnapshotForCaller(
    connection,
    input.caller,
    input.bindingPolicies,
    input.pairing,
  );
  return snapshot === undefined ? reconciliationSnapshotMap([]) : reconciliationSnapshotMap([snapshot]);
}

/**
 * C1's Action handler reads the canonical Account Collection on demand. The
 * caller provenance is host-stamped context, never a mutable Action selector.
 */
export async function listConversationProviderConnectionsForInvocation(
  _input: ConversationProviderConnectionsListInputV1,
  context: PluginInvocationContext,
  pairing?: ConversationPairingManager,
): Promise<ConversationProviderConnectionsSnapshotV1> {
  const caller = context.caller;
  if (caller?.kind !== 'plugin') return reconciliationSnapshotMap([]);
  const origin = getSelfStampedPluginCallerExecutionOrigin(caller);
  if (origin === undefined) return reconciliationSnapshotMap([]);
  const callerRouting = getPluginMachineExecutionRouting(origin);

  // Demand is a recoverable projection, not an Account-wide snapshot. Current
  // placement and each admission's authority checks remain authoritative.
  const { values: connectionValues } = await readCollectionValues(context, {
    index: CHANNEL_STATE_INDEX_ID.byKind,
    prefix: [CHANNEL_STATE_RECORD_KIND.connection],
  });
  const eligibleConnections: PersistedReconciliationConnectionState[] = [];
  const remainingDemandIds = new Set<string>();
  const fullSharedContentConnectionIds = new Set<string>();
  for (const value of connectionValues) {
    const connection = connectionStateFromCollectionValue(value);
    if (
      connection === undefined
      || connection.providerPluginId !== caller.pluginId
      || connection.providerPluginId !== callerRouting.pluginId
      || !areConversationConnectionTransportOriginsEqual(callerRouting, connection.transportOrigin)
    ) continue;
    eligibleConnections.push(connection);
    if (pairing?.requiresFullSharedMessageContent(connection.connectionId) === true) {
      fullSharedContentConnectionIds.add(connection.connectionId);
    } else {
      remainingDemandIds.add(connection.connectionId);
    }
  }
  if (eligibleConnections.length === 0) return reconciliationSnapshotMap([]);

  if (remainingDemandIds.size === 1) {
    const [onlyId] = remainingDemandIds;
    if (onlyId !== undefined && await hasFullSharedMessageContentBindingForConnection(context, onlyId)) {
      fullSharedContentConnectionIds.add(onlyId);
    }
  } else if (remainingDemandIds.size > 1) {
    const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
    const candidateIds = [...remainingDemandIds];
    for (let start = 0; start < candidateIds.length && remainingDemandIds.size > 0; start += PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1) {
      const batchIds = candidateIds
        .slice(start, start + PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1)
        .filter((id) => remainingDemandIds.has(id));
      if (batchIds.length === 0) continue;
      let batchRemaining = batchIds.length;
      const prefixes = batchIds.map((id) => [id, CHANNEL_STATE_RECORD_KIND.binding] as const);
      let cursor: string | undefined;
      for (;;) {
        const page = await collection.query({
          index: CHANNEL_STATE_INDEX_ID.byConnectionKindV1,
          prefixes,
          order: 'asc',
          limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
          ...(cursor === undefined ? {} : { cursor }),
        }, { signal: context.signal });
        for (const row of page.rows) {
          const demandingConnectionId = fullSharedContentBindingConnectionId(row.value);
          if (demandingConnectionId !== undefined && remainingDemandIds.delete(demandingConnectionId)) {
            fullSharedContentConnectionIds.add(demandingConnectionId);
            batchRemaining -= 1;
            if (batchRemaining === 0) break;
          }
        }
        if (batchRemaining === 0 || page.nextCursor === undefined) break;
        cursor = page.nextCursor;
      }
    }
  }

  const snapshots = reconciliationSnapshotMap(eligibleConnections.map((connection) => (
    projectReconciliationSnapshotForVerifiedConnection(
      connection,
      fullSharedContentConnectionIds.has(connection.connectionId),
    )
  )));
  return await withMessageSourceDemand(context, eligibleConnections, snapshots);
}

export async function readConversationProviderConnectionForInvocation(
  input: ConversationProviderConnectionReadInputV1,
  context: PluginInvocationContext,
  pairing?: ConversationPairingManager,
): Promise<ConversationProviderConnectionReadResultV1> {
  const caller = context.caller;
  if (caller?.kind !== 'plugin') return reconciliationSnapshotMap([]);
  const origin = getSelfStampedPluginCallerExecutionOrigin(caller);
  if (origin === undefined) return reconciliationSnapshotMap([]);
  const callerRouting = getPluginMachineExecutionRouting(origin);

  const connection = await readSingleConnectionRow(context, input.connectionId);
  if (
    connection === undefined
    || connection.connectionId !== input.connectionId
    || connection.providerPluginId !== caller.pluginId
    || connection.providerPluginId !== callerRouting.pluginId
    || !areConversationConnectionTransportOriginsEqual(callerRouting, connection.transportOrigin)
    || (input.webhookEndpointId !== undefined
      && (connection.transport.kind !== 'durablePush' || connection.transport.webhookEndpointId !== input.webhookEndpointId))
  ) {
    return reconciliationSnapshotMap([]);
  }

  const bindingRows = input.includeObservationBindings === true && input.webhookEndpointId !== undefined
    && connection.enabled && connection.deletionState === 'none'
    ? await readBindingsForConnection({ context, connectionId: connection.connectionId })
    : undefined;
  const derivedDemand = pairing?.requiresFullSharedMessageContent(connection.connectionId) === true
    || (bindingRows === undefined
      ? await hasFullSharedMessageContentBindingForConnection(context, connection.connectionId)
      : bindingRows.some(({ row }) => fullSharedContentBindingConnectionId(row.value, connection.connectionId) !== undefined));
  const snapshot = {
    ...projectReconciliationSnapshotForVerifiedConnection(connection, derivedDemand),
    ...(bindingRows === undefined ? {} : { bindings: projectInboundObservationBindings({ bindingRows }) }),
  };
  return await withMessageSourceDemand(context, [connection], reconciliationSnapshotMap([snapshot]));
}

/**
 * Caller admission above is the sole placement gate; source facts add only demand.
 * Unreadable sources leave the demand they would decide out of the result, and
 * the verified connections stay served.
 */
async function withMessageSourceDemand(
  context: PluginInvocationContext,
  connections: readonly PersistedReconciliationConnectionState[],
  snapshots: ConversationProviderConnectionsSnapshotV1,
): Promise<ConversationProviderConnectionsSnapshotV1> {
  const needsSourceDemand = Object.values(snapshots).filter(snapshot => snapshot.enabled && !snapshot.requiresFullSharedMessageContent);
  if (needsSourceDemand.length === 0) return snapshots;
  const connection = connections.find(candidate => candidate.connectionId === needsSourceDemand[0]!.connectionId)!;
  // A caller census has one provider and execution route. The contribution
  // point admits one contribution per provider, so list its sources once.
  const provider = await readCurrentProviderContributionForPersistedSelection({
    context: { targetedContributions: context.services.targetedContributions, signal: context.signal },
    providerPluginId: connection.providerPluginId,
    providerContributionSelection: connection.providerContributionSelection,
  });
  const operation = provider.operations.messageObservationSources;
  if (operation === undefined) return snapshots;
  let keys: ReadonlySet<string>;
  try {
    const { result } = await context.services.actions.executeAdmittedTargetedOperationWithExecutionOrigin(operation, {}, {
      signal: context.signal,
      expectedExecutionRouting: getConversationConnectionExecutionRouting(connection.transportOrigin, connection.providerPluginId),
    });
    keys = new Set(result.providerConnectionKeys);
  } catch (error) {
    if (context.signal.aborted) throw error;
    context.services.logger.warn('[Channels] message source demand is unknown', {
      providerPluginId: connection.providerPluginId, errorCode: isPluginError(error) ? error.code : 'unknown',
    });
    const undecided = new Set(needsSourceDemand);
    return reconciliationSnapshotMap(Object.values(snapshots).map(snapshot => {
      if (!undecided.has(snapshot)) return snapshot;
      const { requiresFullSharedMessageContent: _unknown, ...connectionFacts } = snapshot;
      return connectionFacts;
    }));
  }
  return reconciliationSnapshotMap(Object.values(snapshots).map(snapshot => keys.has(snapshot.providerConnectionKey)
    ? { ...snapshot, requiresFullSharedMessageContent: true }
    : snapshot));
}
