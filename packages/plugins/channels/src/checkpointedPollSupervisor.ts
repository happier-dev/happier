import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, type PluginCollectionInvalidation } from '@happier-dev/plugin-sdk/collections';
import {
  CONVERSATION_PROVIDER_CONNECTIONS_INVALIDATED_EVENT_ID_V1,
  MAX_CONVERSATION_RECEIVE_WAIT_MS,
  type ConversationProviderConnectionsInvalidatedV1,
} from '@happier-dev/channels-protocol/v1';

import {
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_FIELD,
  CHANNEL_STATE_INDEX_ID,
  CHANNEL_STATE_RECORD_KIND,
} from './collections.js';
import { createObservedProviderContributionsService } from './providerContributions.js';
import { requireChannelsAccountStorage } from './requiredAccountStorage.js';
import {
  classifySupervisorFailure,
  isInactiveSupervisorCollectionFailure,
} from './supervisorFailure.js';
import {
  readNextConversationIngressDueAtForInvocation,
  runConversationCheckpointedPollForInvocation,
  runConversationIngressDueWorkForInvocation,
  settleConversationIngressAttemptsForInvocation,
  type ConversationCheckpointedPollRunResult,
} from './ingress.js';
import { convergeConversationConnectionEndpointForInvocation, type ConversationPairingManager } from './management.js';
import { createSupervisorWake } from './supervisorWake.js';
import { createChannelsCollectionAccess } from './collectionUpdateRequired.js';
import { conversationRetryDelayMs } from './retryBackoff.js';

const RECOVERY_INTERVAL_MS = 1_000;

type Clock = Readonly<{
  now(): number;
  sleep(delayMs: number, signal: AbortSignal): Promise<void>;
}>;

type JsonRecord = Readonly<Record<string, JsonValue>>;

type WatchedPollInput = {
  revision?: Readonly<{ binding: string; checkpoint: string }>;
  coveredChangeCursor?: number;
  pending?: PluginCollectionInvalidation;
};

const POLL_INPUT_INDEX = { index: CHANNEL_STATE_INDEX_ID.byConnectionKindV1, order: 'asc' } as const;

function pollInputPrefixes(connectionId: string) {
  return [
    [connectionId, CHANNEL_STATE_RECORD_KIND.binding],
    [connectionId, CHANNEL_STATE_RECORD_KIND.checkpoint],
  ] as const;
}

function coversPollInputNotice(input: WatchedPollInput, notice: PluginCollectionInvalidation): boolean {
  return notice.kind === 'changed' && input.coveredChangeCursor !== undefined
    && notice.changeCursor <= input.coveredChangeCursor;
}

function takePollInputNotice(input: WatchedPollInput): PluginCollectionInvalidation | undefined {
  const notice = input.pending;
  input.pending = undefined;
  return notice;
}

export type IngressSupervisorOptions = Readonly<{
  clock?: Clock;
  pairing?: ConversationPairingManager;
  reconciliationIntervalMs?: number;
  runPoll?: (
    input: Readonly<{ connectionId: string; waitMs: number }>,
    context: BackgroundServiceContext,
  ) => Promise<ConversationCheckpointedPollRunResult>;
  runDueWork?: (
    input: Readonly<{ now: number; limit: number; heldBotIds?: readonly string[] | null }>,
    context: BackgroundServiceContext,
  ) => Promise<number>;
}>;

export type IngressSupervisor = Readonly<{
  run(context: BackgroundServiceContext): Promise<void>;
  dispose(): Promise<void>;
}>;

function defaultSleep(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error('Checkpointed poll supervisor was cancelled.'));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    const onAbort = (): void => {
      globalThis.clearTimeout(timer);
      reject(signal.reason ?? new Error('Checkpointed poll supervisor was cancelled.'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const DEFAULT_CLOCK: Clock = Object.freeze({
  now: () => Date.now(),
  sleep: defaultSleep,
});

function positiveDelay(value: number | undefined, fallback: number, label: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved <= 0) {
    throw new Error(`${label} must be a positive safe integer.`);
  }
  return resolved;
}

function isJsonRecord(value: JsonValue): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function connectionIdFromRow(value: JsonValue): string | undefined {
  if (!isJsonRecord(value)) return undefined;
  if (value['record-kind'] !== CHANNEL_STATE_RECORD_KIND.connection) return undefined;
  return typeof value['connection-id'] === 'string' ? value['connection-id'] : undefined;
}

function logIngressSupervisorFailure(
  context: BackgroundServiceContext,
  boundary: 'due-work' | 'connection-discovery' | 'poll',
  error: unknown,
  connectionId?: string,
): void {
  if (isInactiveSupervisorCollectionFailure(error)) return;
  context.services.logger.warn('[Channels] ingress supervisor work failed', {
    boundary,
    ...(connectionId === undefined ? {} : { connectionId, collectionId: CHANNEL_STATE_COLLECTION.id }),
    ...(classifySupervisorFailure(error) ?? {}),
  });
}

type ConnectionDiscoveryRow = Readonly<{
  connectionId: string;
  revision: number;
  providerPluginId: string | undefined;
  retryAt?: number;
  durablePush?: true;
  desiredKey?: string;
}>;

function projectConnectionSchedule(row: Readonly<{ value: JsonValue; revision: number }>): ConnectionDiscoveryRow | undefined {
  const connectionId = connectionIdFromRow(row.value);
  if (connectionId === undefined) return undefined;
  const payload = isJsonRecord(row.value) ? row.value.payload : undefined;
  const failure = payload !== undefined && isJsonRecord(payload) ? payload.pollFailure : undefined;
  const transport = payload !== undefined && isJsonRecord(payload) ? payload.transport : undefined;
  const origin = payload !== undefined && isJsonRecord(payload) ? payload.transportOrigin : undefined;
  const providerPluginId = payload !== undefined && isJsonRecord(payload) ? payload.providerPluginId : undefined;
  const retryAt = failure !== undefined && isJsonRecord(failure) && failure.phase === 'retryDue'
    && typeof failure.retryNotBeforeMs === 'number' && Number.isSafeInteger(failure.retryNotBeforeMs)
    ? failure.retryNotBeforeMs : undefined;
  return { connectionId, revision: row.revision, ...(retryAt === undefined ? {} : { retryAt }),
    providerPluginId: typeof providerPluginId === 'string' ? providerPluginId : undefined,
    ...(transport !== undefined && isJsonRecord(transport) && transport.kind === 'durablePush' ? {
      durablePush: true as const,
      // Scheduling input only: the endpoint owner reads and admits current
      // authority at the actual invocation.
      desiredKey: JSON.stringify([
        payload !== undefined && isJsonRecord(payload) ? payload.authorityEpoch : null,
        origin !== undefined && isJsonRecord(origin) ? origin.serverIdentityId : null,
        origin !== undefined && isJsonRecord(origin) ? origin.machineId : null,
        transport,
        failure !== undefined && isJsonRecord(failure) && failure.phase === 'blocked',
        retryAt,
      ]),
    } : {}),
  };
}

async function readCurrentConnections(
  context: BackgroundServiceContext,
  rowIds?: ReadonlySet<string>,
): Promise<readonly ConnectionDiscoveryRow[]> {
  const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  const result: ConnectionDiscoveryRow[] = [];
  if (rowIds !== undefined) {
    if (rowIds.size === 0) return result;
    // Mutation IDs can include rows outside the connection watch selector.
    if (rowIds.size === 1) {
      const [onlyRowId] = rowIds;
      const row = onlyRowId === undefined ? null : await collection.get(onlyRowId, { signal: context.signal });
      const connection = row === null ? undefined : projectConnectionSchedule(row);
      if (connection !== undefined) result.push(connection);
      return result;
    }
    const candidates = [...rowIds];
    const chunks: string[][] = [];
    for (let start = 0; start < candidates.length; start += PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1) {
      chunks.push(candidates.slice(start, start + PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1));
    }
    if (!context.signal.aborted && chunks.length > 0) {
      const outcomes = await Promise.allSettled(chunks.map((chunk) => collection.query({
        index: CHANNEL_STATE_INDEX_ID.byKind,
        prefixes: chunk.map(rowId => [CHANNEL_STATE_RECORD_KIND.connection, rowId]),
        order: 'asc',
        limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
      }, { signal: context.signal })));
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected') throw outcome.reason;
        for (const row of outcome.value.rows) {
          const connection = projectConnectionSchedule(row);
          if (connection !== undefined) result.push(connection);
        }
      }
    }
    return result;
  }
  let cursor: string | undefined;
  do {
    const page = await collection.query({
      index: CHANNEL_STATE_INDEX_ID.byKind,
      prefix: [CHANNEL_STATE_RECORD_KIND.connection],
      order: 'asc',
      limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
      ...(cursor === undefined ? {} : { cursor }),
    }, { signal: context.signal });
    for (const row of page.rows) {
      const connection = projectConnectionSchedule(row);
      if (connection !== undefined) result.push(connection);
    }
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return result;
}

/**
 * One core-owned background service reconstructs only persisted connection
 * rows on connection/binding invalidation. It has no retained connection authority, queue, or poll
 * cursor: the ingress owner rereads and fences every actual poll effect. Its
 * transient state tracks in-flight polls, owner-derived next deadlines and
 * Collection keyset position. None is a durable queue, checkpoint, retained
 * connection authority, or second owner of ingress effects.
 */
export function createIngressSupervisor(
  options: IngressSupervisorOptions = {},
): IngressSupervisor {
  const clock = options.clock ?? DEFAULT_CLOCK;
  const reconciliationIntervalMs = positiveDelay(
    options.reconciliationIntervalMs,
    RECOVERY_INTERVAL_MS,
    'Checkpointed poll reconciliation interval',
  );
  let controller: AbortController | null = null;
  let running: Promise<void> | null = null;
  let disposed = false;
  let updateRequired = false;

  const run = async (context: BackgroundServiceContext): Promise<void> => {
    if (disposed) throw new Error('Checkpointed poll supervisor is disposed.');
    if (running !== null) throw new Error('Checkpointed poll supervisor is already running.');
    if (updateRequired) return;
    const supervisorController = new AbortController();
    controller = supervisorController;
    const abortFromContext = (): void => supervisorController.abort(context.signal.reason);
    if (context.signal.aborted) abortFromContext();
    else context.signal.addEventListener('abort', abortFromContext, { once: true });
    const wake = createSupervisorWake(supervisorController.signal);
    // null parks a permanent boundary failure until stored input changes;
    // Infinity remains an ordinary ineligible connection awaiting its watch.
    type PollSchedule = Omit<ConnectionDiscoveryRow, 'connectionId'> & {
      deadline: number | null; thrownFailures?: number; input: WatchedPollInput; observation: { dispose(): void };
    };
    const pollDeadlines = new Map<string, PollSchedule>();
    let discoverConnections = true;
    let changedConnectionIds = new Set<string>();
    const observations: Array<{ dispose(): void }> = [];
    // The polls this generation started and has not yet seen settle, keyed by
    // connection. It is the whole of the concurrency contract: a key that is
    // still present is a connection whose provider round trip is outstanding,
    // so this wake does not start a second one for it and per-connection order
    // survives without serializing the sweep. It is generation-local — no
    // durable queue, no retained connection cache, no second scheduler — and
    // the generation is not retired until every entry has drained.
    const inFlightPollsByConnectionId = new Map<string, Promise<void>>();
    // Collection pushes may wake maintenance during recovery; they do not
    // bring a failed due-work attempt forward from the owner's retry time.
    let dueWorkRetryAt = 0;
    let dueWorkDrain: Promise<number> | undefined;
    // An unset deadline parks the due queue until one of its inputs changes.
    let dueWorkAt: number | undefined = 0;
    const invalidateDueWork = () => {
      dueWorkAt = 0;
      wake.wake();
    };
    let reconcileHeldBots = true;
    const heldBotObservations = new Map<string, { dispose(): void }>();
    const changedHeldBotIds = new Set<string>();
    const releaseHeldBot = (sessionId: string) => {
      heldBotObservations.get(sessionId)?.dispose();
      heldBotObservations.delete(sessionId);
    };
    const observeHeldBot = (sessionId: string) => {
      if (heldBotObservations.has(sessionId)) return;
      const observation = context.services.sessions.watch({ sessionId }, event => {
        const session = event.kind === 'snapshot' ? event.items[0] : event.kind === 'upserted' ? event.item : undefined;
        if (session?.botPausedAt != null) return;
        changedHeldBotIds.add(sessionId);
        invalidateDueWork();
      });
      heldBotObservations.set(sessionId, observation);
    };
    const retainDiscussionAttempt = (attempt: Promise<unknown>, release: () => void): void => {
      const finish = () => {
        release();
        invalidateDueWork();
      };
      // A watch may have started a sweep before the failure set the backoff.
      // Keep custody until that sweep stops selecting rows.
      void attempt.then(finish, async error => {
        try {
          if (supervisorController.signal.aborted) return;
          dueWorkRetryAt = clock.now() + reconciliationIntervalMs;
          logIngressSupervisorFailure(context, 'due-work', error);
          if (dueWorkDrain !== undefined) await Promise.allSettled([dueWorkDrain]);
        } finally {
          finish();
        }
      });
    };
    const runPoll = options.runPoll ?? (async (input, workerContext) => await runConversationCheckpointedPollForInvocation(
      input, workerContext, options.pairing, { retainDiscussionAttempt },
    ));
    const runDueWork = options.runDueWork ?? (async (input, workerContext) => await runConversationIngressDueWorkForInvocation(
      input, workerContext, { retainDiscussionAttempt, observeHeldBot, releaseHeldBot },
    ));
    running = (async () => {
      try {
        const access = createChannelsCollectionAccess(requireChannelsAccountStorage(context), (status, error) => {
          updateRequired = true;
          context.services.logger.warn('[Channels] Account Collection requires an update', status);
          supervisorController.abort(error);
        });
        const observedProviders = createObservedProviderContributionsService(context.services.targetedContributions);
        observations.push(observedProviders);
        context = { ...context, services: { ...context.services,
          ...(observedProviders.targetedContributions === undefined ? {} : { targetedContributions: observedProviders.targetedContributions }),
          storage: {
            ...context.services.storage, account: access.storage,
          },
        } };
        const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
        // Only non-terminal due obligations (`due-at >= 0`) wake due-work;
        // terminal obligations omit `due-at` and must not wake the supervisor.
        observations.push(collection.watch({
          index: CHANNEL_STATE_INDEX_ID.byIngressDue,
          prefix: [CHANNEL_STATE_RECORD_KIND.ingressObligation],
          range: { lower: 0 },
          order: 'asc',
        }, notice => {
          if (notice.kind === 'reset') reconcileHeldBots = true;
          invalidateDueWork();
        }));
        const invalidateProviderConnections = (hint: ConversationProviderConnectionsInvalidatedV1 = {}) => {
          context.services.logger.info('[Channels] Provider connections invalidated', { phase: 'connectionsInvalidated' });
          void context.services.events.plugin.emit(CONVERSATION_PROVIDER_CONNECTIONS_INVALIDATED_EVENT_ID_V1, hint, { signal: supervisorController.signal })
            .then(result => context.services.logger.info('[Channels] Provider invalidation admitted', {
              phase: 'connectionsInvalidationAdmitted', subscriberCount: result.subscriberCount,
            }))
            .catch(error => logIngressSupervisorFailure(context, 'connection-discovery', error));
        };
        const invalidateProviderConnection = (connectionId: string, providerPluginId: string | undefined) => {
          invalidateProviderConnections(providerPluginId === undefined ? {} : { connection: { connectionId, providerPluginId } });
        };
        if (options.pairing !== undefined) observations.push(options.pairing.subscribe(() => invalidateProviderConnections()));
        observations.push(context.services.events.host.subscribe({
          eventId: '@happier/automation/event-sources-invalidated', scope: { kind: 'account' },
        }, event => {
          if (event.payload.definitionsChanged !== false) invalidateProviderConnections();
        }));
        observations.push(collection.watch({ index: CHANNEL_STATE_INDEX_ID.byKind,
          prefix: [CHANNEL_STATE_RECORD_KIND.connection], order: 'asc' }, notice => {
          if (notice?.kind === 'changed' && notice.rowIds?.length) {
            for (const rowId of notice.rowIds) changedConnectionIds.add(rowId);
          } else {
            discoverConnections = true;
            invalidateProviderConnections();
          }
          // Connection placement also decides which due rows this runner owns.
          invalidateDueWork();
        }));
        while (!supervisorController.signal.aborted) {
          wake.reset();
          const workerContext = {
            ...context,
            signal: supervisorController.signal,
          } satisfies BackgroundServiceContext;
          const now = clock.now();
          try {
            if (discoverConnections || changedConnectionIds.size > 0) {
              const fullDiscovery = discoverConnections;
              discoverConnections = false;
              const changedIds = changedConnectionIds;
              changedConnectionIds = new Set();
              const connections = await readCurrentConnections(workerContext, fullDiscovery ? undefined : changedIds).catch(error => {
                discoverConnections ||= fullDiscovery;
                for (const id of changedIds) changedConnectionIds.add(id);
                throw error;
              });
              const removedIds = new Set(fullDiscovery ? pollDeadlines.keys() : changedIds);
              for (const { connectionId } of connections) removedIds.delete(connectionId);
              for (const id of removedIds) {
                const schedule = pollDeadlines.get(id);
                if (schedule === undefined) continue;
                pollDeadlines.delete(id);
                schedule.observation.dispose();
                if (changedIds.has(id)) invalidateProviderConnection(id, schedule.providerPluginId);
              }
              for (const { connectionId, ...schedule } of connections) {
                const current = pollDeadlines.get(connectionId);
                if (changedIds.has(connectionId) && (current?.revision !== schedule.revision
                  || current?.providerPluginId !== schedule.providerPluginId)) {
                  invalidateProviderConnection(connectionId, schedule.providerPluginId);
                  if (current?.providerPluginId && current.providerPluginId !== schedule.providerPluginId) {
                    invalidateProviderConnection(connectionId, current.providerPluginId);
                  }
                }
                // An unchanged connection keeps its deadline and failure
                // progress. Endpoints follow only their desired target.
                const unchanged = current !== undefined && (schedule.durablePush
                  ? current.desiredKey === schedule.desiredKey
                  : current.revision === schedule.revision);
                if (unchanged) {
                  // The active poll retains this object to publish its deadline.
                  Object.assign(current, schedule);
                  continue;
                }
                const input: WatchedPollInput = current?.input ?? {};
                const observation = current?.observation ?? collection.watch({
                  ...POLL_INPUT_INDEX, prefixes: pollInputPrefixes(connectionId),
                }, notice => {
                  if (notice.kind === 'reset') {
                    // A restore can rebase the AccountChange cursor backwards.
                    input.coveredChangeCursor = undefined;
                  } else if (
                    coversPollInputNotice(input, notice)
                    || input.pending?.kind === 'reset'
                    || (input.pending !== undefined && notice.changeCursor <= input.pending.changeCursor)
                  ) return;
                  input.pending = notice;
                  wake.wake();
                });
                pollDeadlines.set(connectionId, { ...schedule, input, observation, deadline: 0 });
              }
            }
            const pollInputs = new Map<string, {
              schedule: PollSchedule;
              notice: PluginCollectionInvalidation | undefined;
              bindings: Array<readonly [string, number]>;
              checkpoints: Array<readonly [string, number]>;
            }>();
            for (const [connectionId, schedule] of pollDeadlines) {
              const input = schedule.input;
              const notice = takePollInputNotice(input);
              if (input.revision !== undefined && (notice === undefined || coversPollInputNotice(input, notice))) continue;
              pollInputs.set(connectionId, { schedule, notice, bindings: [], checkpoints: [] });
            }
            if (pollInputs.size > 0) {
              const prefixes = [...pollInputs.keys()].flatMap(pollInputPrefixes);
              let cursor: string | undefined;
              let coveredChangeCursor = Number.POSITIVE_INFINITY;
              try {
                do {
                  const page = await collection.query({ ...POLL_INPUT_INDEX, prefixes, limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
                    ...(cursor === undefined ? {} : { cursor }),
                  }, { signal: supervisorController.signal });
                  for (const row of page.rows) {
                    const connectionId = row.value[CHANNEL_STATE_FIELD.connectionId];
                    if (typeof connectionId !== 'string') continue;
                    const snapshot = pollInputs.get(connectionId);
                    if (snapshot === undefined) continue;
                    const kind = row.value[CHANNEL_STATE_FIELD.recordKind];
                    if (kind === CHANNEL_STATE_RECORD_KIND.binding) snapshot.bindings.push([row.rowId, row.revision]);
                    else if (kind === CHANNEL_STATE_RECORD_KIND.checkpoint) snapshot.checkpoints.push([row.rowId, row.revision]);
                  }
                  // Each page only covers its own rows.
                  coveredChangeCursor = Math.min(coveredChangeCursor, page.changeCursor);
                  cursor = page.nextCursor;
                } while (cursor !== undefined);
              } catch (error) {
                for (const { schedule, notice } of pollInputs.values()) schedule.input.pending ??= notice;
                throw error;
              }
              for (const [connectionId, { schedule, bindings, checkpoints }] of pollInputs) {
                const input = schedule.input;
                // A reset arriving during the read requires a new snapshot.
                if (input.pending?.kind !== 'reset') input.coveredChangeCursor = coveredChangeCursor;
                const revision = { binding: JSON.stringify(bindings), checkpoint: JSON.stringify(checkpoints) };
                // Only a changed input releases the stored schedule.
                if (input.revision !== undefined) {
                  const bindingChanged = input.revision.binding !== revision.binding;
                  const checkpointChanged = input.revision.checkpoint !== revision.checkpoint;
                  if (bindingChanged) invalidateProviderConnection(connectionId, schedule.providerPluginId);
                  if ((bindingChanged && !schedule.durablePush) || (checkpointChanged && schedule.deadline === null)) {
                    pollDeadlines.set(connectionId, { ...schedule, deadline: 0, thrownFailures: 0 });
                  }
                }
                input.revision = revision;
              }
            }
          } catch (error) {
            if (supervisorController.signal.aborted) break;
            logIngressSupervisorFailure(workerContext, 'connection-discovery', error);
            try {
              await wake.wait(clock, now + reconciliationIntervalMs);
            } catch {
              if (!supervisorController.signal.aborted) {
                throw new Error('Checkpointed poll supervisor retry wait failed.');
              }
            }
            continue;
          }
          // Durable ingress work needs a retained connection. An empty census
          // parks it until the connection watch wakes discovery again.
          if (pollDeadlines.size === 0) dueWorkAt = undefined;
          const serviceDueWork = dueWorkAt !== undefined && now >= Math.max(dueWorkAt, dueWorkRetryAt);
          if (serviceDueWork) {
            dueWorkAt = undefined;
            const heldBotIds = reconcileHeldBots ? null : [...changedHeldBotIds];
            if (reconcileHeldBots) for (const sessionId of heldBotObservations.keys()) releaseHeldBot(sessionId);
            reconcileHeldBots = false;
            changedHeldBotIds.clear();
            try {
              dueWorkDrain = runDueWork({ now, limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, heldBotIds }, workerContext);
              await dueWorkDrain;
            } catch (error) {
              if (supervisorController.signal.aborted) break;
              if (heldBotIds === null) reconcileHeldBots = true;
              else for (const id of heldBotIds) changedHeldBotIds.add(id);
              logIngressSupervisorFailure(workerContext, 'due-work', error);
              dueWorkRetryAt = clock.now() + reconciliationIntervalMs;
              dueWorkAt = 0;
            } finally {
              dueWorkDrain = undefined;
            }
          }
          for (const [connectionId, schedule] of pollDeadlines) {
            if (supervisorController.signal.aborted) break;
            // A provider long poll blocks for its own wait, not for the other
            // connections': awaiting each one in turn made connections share a
            // serial sweep, so the last connection waited for every earlier round trip before it was
            // polled again, and due work waited with it.
            if (inFlightPollsByConnectionId.has(connectionId)) continue;
            if (schedule.deadline === null) continue;
            const deadline = Math.max(schedule.deadline, schedule.retryAt ?? 0);
            if (deadline > now) {
              schedule.deadline = deadline;
              continue;
            }
            if (deadline === Number.POSITIVE_INFINITY) continue;
            // Replacing this scheduling projection on a connection change
            // prevents a retired job from overwriting its successor's wake.
            schedule.deadline = Number.POSITIVE_INFINITY;
            let wakeDueWorkAfterPoll = true;
            const poll = (async () => {
              try {
                if (schedule.durablePush && await convergeConversationConnectionEndpointForInvocation({ connectionId }, workerContext)) return;
                const result = await runPoll({ connectionId, waitMs: MAX_CONVERSATION_RECEIVE_WAIT_MS }, workerContext);
                if (result.kind === 'committed' && result.emptyPoll === true) {
                  wakeDueWorkAfterPoll = false;
                }
                if (pollDeadlines.get(connectionId) === schedule) {
                  schedule.thrownFailures = 0;
                  schedule.deadline = result.kind === 'retry' || result.kind === 'committed'
                    ? Math.min(Number.MAX_SAFE_INTEGER, clock.now() + (result.retryAfterMs ?? reconciliationIntervalMs))
                    : Number.POSITIVE_INFINITY;
                }
              } catch (error) {
                if (supervisorController.signal.aborted) return;
                logIngressSupervisorFailure(workerContext, 'poll', error, connectionId);
                if (pollDeadlines.get(connectionId) === schedule) {
                  // Storage/host failures can precede the durable poll-failure
                  // owner. Keep only this generation's scheduling progress here;
                  // returned retries still supply their own delay unchanged.
                  schedule.thrownFailures = (schedule.thrownFailures ?? 0) + 1;
                  schedule.deadline = classifySupervisorFailure(error)?.retryable === false
                    ? null : clock.now() + conversationRetryDelayMs(schedule.thrownFailures);
                }
              }
            })();
            inFlightPollsByConnectionId.set(connectionId, poll);
            // Released through `finally` on the settled promise rather than
            // inside the body: a poll that fails before its first suspension
            // point would otherwise release the key before it was recorded,
            // and the record written afterwards would mark that connection
            // permanently in flight for the rest of the generation.
            void poll.finally(() => {
              inFlightPollsByConnectionId.delete(connectionId);
              // Empty long-poll timeouts produced no due work; only wake the
              // loop to schedule the next poll deadline.
              if (wakeDueWorkAfterPoll) invalidateDueWork();
              else wake.wake();
            });
          }
          if (supervisorController.signal.aborted) break;
          if (serviceDueWork) {
            try {
              const nextDueAt = await readNextConversationIngressDueAtForInvocation(workerContext);
              // A push during the read still owns the next wake.
              dueWorkAt ??= nextDueAt;
            } catch (error) {
              if (supervisorController.signal.aborted) break;
              logIngressSupervisorFailure(workerContext, 'due-work', error);
              dueWorkRetryAt = clock.now() + reconciliationIntervalMs;
              dueWorkAt = 0;
            }
          }
          // An in-flight predecessor already wakes its successor on completion.
          const deadlines = [...pollDeadlines]
            .filter(([connectionId]) => !inFlightPollsByConnectionId.has(connectionId))
            .map(([, schedule]) => schedule.deadline)
            .filter((value): value is number => value !== null && Number.isFinite(value));
          if (dueWorkAt !== undefined) deadlines.push(Math.max(dueWorkAt, dueWorkRetryAt));
          try {
            await wake.wait(clock, deadlines.length === 0 ? undefined : Math.min(...deadlines));
          } catch {
            if (!supervisorController.signal.aborted) {
              throw new Error('Checkpointed poll supervisor wait failed.');
            }
          }
        }
      } finally {
        for (const observation of observations) observation.dispose();
        for (const sessionId of heldBotObservations.keys()) releaseHeldBot(sessionId);
        for (const schedule of pollDeadlines.values()) schedule.observation.dispose();
        wake.dispose();
        // Provider I/O this generation started still belongs to it. Resolving
        // while a poll is outstanding would let the replacement generation
        // admitted by `run` poll the same connection concurrently, and would
        // let `dispose` report a stopped service that is still calling out.
        await Promise.allSettled(inFlightPollsByConnectionId.values());
        await settleConversationIngressAttemptsForInvocation({ signal: supervisorController.signal });
        context.signal.removeEventListener('abort', abortFromContext);
        controller = null;
      }
    })();
    try {
      await running;
    } finally {
      running = null;
    }
  };

  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    controller?.abort(new Error('Checkpointed poll supervisor was disposed.'));
    await running;
  };

  return Object.freeze({ run, dispose });
}
