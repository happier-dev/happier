import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountCollectionMigration } from '@happier-dev/plugin-sdk/collections';
import { PluginMachineExecutionOriginV1Schema, getPluginMachineExecutionRouting } from '@happier-dev/plugin-sdk/actions';
import { arePluginMachineExecutionOriginsEqual } from '@happier-dev/plugin-sdk';
import { CHANNEL_DELIVERIES_COLLECTION_ID, CHANNEL_STATE_COLLECTION_ID } from '@happier-dev/plugin-sdk/protocol';
import { CHANNEL_STATE_INGRESS_SELECTOR_V1, ConversationProviderConnectionStopInputV1Schema, conversationConnectionWebhookSourceInstanceIdV1 } from '@happier-dev/channels-protocol/v1';

export { CHANNEL_DELIVERIES_COLLECTION_ID, CHANNEL_STATE_COLLECTION_ID };

/** Canonical Data contribution identifiers; never publish camelCase aliases. */
export const CHANNEL_STATE_MIGRATIONS_ARTIFACT_ID = 'channel-state-migrations';

export const CHANNEL_STATE_FIELD = {
  id: 'id',
  recordKind: CHANNEL_STATE_INGRESS_SELECTOR_V1.recordKindField,
  version: 'v',
  connectionId: 'connection-id',
  bindingId: 'binding-id',
  sessionId: 'session-id',
  heldBotId: 'held-bot-id',
  prBinding: 'pr-binding',
  prUpdateAt: 'pr-update-at',
  terminal: 'terminal',
  attention: 'attention',
  dueAt: 'due-at',
  createdAt: 'created-at',
  updatedAt: 'updated-at',
} as const;

export const CHANNEL_STATE_RECORD_KIND = {
  connection: 'connection',
  binding: CHANNEL_STATE_INGRESS_SELECTOR_V1.bindingRecordKind,
  pullRequestRelation: 'pull-request-relation',
  connectionIdentityKey: 'connection-identity-key',
  connectionReservation: 'connection-reservation',
  ingressObligation: CHANNEL_STATE_INGRESS_SELECTOR_V1.obligationRecordKind,
  ingressCensus: 'ingress-census',
  checkpoint: 'checkpoint',
  projectionFrontier: 'projection-frontier',
  sessionRotation: 'session-rotation',
} as const;

function isChannelStateJsonRecord(value: JsonValue | undefined): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Opaque host Session identity only; provider identities and content stay encrypted. */
export function channelStateSessionIdForTarget(target: JsonValue | undefined): string | undefined {
  if (!isChannelStateJsonRecord(target)) return undefined;
  const sessionId = target.kind === 'session' ? target.sessionId
    : target.kind === 'automation' && isChannelStateJsonRecord(target.scopedTrigger)
      ? target.scopedTrigger.sessionId : undefined;
  return typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : undefined;
}

/** Shared by lifecycle writers and V14→V15 migration; private bodies stay unopened at idle. */
export function withChannelStateDeleteFinalizationDueAt(
  value: Readonly<Record<string, JsonValue>>,
): Readonly<Record<string, JsonValue>> {
  if (value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.connection
    && value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.binding) return value;
  if (!isChannelStateJsonRecord(value.payload)) throw new Error('Channels delete selection requires a valid lifecycle payload.');
  const { [CHANNEL_STATE_FIELD.dueAt]: _previous, ...rest } = value;
  if (value.payload.deletionState !== 'finalizingDelete') return rest;
  const updatedAt = value[CHANNEL_STATE_FIELD.updatedAt];
  if (typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt) || updatedAt < 0) {
    throw new Error('Channels delete selection requires a valid lifecycle timestamp.');
  }
  // Cleanup is already due when finalization is committed. Reuse the existing
  // kind/due index; this projection selects candidates, never grants authority.
  return { ...rest, [CHANNEL_STATE_FIELD.dueAt]: updatedAt };
}

/** Shared by binding serializers and the forward migration; removes stale retarget metadata. */
export function withChannelStateSessionIdentity(
  value: Readonly<Record<string, JsonValue>>,
  target: JsonValue | undefined,
): Readonly<Record<string, JsonValue>> {
  const { [CHANNEL_STATE_FIELD.sessionId]: _previous, [CHANNEL_STATE_FIELD.prBinding]: _previousPrBinding, ...rest } = value;
  const sessionId = channelStateSessionIdForTarget(target);
  if (sessionId === undefined) return rest;
  const prBinding = value[CHANNEL_STATE_FIELD.recordKind] === CHANNEL_STATE_RECORD_KIND.binding
    && isChannelStateJsonRecord(value.payload) && value.payload.deletionState === 'none'
    && isChannelStateJsonRecord(target)
    && (isChannelStateJsonRecord(target.pullRequestLink)
      || (isChannelStateJsonRecord(target.scopedTrigger) && isChannelStateJsonRecord(target.scopedTrigger.pullRequest)));
  return { ...rest, [CHANNEL_STATE_FIELD.sessionId]: sessionId, ...(prBinding ? { [CHANNEL_STATE_FIELD.prBinding]: true } : {}) };
}

/** The Account PR index selects membership before decoding a private chat binding. */
export function migrateChannelStateV11ToV12(value: Readonly<Record<string, JsonValue>>): Readonly<Record<string, JsonValue>> {
  if (value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.binding) return value;
  if (!isChannelStateJsonRecord(value.payload)) throw new Error('Channels PR selector migration requires a valid binding payload.');
  return withChannelStateSessionIdentity(value, value.payload.target);
}

export function migrateChannelStateV10ToV11(value: Readonly<Record<string, JsonValue>>): Readonly<Record<string, JsonValue>> {
  if (value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.binding
    && value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.ingressObligation) return value;
  if (!isChannelStateJsonRecord(value.payload)) throw new Error('Channels Session selector migration requires a valid payload.');
  // An accepted input freezes the actually resolved Session (including /new).
  const accepted = value.payload.sessionInput;
  if (value[CHANNEL_STATE_FIELD.recordKind] === CHANNEL_STATE_RECORD_KIND.ingressObligation
    && isChannelStateJsonRecord(accepted)) {
    if (typeof accepted.sessionId !== 'string' || accepted.sessionId.length === 0) throw new Error('Channels accepted input has no resolved Session identity.');
    return withChannelStateSessionIdentity(value, { kind: 'session', sessionId: accepted.sessionId });
  }
  // Custody uses its own frozen target, never a lookup of today's binding.
  return withChannelStateSessionIdentity(value, value.payload.target);
}

/**
 * Pure target-artifact migration for DATA-EU7. Generic Data owns all source
 * reads, target staging, index readiness, and the authoritative cutover; this
 * callback transforms only the logical census shape it owns.
 */
export function migrateChannelStateV1ToV2(
  value: Readonly<Record<string, JsonValue>>,
): Readonly<Record<string, JsonValue>> {
  if (value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.ingressCensus) {
    return value;
  }
  const payload = value.payload;
  if (!isChannelStateJsonRecord(payload)) {
    throw new Error('A V1 ingress census must contain an object payload.');
  }
  return {
    ...value,
    [CHANNEL_STATE_FIELD.attention]: false,
    payload: { ...payload, conflict: null, compacted: null },
  };
}

function removeProviderSelectionGeneration(value: JsonValue | undefined): Readonly<Record<string, JsonValue>> {
  if (!isChannelStateJsonRecord(value)) {
    throw new Error('A V2 provider contribution selection must be an object.');
  }
  const { immutableGenerationId: _retired, ...stableSelection } = value;
  return stableSelection;
}

/**
 * Contracts Channels persistence to stable contribution identity. Generation
 * is executable currentness owned by the host snapshot and must not strand an
 * otherwise-current connection after slot replacement or daemon restart.
 */
export function migrateChannelStateV2ToV3(
  value: Readonly<Record<string, JsonValue>>,
): Readonly<Record<string, JsonValue>> {
  const payload = value.payload;
  if (!isChannelStateJsonRecord(payload)) return value;
  if (value[CHANNEL_STATE_FIELD.recordKind] === CHANNEL_STATE_RECORD_KIND.connection) {
    const pendingOldTransportStop = payload.pendingOldTransportStop;
    return {
      ...value,
      payload: {
        ...payload,
        providerContributionSelection: removeProviderSelectionGeneration(
          payload.providerContributionSelection,
        ),
        ...(isChannelStateJsonRecord(pendingOldTransportStop)
          ? {
            pendingOldTransportStop: {
              ...pendingOldTransportStop,
              providerContributionSelection: removeProviderSelectionGeneration(
                pendingOldTransportStop.providerContributionSelection,
              ),
            },
          }
          : {}),
      },
    };
  }
  if (value[CHANNEL_STATE_FIELD.recordKind] === CHANNEL_STATE_RECORD_KIND.ingressObligation) {
    const target = payload.target;
    if (!isChannelStateJsonRecord(target) || target.kind !== 'event') return value;
    return {
      ...value,
      payload: {
        ...payload,
        target: {
          ...target,
          providerContributionSelection: removeProviderSelectionGeneration(
            target.providerContributionSelection,
          ),
        },
      },
    };
  }
  return value;
}

function migrateChannelDeliveriesV2ToV3(
  value: Readonly<Record<string, JsonValue>>,
): Readonly<Record<string, JsonValue>> {
  const payload = value.payload;
  if (!isChannelStateJsonRecord(payload) || typeof payload.content !== 'string') return value;
  return { ...value, payload: { ...payload, content: { text: payload.content } } };
}

/** Forward-only V7 custody contraction; generic Data owns admission and cutover. */
export function migrateChannelStateV7ToV8(value: Readonly<Record<string, JsonValue>>): Readonly<Record<string, JsonValue>> {
  const payload = value.payload;
  if (!isChannelStateJsonRecord(payload)) return value;
  function placement(origin: JsonValue | undefined, providerPluginId: JsonValue | undefined) {
    const parsed = PluginMachineExecutionOriginV1Schema.parse(origin);
    const routing = getPluginMachineExecutionRouting(parsed);
    if (routing.pluginId !== providerPluginId) throw new Error('V7 Channels origin disagrees with its provider plugin.');
    return { serverIdentityId: routing.serverIdentityId, machineId: routing.machineId };
  }
  if (value[CHANNEL_STATE_FIELD.recordKind] === CHANNEL_STATE_RECORD_KIND.ingressObligation) {
    const target = payload.target;
    if (!isChannelStateJsonRecord(target) || target.kind !== 'event') return value;
    return { ...value, payload: { ...payload, target: { ...target, executionOrigin: placement(target.executionOrigin, target.providerPluginId) } } };
  }
  if (value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.connection) return value;
  const transportOrigin = placement(payload.transportOrigin, payload.providerPluginId);
  const pending = payload.pendingOldTransportStop;
  if (pending === null) return { ...value, payload: { ...payload, transportOrigin } };
  if (!isChannelStateJsonRecord(pending) || !isChannelStateJsonRecord(pending.predecessorCheckpointedPollInvocation)) {
    throw new Error('V7 Channels connection has malformed predecessor custody.');
  }
  const oldPlacement = placement(pending.transportOrigin, payload.providerPluginId);
  const predecessorPlacement = placement(pending.predecessorCheckpointedPollInvocation.transportOrigin, payload.providerPluginId);
  if (!arePluginMachineExecutionOriginsEqual(
    PluginMachineExecutionOriginV1Schema.parse(pending.transportOrigin),
    PluginMachineExecutionOriginV1Schema.parse(pending.predecessorCheckpointedPollInvocation.transportOrigin),
  )) {
    throw new Error('V7 Channels predecessor invocation disagrees with old transport custody.');
  }
  if (pending.predecessorTransportKind === 'durablePush' && pending.endpointRetarget === 'pending') {
    const stop = ConversationProviderConnectionStopInputV1Schema.parse(pending.stopRequest);
    const transport = payload.transport;
    const origin = PluginMachineExecutionOriginV1Schema.parse(payload.transportOrigin);
    const predecessor = pending.predecessorCheckpointedPollInvocation;
    if (stop.reason !== 'transfer' || typeof pending.acceptedPossibleLoss !== 'boolean' || payload.deletionState !== 'none'
      || stop.connectionId !== value.id || value[CHANNEL_STATE_FIELD.connectionId] !== value.id
      || typeof predecessor.authorityEpoch !== 'number' || !Number.isSafeInteger(predecessor.authorityEpoch)
      || predecessor.authorityEpoch < 1 || predecessor.authorityEpoch >= Number.MAX_SAFE_INTEGER
      || predecessor.authorityEpoch + 1 !== stop.authorityEpoch
      || typeof predecessor.connectionRevision !== 'number' || !Number.isSafeInteger(predecessor.connectionRevision) || predecessor.connectionRevision < 1
      || typeof payload.authorityEpoch !== 'number' || !Number.isSafeInteger(payload.authorityEpoch)
      || (pending.acceptedPossibleLoss ? payload.authorityEpoch <= stop.authorityEpoch : stop.authorityEpoch !== payload.authorityEpoch)
      || !isChannelStateJsonRecord(transport) || transport.kind !== 'durablePush'
      || !isChannelStateJsonRecord(transport.webhookContributionRef) || transport.webhookContributionRef.pluginId !== payload.providerPluginId
      || transport.webhookSourceInstanceId !== conversationConnectionWebhookSourceInstanceIdV1(stop.connectionId)
      || !('materializationRef' in origin)) throw new Error('V7 Channels endpoint-retarget custody is incoherent.');
    return { ...value, payload: { ...payload, transportOrigin, pendingOldTransportStop: {
      kind: 'endpointRetarget', webhookEndpointId: transport.webhookEndpointId!, webhookContributionRef: transport.webhookContributionRef!,
      webhookSourceInstanceId: transport.webhookSourceInstanceId!, targetMaterialization: origin.materializationRef,
      transferAuthorityEpoch: payload.authorityEpoch,
    } } };
  }
  return { ...value, payload: { ...payload, transportOrigin, pendingOldTransportStop: {
    ...pending, transportOrigin: oldPlacement,
    predecessorCheckpointedPollInvocation: { ...pending.predecessorCheckpointedPollInvocation, transportOrigin: predecessorPlacement },
  } } };
}

/** Retain the reviewed SHA without re-reading native state or changing send custody. */
export function migrateChannelStateV16ToV17(value: Readonly<Record<string, JsonValue>>): Readonly<Record<string, JsonValue>> {
  if (value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.ingressObligation
    || !isChannelStateJsonRecord(value.payload) || value.payload.kind !== 'configuredFix') return value;
  const request = value.payload.request;
  if (!isChannelStateJsonRecord(request) || !('head' in request)) return value;
  // The admitted V16 schema requires a nonempty SHA. Never invent one if an
  // invalid source bypasses that boundary; Data reports its typed invalid value.
  if (!isChannelStateJsonRecord(request.head) || typeof request.head.sha !== 'string' || request.head.sha.length === 0) {
    throw new Error('V16 Channels configured-Fix custody has no reviewed SHA.');
  }
  const { head, ...retainedRequest } = request;
  return { ...value, payload: { ...value.payload, request: { ...retainedRequest, expectedHeadSha: head.sha } } };
}

export const CHANNEL_COLLECTION_MIGRATIONS = {
  [CHANNEL_STATE_COLLECTION_ID]: [{
    id: 'channel-state-v1-to-v2',
    fromSchemaVersion: 1,
    toSchemaVersion: 2,
    migrate: migrateChannelStateV1ToV2,
  }, {
    id: 'channel-state-v2-to-v3',
    fromSchemaVersion: 2,
    toSchemaVersion: 3,
    migrate: migrateChannelStateV2ToV3,
  }, {
    id: 'channel-state-v3-to-v4',
    fromSchemaVersion: 3,
    toSchemaVersion: 4,
    // Retained v3 declarations embedded the old contribution identity schema.
    // Reuse its migration; preserve materialized transport authority verbatim.
    // Candidate validation refuses source-custody origins instead of inventing authority.
    migrate: migrateChannelStateV2ToV3,
  }, {
    id: 'channel-state-v4-to-v5',
    fromSchemaVersion: 4,
    toSchemaVersion: 5,
    // Router targets, attachment descriptors and optional poll/binding facts
    // expand the retained state schema; existing logical rows need no rewrite.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v5-to-v6',
    fromSchemaVersion: 5,
    toSchemaVersion: 6,
    // Freshness bounds widened inside the strict record union. Data cannot
    // prove same-version allOf/oneOf widening; every retained row stays valid.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v6-to-v7',
    fromSchemaVersion: 6,
    toSchemaVersion: 7,
    // Exact source custody joins the canonical execution-origin union. The
    // strict retained materialized rows need no rewrite or invented authority.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v7-to-v8',
    fromSchemaVersion: 7,
    toSchemaVersion: 8,
    migrate: migrateChannelStateV7ToV8,
  }, {
    id: 'channel-state-v8-to-v9',
    fromSchemaVersion: 8,
    toSchemaVersion: 9,
    migrate: (value, context) => {
      if (value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.connection) return value;
      if (!isChannelStateJsonRecord(value.payload)) throw new Error('V8 Channels connection has malformed payload.');
      return { ...value, payload: { ...value.payload, configurationRevision: context.currentRevision } };
    },
  }, {
    id: 'channel-state-v9-to-v10',
    fromSchemaVersion: 9,
    toSchemaVersion: 10,
    // Optional native-limit formatting widens a branch of the strict row
    // union. Data requires a versioned update; retained logical rows are valid.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v10-to-v11',
    fromSchemaVersion: 10,
    toSchemaVersion: 11,
    migrate: migrateChannelStateV10ToV11,
  }, {
    id: 'channel-state-v11-to-v12',
    fromSchemaVersion: 11,
    toSchemaVersion: 12,
    migrate: migrateChannelStateV11ToV12,
  }, {
    id: 'channel-state-v12-to-v13',
    fromSchemaVersion: 12,
    toSchemaVersion: 13,
    // Data prepares the new configuration-only index; logical rows stay intact.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v13-to-v14',
    fromSchemaVersion: 13,
    toSchemaVersion: 14,
    // Configured Fix adds a cause to existing input custody; retained rows stay valid.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v14-to-v15',
    fromSchemaVersion: 14,
    toSchemaVersion: 15,
    migrate: withChannelStateDeleteFinalizationDueAt,
  }, {
    id: 'channel-state-v15-to-v16',
    fromSchemaVersion: 15,
    toSchemaVersion: 16,
    // Optional PR fix-resolution evidence changes the nested strict union.
    // Data prepares its new contract; retained logical rows stay intact.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v16-to-v17',
    fromSchemaVersion: 16,
    toSchemaVersion: 17,
    migrate: migrateChannelStateV16ToV17,
  }, {
    id: 'channel-state-v17-to-v18',
    fromSchemaVersion: 17,
    toSchemaVersion: 18,
    // Session send fanout now admits optional Action effect evidence. The
    // embedded strict union needs a new contract; retained custody is unchanged.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v18-to-v19',
    fromSchemaVersion: 18,
    toSchemaVersion: 19,
    // Retired checkpoint counters and authority fields stay readable. Adopt
    // the current writer contract without transforming retained rows.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v19-to-v20',
    fromSchemaVersion: 19,
    toSchemaVersion: 20,
    migrate: (value) => value,
  }, {
    id: 'channel-state-v20-to-v21',
    fromSchemaVersion: 20,
    toSchemaVersion: 21,
    // Same validation; reused subschemas move under `$defs`. Rows are unchanged.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v21-to-v22',
    fromSchemaVersion: 21,
    toSchemaVersion: 22,
    // Unclassified PR captures retain a due time for interrupted-batch recovery.
    // Widen the strict state union without changing existing custody rows.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v22-to-v23',
    fromSchemaVersion: 22,
    toSchemaVersion: 23,
    // Embedded Action schemas changed under V22. Data validates retained rows
    // against the new contract before promoting; custody values stay intact.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v23-to-v24',
    fromSchemaVersion: 23,
    toSchemaVersion: 24,
    // Held Send receipts can now retain an optional cause. Existing rows stay intact.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v24-to-v25',
    fromSchemaVersion: 24,
    toSchemaVersion: 25,
    // Native Workflow refusal codes extend terminal attention. Retained rows keep their facts.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v25-to-v26',
    fromSchemaVersion: 25,
    toSchemaVersion: 26,
    // The embedded configured-Fix failure cause gained optional launch-path identity.
    // Data can validate both retained v25 digests without changing custody.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v26-to-v27',
    fromSchemaVersion: 26,
    toSchemaVersion: 27,
    // Retained bindings have no recorded attachment origin.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v27-to-v28',
    fromSchemaVersion: 27,
    toSchemaVersion: 28,
    // The optional configured-Fix diagnostic leaves retained rows valid.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v28-to-v29',
    fromSchemaVersion: 28,
    toSchemaVersion: 29,
    // Optional thread recovery receipts and custody leave retained rows valid.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v29-to-v30',
    fromSchemaVersion: 29,
    toSchemaVersion: 30,
    // The terminal reason vocabulary widens without changing existing custody rows.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v30-to-v31',
    fromSchemaVersion: 30,
    toSchemaVersion: 31,
    // Both v30 writers persisted the resolved Session ID. Only the
    // declaration of the unused selector branches differed.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v31-to-v32',
    fromSchemaVersion: 31,
    toSchemaVersion: 32,
    migrate: (value) => value,
  }, {
    id: 'channel-state-v32-to-v33',
    fromSchemaVersion: 32,
    toSchemaVersion: 33,
    // Configured-Fix causes widen without a rewrite. Only connections
    // carrying the retired stop envelope change in this migration.
    migrate: (value) => {
      const payload = value.payload;
      if (value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.connection
        || !isChannelStateJsonRecord(payload) || payload.pendingOldTransportStop === null) return value;
      return { ...value, payload: { ...payload, pendingOldTransportStop: null } };
    },
  }, {
    id: 'channel-state-v33-to-v34',
    fromSchemaVersion: 33,
    toSchemaVersion: 34,
    // Optional binding and admitted input profile references require no data rewrite.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v34-to-v35',
    fromSchemaVersion: 34,
    toSchemaVersion: 35,
    // These rows already withdrew authority. Schedule their remaining cleanup
    // using the same selector as a current Delete without changing the generation.
    migrate: (value) => {
      const payload = value.payload;
      if (value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.connection
        || !isChannelStateJsonRecord(payload) || payload.deletionState !== 'pendingStopReconciliation') return value;
      return withChannelStateDeleteFinalizationDueAt({
        ...value,
        payload: { ...payload, deletionState: 'finalizingDelete' },
      });
    },
  }, {
    id: 'channel-state-v35-to-v36',
    fromSchemaVersion: 35,
    toSchemaVersion: 36,
    // Account-only PR links add one row kind to the existing relation index.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v36-to-v37',
    fromSchemaVersion: 36,
    toSchemaVersion: 37,
    migrate: (value) => {
      if (value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.pullRequestRelation) return value;
      const { [CHANNEL_STATE_FIELD.attention]: _attention, [CHANNEL_STATE_FIELD.dueAt]: _dueAt, ...relation } = value;
      return relation;
    },
  }, {
    id: 'channel-state-v37-to-v38',
    fromSchemaVersion: 37,
    toSchemaVersion: 38,
    // Existing receipts remain valid when the optional Session start failure is admitted.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v38-to-v39',
    fromSchemaVersion: 38,
    toSchemaVersion: 39,
    // Every retained start failure is also valid without the copied reason lists.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v39-to-v40',
    fromSchemaVersion: 39,
    toSchemaVersion: 40,
    // Existing bindings retain automatic replies by omitting the new policy field.
    migrate: (value) => value,
  }, {
    id: 'channel-state-v40-to-v41',
    fromSchemaVersion: 40,
    toSchemaVersion: 41,
    // Existing Watches inherit their Session's admitted rounds.
    migrate: (value) => value,
  }],
  [CHANNEL_DELIVERIES_COLLECTION_ID]: [{
    id: 'channel-deliveries-v1-to-v2',
    fromSchemaVersion: 1,
    toSchemaVersion: 2,
    migrate: (value) => value,
  }, {
    id: 'channel-deliveries-v2-to-v3',
    fromSchemaVersion: 2,
    toSchemaVersion: 3,
    // Retained text becomes the canonical content object. Compacted nulls,
    // structured content, custody identity and provider evidence stay intact.
    migrate: migrateChannelDeliveriesV2ToV3,
  }, {
    id: 'channel-deliveries-v3-to-v4',
    fromSchemaVersion: 3,
    toSchemaVersion: 4,
    // Unknown-outcome recovery may retain its original claimed attempt. Data
    // adopts the widened strict union; existing rows require no transformation.
    migrate: (value) => value,
  }, {
    id: 'channel-deliveries-v4-to-v5',
    fromSchemaVersion: 4,
    toSchemaVersion: 5,
    // Current writers omit retired fields; retained readers accept them. This
    // contract adoption must not rewrite retained delivery custody.
    migrate: (value) => value,
  }, {
    id: 'channel-deliveries-v5-to-v6',
    fromSchemaVersion: 5,
    toSchemaVersion: 6,
    // Adopt the terminal/update-time index without rewriting delivery custody.
    migrate: (value) => value,
  }, {
    id: 'channel-deliveries-v6-to-v7',
    fromSchemaVersion: 6,
    toSchemaVersion: 7,
    migrate: (value) => value,
  }, {
    id: 'channel-deliveries-v7-to-v8',
    fromSchemaVersion: 7,
    toSchemaVersion: 8,
    // Adopt the owner/update-time index without rewriting delivery custody.
    migrate: (value) => value,
  }, {
    id: 'channel-deliveries-v8-to-v9',
    fromSchemaVersion: 8,
    toSchemaVersion: 9,
    migrate: (value) => value,
  }],
} satisfies Readonly<Record<string, readonly PluginAccountCollectionMigration[]>>;
