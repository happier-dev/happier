import { createConversationOutwardDeliverySupervisorRuntime } from './outwardDeliverySupervisorRuntime.js';
import type { PluginMachineExecutionRoutingV1 } from '@happier-dev/plugin-sdk/actions';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/plugin-sdk/collections';

import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_FIELD,
  CHANNEL_STATE_INDEX_ID,
  CHANNEL_STATE_RECORD_KIND,
} from './collections.js';
import { requireChannelsAccountStorage } from './requiredAccountStorage.js';
import { areConversationConnectionTransportOriginsEqual } from './connectionLifecycle.js';
import { hasCurrentConversationExecutionPlacement, isConversationConnectionPlacedForInvocation } from './reconciliation.js';
import { asChannelStateRow, readConversationConnectionUpdateRow } from './accountLocalBindingPolicy.js';
import {
  classifySupervisorFailure,
  isInactiveSupervisorCollectionFailure,
} from './supervisorFailure.js';
import {
  acceptConversationPermissionWaitOutwardDelivery,
  createConversationOutwardDeliveryCollectionScanner,
  createConversationOutwardDeliveryCollectionStore,
  readConversationPermissionWaitMediationSource,
  redriveConversationOutwardDelivery,
  type ConversationOutwardDeliveryRecord,
  type ConversationOutwardDeliveryResult,
  type ConversationOutwardDeliveryRecoveryResult,
  type ConversationPermissionWaitMediationSource,
} from './outwardDelivery.js';
import {
  deliverConversationSessionProjectionOutwardDelivery,
  redriveConversationOutwardDeliveryThroughProviderAction,
  reconcileConversationOutwardDeliveryAttemptThroughProviderAction,
} from './outwardDeliveryProviderActions.js';
import { finalizeConversationConnectionDeletesForInvocation } from './management.js';
import { finishStartedConversationBinding } from './conversationStart.js';
import { ConversationProviderContributionNotCurrentError, readCurrentProviderContributionForPersistedSelection } from './providerContributions.js';
import { continueConversationAfterEmptyReply, readConversationSessionInputReplyRelations, markConversationSessionInputRepliesProjected } from './ingress.js';
import { hasPendingConversationThreadBinding, isConversationDeliveryAutomaticTerminal, type ConversationDeliveryCustody } from './deliveryCustody.js';
import {
  readConversationPendingPermissions,
  type ConversationPendingPermissionProjection,
} from './permissionMediation.js';
import {
  createConversationSessionProjectionCollectionStore,
  type ConversationSessionProjectionSkippedAssistantItem,
  hasConversationInputOriginFromBinding,
  projectConversationSessionTranscriptPage,
} from './sessionProjection.js';
import { projectConversationDiscussionPage } from './discussionProjection.js';
import { createSessionStatusProjection, type SessionStatusTarget } from './sessionStatusProjection.js';

const RECONCILIATION_INTERVAL_MS = 1_000;
const OUTWARD_DELIVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
/**
 * One outward wake reads exactly one Account Collection page of durable work.
 *
 * The query page bound is the real ceiling here, not the binding quota: a wake
 * budget above it produces a page size the canonical Collection wire rejects,
 * which silently turned every recovery and retention scan into
 * `storageUnavailable`. The existing generation-local cursor carries whatever
 * this page did not cover into the next wake, so no second scan loop, worker,
 * or queue is needed to drain a backlog.
 */
const MAX_DELIVERIES_PER_WAKE = PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1;

type Clock = Readonly<{
  now(): number;
  sleep(delayMs: number, signal: AbortSignal): Promise<void>;
}>;

type JsonRecord = Readonly<Record<string, JsonValue>>;

type PermissionWaitMediationSnapshot = Readonly<{
  source: ConversationPermissionWaitMediationSource;
  pendingRequestKeys: ReadonlySet<string>;
}>;


/**
 * The one generation-local retention pass, carried between wakes.
 *
 * The terminal/update-time index selects only expired rows. `cutoff` stays
 * fixed while `cursor` continues a pass, as Collection cursors bind to the
 * query range. One future row supplies the finished pass's next deadline.
 *
 * `notBefore` is the exact wall clock at which that answer can first change:
 * the earliest terminal-entry `updatedAt` the finished pass retained plus the
 * retention window. An empty pass parks until a terminal-index invalidation;
 * failed retirement instead uses the existing recovery interval. No deadline
 * is invented for empty terminal history.
 */
export type ConversationOutwardRetentionSweepState = Readonly<{
  cursor?: string;
  cutoff?: number;
  notBefore?: number;
  earliestRetainedAt?: number;
}>;

export type ConversationOutwardDeliveryCycleOptions = Readonly<{
  context: BackgroundServiceContext;
  now?: () => number;
  deliveryCursor?: string;
  retentionSweep?: ConversationOutwardRetentionSweepState;
  createAttemptId?: () => string;
  /** Omitted for structural discovery; delivery-only wakes supply an empty list. */
  bindingIds?: readonly string[];
  /** Physical state rows that may represent bindings or their connections. */
  changedStateRowIds?: readonly string[];
  /** Defaults to true for direct cycle callers; false on transcript-only wakes. */
  runDeleteFinalization?: boolean;
  /** Defaults to true for direct cycle callers; false on transcript-only wakes. */
  runDeliveryScan?: boolean;
  observeSession?: (sessionId: string, bindingId: string, target?: SessionStatusTarget) => Promise<void>;
  observeDiscussion?: (discussionId: string, bindingId: string) => void;
  observePendingIngress?: (rowId: string) => void;
  sessionStatus?: ReturnType<typeof createSessionStatusProjection>;
  sessionActivity?: (sessionId: string) => 'active' | 'idle' | 'stopped' | undefined;
  /** Activation-owned work; omitted by finite callers that await the whole cycle. */
  scheduleWork?: (
    key: readonly ['binding' | 'custody', string],
    work: () => Promise<Pick<ConversationOutwardDeliveryCycleResult, 'nextWakeAt' | 'nextBindingIds' | 'hasPendingRetainedDeliveries'>>,
    demand: Readonly<{ projectBinding: boolean; hasRetainedRows: boolean }>,
  ) => void;
}>;

export type ConversationOutwardDeliveryCycleResult = Readonly<{
  nextDeliveryCursor?: string;
  nextRetentionSweep?: ConversationOutwardRetentionSweepState;
  nextWakeAt?: number;
  nextBindingIds?: readonly string[] | 'all';
  hasPendingDeletes?: boolean;
  hasPendingRetainedDeliveries?: boolean;
}>;

export type ConversationOutwardDeliverySupervisorOptions = Readonly<{
  clock?: Clock;
  reconciliationIntervalMs?: number;
  runCycle?: (
    input: ConversationOutwardDeliveryCycleOptions,
  ) => Promise<ConversationOutwardDeliveryCycleResult>;
}>;

export type ConversationOutwardDeliverySupervisor = Readonly<{
  run(context: BackgroundServiceContext): Promise<void>;
  dispose(): Promise<void>;
}>;

function earliestRetentionDeadlineAnchor(
  carried: number | undefined,
  candidate: number | undefined,
): number | undefined {
  if (candidate === undefined) return carried;
  return carried === undefined ? candidate : Math.min(carried, candidate);
}

/**
 * A page that carried the pass to its end turns the earliest anchor it saw
 * into the wall clock at which the next page could first reclaim anything;
 * any other page just carries its keyset position and that anchor forward.
 */
function advanceRetentionSweep(input: Readonly<{
  scanned: Readonly<{ nextCursor?: string }>;
  cutoff: number;
  earliestRetainedAt: number | undefined;
}>): ConversationOutwardRetentionSweepState {
  if (input.scanned.nextCursor !== undefined) {
    return {
      cursor: input.scanned.nextCursor,
      cutoff: input.cutoff,
      ...(input.earliestRetainedAt === undefined ? {} : { earliestRetainedAt: input.earliestRetainedAt }),
    };
  }
  if (input.earliestRetainedAt === undefined) return {};
  return {
    notBefore: input.earliestRetainedAt + OUTWARD_DELIVERY_RETENTION_MS,
  };
}

function isJsonRecord(value: JsonValue): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function bindingIdentityFromRow(
  value: JsonValue,
  rowId: string,
): Readonly<{ bindingId: string; connectionId: string }> | undefined {
  if (!isJsonRecord(value) || !isJsonRecord(value.payload)) return undefined;
  if (
    value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.binding
    || value[CHANNEL_STATE_FIELD.id] !== rowId
    || value[CHANNEL_STATE_FIELD.bindingId] !== rowId
    || value.payload.enabled !== true
    || value.payload.deletionState !== 'none'
  ) return undefined;
  const connectionId = value[CHANNEL_STATE_FIELD.connectionId];
  return typeof connectionId === 'string' ? { bindingId: rowId, connectionId } : undefined;
}

function bindingConnectionIdFromRow(value: JsonValue, rowId: string): string | undefined {
  return bindingIdentityFromRow(value, rowId)?.connectionId;
}

type OutwardDeliveryWorkFailureBoundary =
  | 'delete-finalization'
  | 'delivery-scan'
  | 'delivery-retention'
  | 'delivery-operation'
  | 'automation-reply-receipt'
  | 'binding-discovery'
  | 'permission-mediation'
  | 'transcript-projection';

function logOutwardDeliverySupervisorWorkFailure(
  context: BackgroundServiceContext,
  boundary: OutwardDeliveryWorkFailureBoundary,
  identifiers?: Readonly<{
    connectionId?: string;
    bindingId?: string;
    error?: unknown;
    outcome?: Readonly<{ code: string; retryable: boolean; informational: boolean }>;
    attemptSettlement?: JsonRecord;
    skippedAssistantItem?: ConversationSessionProjectionSkippedAssistantItem;
    failureCause?: ReturnType<typeof classifySupervisorFailure>;
  }>,
): void {
  // Cancellation cannot erase a provider result that already crossed the boundary.
  if (context.signal.aborted && identifiers?.attemptSettlement === undefined) return;
  if (isInactiveSupervisorCollectionFailure(identifiers?.error)) return;
  const informational = identifiers?.outcome?.informational === true;
  context.services.logger[informational ? 'info' : 'warn'](
    informational ? '[Channels] outward delivery supervisor work completed' : '[Channels] outward delivery supervisor work failed',
    {
      boundary,
      ...(classifySupervisorFailure(identifiers?.error) ?? {}),
      ...(identifiers?.outcome === undefined ? {} : {
        code: identifiers.outcome.code,
        retryable: identifiers.outcome.retryable,
      }),
      ...(identifiers?.connectionId === undefined ? {} : { connectionId: identifiers.connectionId }),
      ...(identifiers?.bindingId === undefined ? {} : { bindingId: identifiers.bindingId }),
      ...identifiers?.skippedAssistantItem,
      ...identifiers?.attemptSettlement,
      ...(identifiers?.failureCause === undefined ? {} : { failureCause: identifiers.failureCause }),
    },
  );
}

function logOutwardDeliverySupervisorDeliveryOutcome(
  context: BackgroundServiceContext,
  boundary: 'delivery-operation' | 'transcript-projection',
  identifiers: Readonly<{ connectionId?: string; bindingId?: string }>,
  result: ConversationOutwardDeliveryResult | ConversationOutwardDeliveryRecoveryResult,
  retryable: boolean,
): boolean {
  if (result.kind === 'notAttempted' && result.reason === 'keyCopyNotAccountMade') return false;
  if (result.kind === 'settled' && result.attemptSettlement === undefined) return false;
  const settlement = 'attemptSettlement' in result ? result.attemptSettlement : undefined;
  const providerResult = settlement?.providerResult;
  const prefix = boundary === 'transcript-projection' ? 'channels_projection_' : 'channels_delivery_';
  const code = `${prefix}${'reason' in result ? result.reason
    : 'custody' in result ? result.custody.state : result.kind}`;
  logOutwardDeliverySupervisorWorkFailure(context, boundary, {
    ...identifiers,
    failureCause: 'failureCause' in result ? result.failureCause : settlement?.failureCause,
    outcome: { code, retryable, informational: result.kind === 'retired'
      || (result.kind === 'notAttempted' && result.reason === 'notDue')
      || (result.kind === 'settled' && result.custody.state === 'delivered') },
    ...(settlement === undefined || providerResult === undefined || !('custody' in result) ? {} : {
      attemptSettlement: {
        custodyId: settlement.custodyId,
        attemptCount: result.custody.attemptCount,
        settledState: result.custody.state,
        settlementStatus: result.kind,
        providerOperation: settlement.operation,
        providerResultKind: providerResult.kind,
        ...(providerResult.kind === 'notReady' ? { providerResultCode: providerResult.reason } : {}),
        ...(providerResult.kind === 'notDelivered' ? { providerRetry: providerResult.retry } : {}),
        ...(providerResult.kind === 'endpointArchived' ? { providerRecovery: providerResult.recovery } : {}),
        ...(result.custody.retryNotBefore === undefined ? {} : { retryNotBefore: result.custody.retryNotBefore }),
      },
    }),
  });
  return true;
}

async function reportConfirmedAutomationReply(
  context: BackgroundServiceContext,
  record: ConversationOutwardDeliveryRecord,
  result: ConversationOutwardDeliveryResult | ConversationOutwardDeliveryRecoveryResult,
): Promise<void> {
  const { source } = record.obligation;
  const report = context.services.reportAutomationReplyDelivered;
  if (!report || source.kind !== 'automationResult' || result.kind !== 'settled'
    || result.custody.state !== 'delivered' || result.attemptSettlement?.providerResult.kind !== 'delivered') return;
  try {
    await report({ runId: source.automationRunId, handoffId: source.resultId });
  } catch (error) {
    // The provider confirmation is already durable. A status write cannot reopen delivery custody.
    logOutwardDeliverySupervisorWorkFailure(context, 'automation-reply-receipt', {
      connectionId: record.obligation.connectionId, bindingId: record.obligation.bindingId, error,
    });
  }
}

function defaultAttemptId(): string {
  return `channels:outward-attempt:v1:${globalThis.crypto.randomUUID()}`;
}

function permissionWaitRequestIdentityKey(input: Readonly<{
  sessionId: string;
  turnId: string;
  requestId: string;
}>): string {
  // This is generation-local lookup state only. JSON arrays preserve the
  // complete tuple without giving a delimiter any identity semantics.
  return JSON.stringify([input.sessionId, input.turnId, input.requestId]);
}

function matchesPermissionWaitMediationSource(
  record: ConversationOutwardDeliveryRecord,
  source: ConversationPermissionWaitMediationSource,
): boolean {
  if (record.obligation.source.kind !== 'permissionWait'
    || record.obligation.bindingId === undefined
    || record.obligation.connectionId !== source.connectionId
    || record.obligation.bindingId !== source.bindingId
    || record.obligation.source.sessionId !== source.sessionId) return false;
  return true;
}

function isUnattemptedPermissionWait(record: ConversationOutwardDeliveryRecord): boolean {
  return record.custody.state === 'ready' && record.custody.attemptCount === 0;
}

type DiscoveredBindingStateRow = Readonly<{
  bindingRow: NonNullable<ReturnType<typeof asChannelStateRow>>;
  connectionRow: NonNullable<ReturnType<typeof asChannelStateRow>>;
  connectionId: string;
}>;

async function readCurrentBindings(
  context: BackgroundServiceContext,
  readCycleRouting?: () => Promise<PluginMachineExecutionRoutingV1 | null>,
): Promise<Readonly<{
  bindingIds: readonly string[];
  discoveredRows: ReadonlyMap<string, DiscoveredBindingStateRow>;
}>> {
  const cycleRouting = readCycleRouting !== undefined
    ? await readCycleRouting()
    : await context.services.actions?.getCurrentExecutionRouting?.({ signal: context.signal }) ?? null;
  if (cycleRouting === null || context.signal.aborted) {
    return { bindingIds: [], discoveredRows: new Map() };
  }
  const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  const bindings: Array<{
    bindingId: string;
    connectionId: string;
    bindingRow: NonNullable<ReturnType<typeof asChannelStateRow>>;
  }> = [];
  const connectionIds = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await collection.query({
      index: CHANNEL_STATE_INDEX_ID.byKind,
      prefix: [CHANNEL_STATE_RECORD_KIND.binding],
      order: 'asc',
      limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
      ...(cursor === undefined ? {} : { cursor }),
    }, { signal: context.signal });
    for (const stored of page.rows) {
      const bindingRow = asChannelStateRow(stored);
      if (bindingRow === undefined) continue;
      const identity = bindingIdentityFromRow(bindingRow.value, bindingRow.rowId);
      if (identity === undefined) continue;
      bindings.push({ bindingId: identity.bindingId, connectionId: identity.connectionId, bindingRow });
      connectionIds.add(identity.connectionId);
    }
    cursor = page.nextCursor;
  } while (cursor !== undefined && !context.signal.aborted);

  // A batch has at most one row per exact prefix, within one Collection page.
  // Each effect reads current placement at its own authority boundary.
  const placedConnections = new Map<string, NonNullable<ReturnType<typeof asChannelStateRow>>>();
  const candidates = [...connectionIds];
  if (candidates.length > 0 && !context.signal.aborted) {
    const chunks: string[][] = [];
    for (let start = 0; start < candidates.length; start += PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1) {
      chunks.push(candidates.slice(start, start + PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1));
    }
    const pages = await Promise.all(chunks.map((chunk) => collection.query({
      index: CHANNEL_STATE_INDEX_ID.byKind,
      prefixes: chunk.map(connectionId => [CHANNEL_STATE_RECORD_KIND.connection, connectionId]),
      order: 'asc',
      limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
    }, { signal: context.signal })));
    for (const page of pages) {
      if (context.signal.aborted) break;
      for (const stored of page.rows) {
        const row = asChannelStateRow(stored);
        if (row === undefined) continue;
        const connection = readConversationConnectionUpdateRow({ row, connectionId: row.rowId });
        if (
          connection.lifecycle.enabled
          && connection.lifecycle.deletionState === 'none'
          && areConversationConnectionTransportOriginsEqual(cycleRouting, connection.transportOrigin)
        ) {
          placedConnections.set(row.rowId, row);
        }
      }
    }
  }
  const bindingIds: string[] = [];
  const discoveredRows = new Map<string, DiscoveredBindingStateRow>();
  for (const { bindingId, connectionId, bindingRow } of bindings) {
    const connectionRow = placedConnections.get(connectionId);
    if (connectionRow === undefined) continue;
    bindingIds.push(bindingId);
    discoveredRows.set(bindingId, { bindingRow, connectionRow, connectionId });
  }
  return { bindingIds, discoveredRows };
}

async function readBindingsForChangedStateRows(
  context: BackgroundServiceContext,
  rowIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (rowIds.length === 0) return new Set();
  const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  // Deleted rows still need exact binding cleanup. The relation index
  // finds bindings affected by changes to their connection.
  const bindingIds = new Set(rowIds);
  const uniqueRowIds = [...bindingIds];
  const chunks: string[][] = [];
  for (let start = 0; start < uniqueRowIds.length; start += PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1) {
    chunks.push(uniqueRowIds.slice(start, start + PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1));
  }
  await Promise.all(chunks.map(async (chunk) => {
    const prefixes = chunk.map(rowId => [rowId, CHANNEL_STATE_RECORD_KIND.binding]);
    let cursor: string | undefined;
    do {
      const page = await collection.query({
        index: CHANNEL_STATE_INDEX_ID.byConnectionKindV1,
        prefixes,
        order: 'asc',
        limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
        ...(cursor === undefined ? {} : { cursor }),
      }, { signal: context.signal });
      for (const row of page.rows) bindingIds.add(row.rowId);
      cursor = page.nextCursor;
    } while (cursor !== undefined && !context.signal.aborted);
  }));
  return bindingIds;
}

/**
 * Runs one bounded, durable-only outward wake. The sole cursor is generation
 * local fairness state for the existing `channelDeliveries` index; binding and
 * delivery authority are reread at their canonical owners before every effect.
 */
export async function runConversationOutwardDeliveryCycle(
  input: ConversationOutwardDeliveryCycleOptions,
): Promise<ConversationOutwardDeliveryCycleResult> {
  const now = input.now ?? Date.now;
  const createAttemptId = input.createAttemptId ?? defaultAttemptId;
  const { context } = input;
  if (context.signal.aborted) return {};
  let nextWakeAt: number | undefined;
  const nextBindingIds = new Set<string>();
  let bindingDiscoveryFailed = false;
  let hasPendingDeletes = false;
  let hasPendingRetainedDeliveries = false;
  const noteDeadline = (at: number | undefined) => {
    if (at !== undefined) nextWakeAt = Math.min(nextWakeAt ?? Infinity, at);
  };
  const noteCustody = (custody: ConversationDeliveryCustody) => {
    if (hasPendingConversationThreadBinding(custody)) noteDeadline(now());
    if (custody.state === 'retryDue') noteDeadline(custody.retryNotBefore ?? now());
  };
  // Retained redrive and first projection share the same recovery decision.
  // A failed pre-custody read has no durable row to wake it later.
  const noteDeliveryResult = (result: ConversationOutwardDeliveryResult): boolean => {
    if ('custody' in result) noteCustody(result.custody);
    if (result.kind === 'settlementPending' || (result.kind === 'notAttempted'
      && ['custodyUnavailable', 'connectionUnavailable', 'custodyChangedBeforeAttempt'].includes(result.reason))) {
      noteDeadline(now() + RECONCILIATION_INTERVAL_MS);
      return true;
    }
    return 'custody' in result && result.custody.state === 'retryDue';
  };
  const workFailed = (boundary: OutwardDeliveryWorkFailureBoundary, detail: Parameters<typeof logOutwardDeliverySupervisorWorkFailure>[2] = {}) => {
    if (detail.bindingId !== undefined) nextBindingIds.add(detail.bindingId);
    noteDeadline(now() + RECONCILIATION_INTERVAL_MS);
    logOutwardDeliverySupervisorWorkFailure(context, boundary, detail);
  };
  const stateCollection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  const deliveriesCollection = requireChannelsAccountStorage(context).collection(CHANNEL_DELIVERIES_COLLECTION);
  // Lazily resolve this daemon invocation's own execution routing once for the
  // duration of this cycle; never retained across wakes.
  let cycleRoutingPromise: Promise<PluginMachineExecutionRoutingV1 | null> | undefined;
  const readCycleRouting = (): Promise<PluginMachineExecutionRoutingV1 | null> => {
    if (cycleRoutingPromise === undefined) {
      cycleRoutingPromise = Promise.resolve(
        context.services.actions?.getCurrentExecutionRouting?.({ signal: context.signal }) ?? null,
      ).then((routing) => routing ?? null);
    }
    return cycleRoutingPromise;
  };
  if (input.runDeleteFinalization !== false) {
    try {
      // Delete custody is settled before generic redrive so a retained ready row
      // cannot race into a provider effect after connection authority is gone.
      const progress = await finalizeConversationConnectionDeletesForInvocation(context, input.observePendingIngress, readCycleRouting);
      hasPendingDeletes = progress !== undefined;
      if (progress === 'again') noteDeadline(now());
    } catch (error) {
      // The retained finalizing row remains the recovery source for the next wake.
      hasPendingDeletes = true;
      workFailed('delete-finalization', { error });
    }
  }
  if (context.signal.aborted) return {};
  const deliveryStore = createConversationOutwardDeliveryCollectionStore({
    stateCollection,
    deliveriesCollection,
    signal: context.signal,
    now,
  });
  const scanner = createConversationOutwardDeliveryCollectionScanner({
    deliveriesCollection,
    signal: context.signal,
  });

  const prefetchedRetainedConnections = new Map<string, NonNullable<ReturnType<typeof asChannelStateRow>> | null>();
  const batchPrefetchConnections = async (connectionIds: ReadonlySet<string>): Promise<Map<string, NonNullable<ReturnType<typeof asChannelStateRow>> | null>> => {
    const result = new Map<string, NonNullable<ReturnType<typeof asChannelStateRow>> | null>();
    const ids = [...connectionIds];
    if (ids.length === 0) return result;
    if (ids.length === 1) {
      const onlyId = ids[0]!;
      const row = asChannelStateRow(await stateCollection.get(onlyId, { signal: context.signal })) ?? null;
      result.set(onlyId, row);
      return result;
    }
    if (!context.signal.aborted) {
      const chunks: string[][] = [];
      for (let start = 0; start < ids.length; start += PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1) {
        chunks.push(ids.slice(start, start + PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1));
      }
      const queryChunk = (chunk: readonly string[]) => stateCollection.query({
        index: CHANNEL_STATE_INDEX_ID.byKind,
        prefixes: chunk.map(connectionId => [CHANNEL_STATE_RECORD_KIND.connection, connectionId]),
        order: 'asc',
        limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
      }, { signal: context.signal });
      const pages = chunks.length === 1
        ? [await queryChunk(chunks[0]!)]
        : await Promise.all(chunks.map(queryChunk));
      for (let i = 0; i < chunks.length; i += 1) {
        const chunk = chunks[i]!;
        const page = pages[i]!;
        for (const stored of page.rows) {
          const row = asChannelStateRow(stored);
          if (row !== undefined) result.set(row.rowId, row);
        }
        for (const id of chunk) {
          if (!result.has(id)) result.set(id, null);
        }
      }
    }
    return result;
  };

  const redriveRetainedDelivery = async (
    record: ConversationOutwardDeliveryRecord,
  ): Promise<void> => {
    if (record.keyCopyNotAccountMade) return;
    const prefetched = prefetchedRetainedConnections.has(record.obligation.connectionId)
      ? prefetchedRetainedConnections.get(record.obligation.connectionId)
      : undefined;
    if (prefetched === null) return;
    if (!await isConversationConnectionPlacedForInvocation(
      context,
      record.obligation.connectionId,
      prefetched,
      await readCycleRouting(),
    )) return;
    if (hasPendingConversationThreadBinding(record.custody)) {
      if (!await finishStartedConversationBinding({ record, store: deliveryStore, context })) {
        noteDeadline(now() + RECONCILIATION_INTERVAL_MS);
      }
      return;
    }
    if (record.custody.state === 'attempting') {
      const result = await reconcileConversationOutwardDeliveryAttemptThroughProviderAction({
        stateCollection,
        targetedContributions: context.services.targetedContributions,
        actions: context.services.actions,
        store: deliveryStore,
        record,
        now,
        signal: context.signal,
      });
      if ('custody' in result) noteCustody(result.custody);
      const recoveryPending = result.kind === 'settlementPending' || (result.kind === 'notAttempted' && result.reason === 'custodyUnavailable');
      if (recoveryPending) noteDeadline(now() + RECONCILIATION_INTERVAL_MS);
      // A deletion waits for exactly this attempt; our own write wakes nobody.
      else if (hasPendingDeletes) noteDeadline(now());
      const retryable = recoveryPending || ('custody' in result && result.custody.state === 'retryDue');
      logOutwardDeliverySupervisorDeliveryOutcome(context, 'delivery-operation', {
        connectionId: record.obligation.connectionId, bindingId: record.obligation.bindingId,
      }, result, retryable);
      await reportConfirmedAutomationReply(context, record, result);
      return;
    }
    const result = await redriveConversationOutwardDeliveryThroughProviderAction({
      stateCollection,
      targetedContributions: context.services.targetedContributions,
      actions: context.services.actions,
      store: deliveryStore,
      record,
      attemptId: createAttemptId(),
      now,
      signal: context.signal,
    });
    const retryable = noteDeliveryResult(result);
    logOutwardDeliverySupervisorDeliveryOutcome(context, 'delivery-operation', {
      connectionId: record.obligation.connectionId, bindingId: record.obligation.bindingId,
    }, result, retryable);
    await reportConfirmedAutomationReply(context, record, result);
  };

  let nextDeliveryCursor = input.deliveryCursor;
  let nextRetentionSweep = input.retentionSweep;
  const takeSchedulingResult = () => {
    const result = {
      ...(bindingDiscoveryFailed ? { nextBindingIds: 'all' as const }
        : nextBindingIds.size === 0 ? {} : { nextBindingIds: [...nextBindingIds] }),
      ...(nextWakeAt === undefined ? {} : { nextWakeAt }),
      ...(hasPendingRetainedDeliveries ? { hasPendingRetainedDeliveries: true } : {}),
    };
    if (input.scheduleWork !== undefined) {
      // Settled work and the scan each transfer their accumulated wake facts
      // once. Late binding completions cannot overwrite the scan's cursors.
      bindingDiscoveryFailed = false;
      nextBindingIds.clear();
      nextWakeAt = undefined;
    }
    return result;
  };
  const cycleResult = (): ConversationOutwardDeliveryCycleResult => ({
    ...takeSchedulingResult(),
    ...(nextDeliveryCursor === undefined ? {} : { nextDeliveryCursor }),
    ...(nextRetentionSweep === undefined ? {} : { nextRetentionSweep }),
    ...(hasPendingDeletes ? { hasPendingDeletes: true } : {}),
    ...(hasPendingRetainedDeliveries ? { hasPendingRetainedDeliveries: true } : {}),
  });
  const retainedPermissionWaits = new Map<string, Map<string, ConversationOutwardDeliveryRecord>>();
  const retainedDeliveriesByBindingId = new Map<string, ConversationOutwardDeliveryRecord[]>();
  const unboundRetainedDeliveries: ConversationOutwardDeliveryRecord[] = [];
  const recoverRetainedDelivery = async (record: ConversationOutwardDeliveryRecord): Promise<void> => {
    if (context.signal.aborted) return;
    try {
      await redriveRetainedDelivery(record);
    } catch (error) {
      // The durable row stays eligible for a later wake. A failed owner
      // operation never authorizes a synthetic resend or cursor advance.
      workFailed('delivery-operation', {
        error,
        connectionId: record.obligation.connectionId,
        ...(record.obligation.bindingId === undefined ? {} : { bindingId: record.obligation.bindingId }),
      });
    }
  };
  if (input.runDeliveryScan !== false) {
    try {
      const scanned = await scanner.scan({
        now: now(),
        limit: MAX_DELIVERIES_PER_WAKE,
        ...(input.deliveryCursor === undefined ? {} : { cursor: input.deliveryCursor }),
      });
      if (scanned.kind === 'unavailable') {
        if (scanned.reason !== 'cancelled') {
          workFailed('delivery-scan');
        }
      } else {
        nextDeliveryCursor = scanned.nextCursor;
        noteDeadline(scanned.nextRetryAt);
        if (scanned.nextRetryAt !== undefined || scanned.nextCursor !== undefined) {
          hasPendingRetainedDeliveries = true;
        }
        const retainedConnectionIds = new Set<string>();
        for (const record of scanned.records) {
          if (context.signal.aborted) return cycleResult();
          retainedConnectionIds.add(record.obligation.connectionId);
          if (record.obligation.source.kind === 'permissionWait' && record.custody.state !== 'attempting') {
            // A new send still needs confirmation from the Permission owner.
            // Interrupted sends use the same recovery as other retained attempts.
            const bindingId = record.obligation.bindingId;
            if (bindingId !== undefined) {
              const records = retainedPermissionWaits.get(bindingId) ?? new Map<string, ConversationOutwardDeliveryRecord>();
              records.set(record.custodyId, record);
              retainedPermissionWaits.set(bindingId, records);
            }
            continue;
          }
          const bindingId = record.obligation.bindingId;
          if (bindingId === undefined) {
            unboundRetainedDeliveries.push(record);
          } else {
            const records = retainedDeliveriesByBindingId.get(bindingId) ?? [];
            records.push(record);
            retainedDeliveriesByBindingId.set(bindingId, records);
          }
        }
        if (retainedConnectionIds.size >= 2) {
          const fetched = await batchPrefetchConnections(retainedConnectionIds);
          for (const [id, row] of fetched) prefetchedRetainedConnections.set(id, row);
        }
      }
    } catch (error) {
      // Storage/action availability is re-evaluated next wake from durable rows.
      workFailed('delivery-scan', { error });
    }
  }

  if (context.signal.aborted) return cycleResult();

  let bindingIds: readonly string[];
  let discoveredRows: ReadonlyMap<string, DiscoveredBindingStateRow> = new Map();
  try {
    if (input.bindingIds === undefined && input.changedStateRowIds?.length) {
      const [discovered, affected] = await Promise.all([
        readCurrentBindings(context, readCycleRouting),
        readBindingsForChangedStateRows(context, input.changedStateRowIds),
      ]);
      discoveredRows = discovered.discoveredRows;
      bindingIds = [...new Set([...discovered.bindingIds, ...affected])];
    } else if (input.bindingIds !== undefined) {
      bindingIds = input.bindingIds;
      if (input.changedStateRowIds?.length) {
        const affected = await readBindingsForChangedStateRows(context, input.changedStateRowIds);
        bindingIds = [...new Set([...bindingIds, ...affected])];
      }
    } else {
      const discovered = await readCurrentBindings(context, readCycleRouting);
      bindingIds = discovered.bindingIds;
      discoveredRows = discovered.discoveredRows;
    }
  } catch (error) {
    bindingDiscoveryFailed = true;
    workFailed('binding-discovery', { error });
    bindingIds = [];
  }

  const permissionMediationsByBindingId = new Map<string, PermissionWaitMediationSnapshot>();
  const statusTargets = new Map<string, { target: SessionStatusTarget; waitingForApproval: boolean }>();
  const admittedBindings = new Map<string, Readonly<{
    bindingRow: ReturnType<typeof asChannelStateRow>;
    connectionId: string;
  }>>();
  const mediateBinding = async (bindingId: string): Promise<void> => {
    if (context.signal.aborted) return;
    const discovered = discoveredRows.get(bindingId);
    const source = await readConversationPermissionWaitMediationSource({
      stateCollection,
      bindingId,
      signal: context.signal,
      ...(discovered === undefined ? {} : {
        admittedBindingRow: discovered.bindingRow as never,
        admittedConnectionRow: discovered.connectionRow as never,
      }),
    });
    if (source.kind === 'notEligible') return;
    if (source.kind === 'unavailable') {
      if (source.reason === 'bindingUnavailable') {
        logOutwardDeliverySupervisorWorkFailure(context, 'permission-mediation', {
          bindingId, outcome: { code: 'channels_binding_target_unavailable', retryable: false, informational: false },
        });
      } else if (source.reason !== 'cancelled') {
        workFailed('permission-mediation', { bindingId });
      }
      return;
    }
    if (discovered === undefined && !await isConversationConnectionPlacedForInvocation(
      context,
      source.source.connectionId,
      source.connectionRow as never,
      await readCycleRouting(),
    )) return;
    if (source.bindingRow !== undefined) {
      admittedBindings.set(bindingId, {
        bindingRow: asChannelStateRow(source.bindingRow),
        connectionId: source.source.connectionId,
      });
    }
    try {
      await input.observeSession?.(source.source.sessionId, bindingId, source);
    } catch (error) {
      workFailed('transcript-projection', { error, bindingId });
    }
    let pending: ConversationPendingPermissionProjection;
    try {
      // The complete projection, not its first bounded page: a permission wait
      // beyond that page is still pending, and suppressing its custody as
      // absent would retract a prompt the person still has to answer.
      pending = await readConversationPendingPermissions({
        actions: context.services.actions,
        source: {
          sessionId: source.source.sessionId,
          sourceRef: source.source.sourceRef,
          sourceRevisionOrEpoch: source.source.sourceRevisionOrEpoch,
        },
        signal: context.signal,
      });
    } catch (error) {
      if (retainedPermissionWaits.get(bindingId)?.size) hasPendingRetainedDeliveries = true;
      if (!context.signal.aborted) workFailed('permission-mediation', { error, bindingId });
      return;
    }
    const pendingRequestKeys = new Set<string>();
    const hasNonUserAction = pending.requests.some(request => request.kind !== 'user_action');
    if (!pending.truncated || hasNonUserAction) statusTargets.set(bindingId, {
      target: source, waitingForApproval: hasNonUserAction,
    });
    const eligibleRequests = pending.requests.filter((request) => (
      // AskUserQuestion is a canonical user action, not a permission grant.
      // Permission requests retain the binding's explicit approval policy.
      request.kind === 'user_action' || source.permissionApprovalsEnabled
    ));
    for (const request of eligibleRequests) {
      pendingRequestKeys.add(permissionWaitRequestIdentityKey({
        sessionId: source.source.sessionId,
        turnId: request.turnId,
        requestId: request.requestId,
      }));
    }
    if (!context.signal.aborted && eligibleRequests.length > 0) {
      const provider = source.connection.providerAction;
      const contribution = await readCurrentProviderContributionForPersistedSelection({
        context: { targetedContributions: context.services.targetedContributions, signal: context.signal },
        providerPluginId: provider.providerPluginId,
        providerContributionSelection: provider.providerContributionSelection,
      }).catch((error: unknown) => {
        if (error instanceof ConversationProviderContributionNotCurrentError) return null;
        throw error;
      });
      const answersOnly = contribution?.descriptor?.answersOnly === true;
      const relations = answersOnly ? await readConversationSessionInputReplyRelations({
        stateCollection, bindingId, connectionId: source.source.connectionId, sessionId: source.source.sessionId,
        consumedLocalIds: eligibleRequests.flatMap(request => request.startingInputId === undefined ? [] : [request.startingInputId]),
        signal: context.signal,
      }) : [];
      const replyContexts = new Map(relations.map(relation => [relation.localId, relation.replyContext]));
      await Promise.all(eligibleRequests.map(async (request) => {
        if (context.signal.aborted || contribution === null) return;
        const replyContext = request.startingInputId === undefined ? undefined : replyContexts.get(request.startingInputId);
        // Wait for ingress to retain the accepted input before admitting email custody.
        if (answersOnly && replyContext === undefined) return;
        const accepted = await acceptConversationPermissionWaitOutwardDelivery({
          stateCollection,
          store: deliveryStore,
          source: source.source,
          request,
          ...(replyContext === undefined ? {} : { replyContext }),
          signal: context.signal,
        });
        if ((accepted.kind === 'unavailable' || accepted.kind === 'invalid')
          && !context.signal.aborted) {
          workFailed('permission-mediation', { bindingId });
        }
        if (accepted.kind === 'accepted' && !isConversationDeliveryAutomaticTerminal(accepted.custody)) {
          // Admission already supplied the exact durable record. Send through
          // the canonical claim/currentness owner now, before transcript
          // publication or another binding's unavailable Session can delay it.
          retainedPermissionWaits.get(bindingId)?.delete(accepted.custodyId);
          try {
            await redriveRetainedDelivery(accepted.record);
          } catch (error) {
            workFailed('delivery-operation', { error, bindingId, connectionId: source.source.connectionId });
          }
        }
      }));
    }
    // Only the canonical reader's complete projection proves absence. Positive
    // requests above remain usable even when another page is unavailable.
    if (pending.truncated) {
      if (retainedPermissionWaits.get(bindingId)?.size) hasPendingRetainedDeliveries = true;
      return;
    }
    permissionMediationsByBindingId.set(bindingId, {
      source: source.source,
      pendingRequestKeys,
    });
  };
  const recoverBindingPermissionWaits = async (bindingId: string): Promise<void> => {
    const mediation = permissionMediationsByBindingId.get(bindingId);
    if (mediation === undefined || context.signal.aborted) return;
    const records = [...(retainedPermissionWaits.get(bindingId)?.values() ?? [])].filter((record) => (
      record.obligation.source.kind === 'permissionWait'
      && matchesPermissionWaitMediationSource(record, mediation.source)
    ));
    if (records.length === 0) return;
    await Promise.all(records.map(async (record) => {
      if (context.signal.aborted) return;
      const source = record.obligation.source;
      if (source.kind !== 'permissionWait') return;
      const stillPending = mediation.pendingRequestKeys.has(permissionWaitRequestIdentityKey(source));
      if (stillPending) {
        // A changed summary can conflict with frozen admission content. The
        // exact positive request still authorizes recovery of its original
        // custody; records already driven above were removed from this map.
        try {
          await redriveRetainedDelivery(record);
        } catch (error) {
          workFailed('delivery-operation', { error, connectionId: record.obligation.connectionId,
            ...(record.obligation.bindingId === undefined ? {} : { bindingId: record.obligation.bindingId }) });
        }
        return;
      }
      // Snapshot admission already proved a complete exact-source read. Attempted
      // or ambiguous effects retain their ordinary custody truth.
      if (!isUnattemptedPermissionWait(record)
        || !await isConversationConnectionPlacedForInvocation(
          context,
          record.obligation.connectionId,
          prefetchedRetainedConnections.get(record.obligation.connectionId) ?? undefined,
          await readCycleRouting(),
        )) return;
      try {
        const result = await redriveConversationOutwardDelivery({
          store: deliveryStore,
          record,
          attemptId: createAttemptId(),
          now,
          signal: context.signal,
          authority: {
            async checkCurrentness() {
              return { kind: 'suppressed', reason: 'permissionNoLongerPending' };
            },
          },
          deliver: async () => {
            throw new Error('A non-pending permission wait must not reach provider delivery.');
          },
        });
        logOutwardDeliverySupervisorDeliveryOutcome(context, 'delivery-operation', {
          connectionId: record.obligation.connectionId, bindingId: record.obligation.bindingId,
        }, result, noteDeliveryResult(result));
      } catch (error) {
        workFailed('permission-mediation', {
          error,
          connectionId: record.obligation.connectionId,
          ...(record.obligation.bindingId === undefined ? {} : { bindingId: record.obligation.bindingId }),
        });
      }
    }));
  };

  if (context.signal.aborted) return cycleResult();
  const projectionStore = createConversationSessionProjectionCollectionStore({
    stateCollection,
    signal: context.signal,
  });
  const projectBinding = async (bindingId: string): Promise<void> => {
    if (context.signal.aborted) return;
    let observedDeliveryOutcome = false;
    try {
      const admitted = admittedBindings.get(bindingId) ?? discoveredRows.get(bindingId);
      const bindingRow = admitted?.bindingRow ?? asChannelStateRow(await stateCollection.get(bindingId, { signal: context.signal }));
      const connectionId = admitted?.connectionId ?? (bindingRow === undefined ? undefined : bindingConnectionIdFromRow(bindingRow.value, bindingId));
      if (bindingRow === undefined || connectionId === undefined
        || (admitted === undefined && !await isConversationConnectionPlacedForInvocation(context, connectionId, undefined, await readCycleRouting()))) return;
      const batchConnectionsById = new Map<string, Readonly<{
        placed: boolean;
        row: Awaited<ReturnType<typeof stateCollection.get>>;
      }>>();
      const deliverProjection = async (projection: Pick<Parameters<typeof deliverConversationSessionProjectionOutwardDelivery>[0],
        'binding' | 'frontierRowRevision' | 'source' | 'content' | 'replyContext'>): Promise<ConversationOutwardDeliveryResult> => {
        // A content read can outlive placement changes. Both projection kinds
        // enter the same custody claim after this natural-boundary check, and
        // pass the just-read connection row so route currentness does not
        // re-read it a millisecond later. Within a single page delivery batch,
        // each distinct connection is read once.
        let batchConnection = batchConnectionsById.get(projection.binding.connectionId);
        if (batchConnection === undefined) {
          const freshConnectionRow = await stateCollection.get(projection.binding.connectionId, { signal: context.signal });
          const placed = freshConnectionRow !== null
            && await isConversationConnectionPlacedForInvocation(context, projection.binding.connectionId, freshConnectionRow, await readCycleRouting());
          batchConnection = { placed, row: freshConnectionRow };
          batchConnectionsById.set(projection.binding.connectionId, batchConnection);
        }
        if (!batchConnection.placed) {
          return { kind: 'notAttempted', reason: 'connectionUnavailable' };
        }
        const result = await deliverConversationSessionProjectionOutwardDelivery({ stateCollection,
          targetedContributions: context.services.targetedContributions, actions: context.services.actions,
          store: deliveryStore, ...projection, admittedConnectionRow: batchConnection.row as never,
          attemptId: createAttemptId(), now, signal: context.signal });
        const retryable = noteDeliveryResult(result);
        observedDeliveryOutcome = logOutwardDeliverySupervisorDeliveryOutcome(context,
          'transcript-projection', { bindingId }, result, retryable) || observedDeliveryOutcome;
        return result;
      };
      const target = isJsonRecord(bindingRow.value) && isJsonRecord(bindingRow.value.payload)
        ? bindingRow.value.payload.target : undefined;
      const projected = target !== undefined && isJsonRecord(target) && target.kind === 'discussion'
        ? await projectConversationDiscussionPage({
          actions: context.services.actions, stateCollection,
          bindingRow, bindingId, signal: context.signal, now,
          observeDiscussion: input.observeDiscussion,
          deliver: deliverProjection,
        })
        : await projectConversationSessionTranscriptPage({
        actions: context.services.actions,
        store: projectionStore,
        bindingId,
        bindingRow,
        signal: context.signal,
        now,
        onAcceptedInput: async ({ localId }) => {
          const status = statusTargets.get(bindingId);
          if (status) await input.sessionStatus?.accepted(status.target, localId);
        },
        onEmptyReply: ({ binding, frontierRowRevision, ...witness }) => continueConversationAfterEmptyReply({
          ...witness, context, stateCollection, bindingId, connectionId: binding.connectionId, sessionId: binding.target.sessionId,
          isCurrent: async () => {
            const [projection, row] = await Promise.all([
              projectionStore.read({ bindingId, signal: context.signal }),
              stateCollection.get(binding.connectionId, { signal: context.signal }),
            ]);
            const connectionRow = asChannelStateRow(row);
            if (projection.kind !== 'ready' || projection.binding.revision !== binding.revision
              || projection.frontierRowRevision !== frontierRowRevision || !connectionRow) return false;
            const connection = readConversationConnectionUpdateRow({ row: connectionRow, connectionId: binding.connectionId });
            return witness.sourceRevisionOrEpoch === `${connection.lifecycle.authorityEpoch}:${projection.binding.authorityEpoch}`
              && connection.lifecycle.enabled && connection.lifecycle.deletionState === 'none'
              && await hasCurrentConversationExecutionPlacement(context, connection.transportOrigin, await readCycleRouting());
          },
        }),
        onSkippedAssistantItem: skippedAssistantItem => logOutwardDeliverySupervisorWorkFailure(context, 'transcript-projection', {
          bindingId, skippedAssistantItem,
          outcome: { code: 'channels_projection_repliesOnlyInputNotConsumed', retryable: false, informational: true },
        }),
        deliver: async ({ binding, frontierRowRevision, item, source }) => {
          const relations = await readConversationSessionInputReplyRelations({
            stateCollection, bindingId: binding.bindingId, connectionId: binding.connectionId,
            sessionId: source.sessionId, signal: context.signal,
            consumedLocalIds: item.kind === 'assistantText'
              ? item.consumedInputs.filter(({ origin }) => hasConversationInputOriginFromBinding(origin, binding.bindingId))
                .map(({ localId }) => localId)
              : [],
          });
          const replyContext = relations.at(-1)?.replyContext;
          const result = await deliverProjection({
            binding,
            frontierRowRevision,
            source,
            content: item.text,
            ...(replyContext === undefined ? {} : { replyContext }),
          });
          if (result.kind === 'retired' || ((result.kind === 'settled' || result.kind === 'suppressed')
            && isConversationDeliveryAutomaticTerminal(result.custody))) {
            await markConversationSessionInputRepliesProjected({ stateCollection, relations, seq: item.seq, signal: context.signal });
            const status = statusTargets.get(bindingId);
            if (status && item.kind === 'assistantText'
              && item.consumedInputs.some(({ origin }) => hasConversationInputOriginFromBinding(origin, binding.bindingId))
              && input.sessionActivity?.(status.target.source.sessionId) !== 'active') {
              await input.sessionStatus?.finished(status.target);
            }
          }
          return result;
        },
      });
      const status = statusTargets.get(bindingId);
      if (status) await input.sessionStatus?.activity(status.target,
        input.sessionActivity?.(status.target.source.sessionId), status.waitingForApproval);
      if (projected.kind === 'advanced' && projected.hasMore) {
        nextBindingIds.add(bindingId);
        noteDeadline(now());
      }
      // Publication can recover without another transcript invalidation.
      // Re-read the preserved frontier on the existing recovery cadence.
      if (projected.kind === 'blocked' && projected.reason === 'publicationBarrier') {
        nextBindingIds.add(bindingId);
        noteDeadline(now() + RECONCILIATION_INTERVAL_MS);
      }
      if (projected.kind === 'blocked' && projected.reason === 'deliveryPending') nextBindingIds.add(bindingId);
      // Typed outcomes used to disappear here, leaving no way to distinguish
      // a parked frontier, a deferred Action and a page with no eligible reply.
      // Emit one content-free result through the same work record as thrown
      // failures. An approval deferral must not create a timed approval loop.
      if (!(projected.kind === 'unavailable' && projected.reason === 'cancelled')
        && !((projected.kind === 'advanced' || projected.kind === 'idle') && projected.deliveredItemCount > 0)
        && !(observedDeliveryOutcome && projected.kind === 'blocked' && projected.reason === 'deliveryPending')) {
        const retryable = projected.kind === 'blocked'
          || (projected.kind === 'unavailable' && (projected.reason === 'frontierUnavailable' || projected.retryable === true));
        const informational = projected.kind === 'advanced' || projected.kind === 'idle';
        const code = (projected.kind === 'unavailable' ? projected.actionErrorCode : undefined)
          ?? `channels_projection_${'reason' in projected ? projected.reason : projected.kind}`;
        if (projected.kind === 'unavailable' && retryable) {
          nextBindingIds.add(bindingId);
          noteDeadline(now() + RECONCILIATION_INTERVAL_MS);
        }
        logOutwardDeliverySupervisorWorkFailure(context, 'transcript-projection', {
          bindingId, outcome: { code, retryable, informational },
        });
        if (projected.kind === 'blocked' && retryable) nextBindingIds.add(bindingId);
      }
    } catch (error) {
      // Projection never receives a local replacement owner; its unchanged
      // frontier causes the canonical page to be re-read on the next wake.
      workFailed('transcript-projection', { error, bindingId });
    }
  };

  // Retained delivery, permission recovery and transcript stay ordered within
  // each binding. An unrelated Session or provider cannot hold its replies.
  const projectionBindingIds = new Set(bindingIds);
  const mediationBindingIds = new Set([...projectionBindingIds, ...retainedPermissionWaits.keys()]);
  const workBindingIds = new Set([...mediationBindingIds, ...retainedDeliveriesByBindingId.keys()]);
  const work = [
    ...[...workBindingIds].map(bindingId => ({ key: ['binding', bindingId] as const, run: async () => {
      for (const record of retainedDeliveriesByBindingId.get(bindingId) ?? []) {
        await recoverRetainedDelivery(record);
      }
      if (mediationBindingIds.has(bindingId)) {
        try {
          await mediateBinding(bindingId);
          await recoverBindingPermissionWaits(bindingId);
        } catch (error) {
          workFailed('permission-mediation', { error, bindingId });
        }
      }
      if (projectionBindingIds.has(bindingId)) await projectBinding(bindingId);
    } })),
    ...unboundRetainedDeliveries.map(record => ({ key: ['custody', record.custodyId] as const,
      run: () => recoverRetainedDelivery(record) })),
  ];
  if (input.scheduleWork === undefined) await Promise.all(work.map(item => item.run()));
  else for (const item of work) input.scheduleWork(item.key, async () => {
    await item.run();
    return takeSchedulingResult();
  }, {
    projectBinding: item.key[0] === 'binding' && projectionBindingIds.has(item.key[1]),
    hasRetainedRows: item.key[0] === 'custody'
      || retainedDeliveriesByBindingId.has(item.key[1]) || retainedPermissionWaits.has(item.key[1]),
  });

  if (context.signal.aborted) return cycleResult();

  // Coarse retention follows admission of live work, without holding its delivery.
  // Redrive, permission-wait mediation, and transcript projection are what a
  // person is waiting on; a retention page is a whole page of storage calls
  // that only reclaims rows already past their thirty-day window, so nothing it
  // does is worth delaying an approval prompt by. Its own keyset cursor carries
  // the remainder to the next wake either way.
  // Cutoff validity belongs to the scanner, which already answers a cutoff
  // before the epoch with an empty page. Repeating that decision here compared
  // an absolute wall-clock reading against a thirty-day DURATION, so the branch
  // was true for every wake after 1970-01-31 and could not refuse anything.
  const retentionAt = now();
  if (input.retentionSweep !== undefined && input.retentionSweep.cursor === undefined
    && (input.retentionSweep.notBefore === undefined || retentionAt < input.retentionSweep.notBefore)) {
    return cycleResult();
  }
  const cutoff = input.retentionSweep?.cutoff ?? retentionAt - OUTWARD_DELIVERY_RETENTION_MS;
  try {
    const scanned = await scanner.scanRetention({
      cutoff,
      limit: MAX_DELIVERIES_PER_WAKE,
      ...(input.retentionSweep?.cursor === undefined ? {} : { cursor: input.retentionSweep.cursor }),
    });
    if (scanned.kind === 'unavailable') {
      if (scanned.reason !== 'cancelled') {
        workFailed('delivery-retention');
      }
    } else {
      let earliestRetainedAt = earliestRetentionDeadlineAnchor(
        input.retentionSweep?.earliestRetainedAt,
        scanned.earliestRetainedUpdatedAt,
      );
      if (context.signal.aborted) {
        nextRetentionSweep = advanceRetentionSweep({ scanned, cutoff, earliestRetainedAt });
        return cycleResult();
      }
      if (scanned.records.length > 0) {
        const retirementRecords: ConversationOutwardDeliveryRecord[] = [];
        const uniqueConnectionIds = new Set(scanned.records.map(record => record.obligation.connectionId));
        const [prefetchedConnections, cycleRouting] = await Promise.all([
          batchPrefetchConnections(uniqueConnectionIds),
          readCycleRouting(),
        ]);
        const connectionPlacement = new Map<string, boolean>();
        for (const record of scanned.records) {
          // The scanner has already proved terminal eligibility and the
          // thirty-day cutoff. Deleted connections leave that retention duty
          // here; live connections still require their current placement.
          const connectionId = record.obligation.connectionId;
          let placed = connectionPlacement.get(connectionId);
          if (placed === undefined) {
            const connection = prefetchedConnections.get(connectionId) ?? null;
            placed = connection === null || await isConversationConnectionPlacedForInvocation(context, connectionId, connection, cycleRouting);
            connectionPlacement.set(connectionId, placed);
          }
          if (placed) retirementRecords.push(record);
        }
        const retired = await deliveryStore.retireSelected({
          records: retirementRecords.map((record) => ({
            custodyId: record.custodyId,
            expectedRevision: record.revision,
          })),
        });
        if (retired.kind === 'unavailable' && retired.reason !== 'cancelled') {
          workFailed('delivery-retention');
        }
        if (retired.kind !== 'retired') {
          // A row this pass selected but did not retire — lost CAS or refused
          // storage — is already past the window, so the pass is not exhausted.
          // Carry the existing recovery interval instead of parking for the
          // retention horizon or repeatedly retrying at this same instant.
          earliestRetainedAt = earliestRetentionDeadlineAnchor(
            earliestRetainedAt,
            retentionAt + RECONCILIATION_INTERVAL_MS - OUTWARD_DELIVERY_RETENTION_MS,
          );
        }
      }
      nextRetentionSweep = advanceRetentionSweep({ scanned, cutoff, earliestRetainedAt });
    }
  } catch (error) {
    workFailed('delivery-retention', { error });
  }
  return cycleResult();
}

/** The activation runner owns pending binding work and drains it before retirement. */
export function createConversationOutwardDeliverySupervisor(
  options: ConversationOutwardDeliverySupervisorOptions = {},
): ConversationOutwardDeliverySupervisor {
  return createConversationOutwardDeliverySupervisorRuntime({
    ...options,
    reconciliationIntervalMs: options.reconciliationIntervalMs ?? RECONCILIATION_INTERVAL_MS,
    runCycle: options.runCycle ?? runConversationOutwardDeliveryCycle,
  });
}
