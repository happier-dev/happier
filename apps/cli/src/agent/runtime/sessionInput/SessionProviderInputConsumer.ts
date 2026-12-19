import type { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { readAuthenticationStatus } from '@/api/client/httpStatusError';
import { logger } from '@/ui/logger';
import {
  DEFAULT_SESSION_METADATA_WAIT_RETRY_BACKOFF_MS,
  waitForSessionMetadataRetryBackoff,
} from '@/agent/runtime/sessionMetadataWaitRetryBackoff';

import type {
  ActiveTurnPendingPumpOptions,
  DrainPendingOptions,
  DrainPendingResult,
  MessageBatch,
  PendingInputSelection,
  PendingForegroundSteerability,
  PendingQueueDeliveryTiming,
  PendingMaterializationReconcileWhenEmpty,
  PendingMaterializationResult,
  SessionProviderInputConsumer,
  SessionProviderInputConsumerSession,
} from './types';
import { readPendingLocalId } from '@happier-dev/protocol';
import type { RuntimeActivitySnapshotTail } from '@/api/session/mutations/createSessionMutationOutbox';
import type {
  MaterializeNextPendingOptions,
  PendingMaterializationDiagnosticPhase,
} from '@/api/session/sessionClientPort';

const PENDING_INPUT_SLOW_PHASE_DIAGNOSTIC_MS = 30_000;

export class PendingQueueMaterializationAuthError extends Error {
  constructor() {
    super('Pending queue materialization stopped after supervisor authentication failure');
    this.name = 'PendingQueueMaterializationAuthError';
  }
}

export type { SessionProviderInputConsumerSession };

export interface SessionProviderInputConsumerOptions<Mode, Message> {
  messageQueue: MessageQueue2<Mode, Message>;
  session: SessionProviderInputConsumerSession;
  onMetadataUpdate?: ((abortSignal: AbortSignal) => void | Promise<void>) | null | undefined;
  reconcileWhenEmpty?: PendingMaterializationReconcileWhenEmpty | undefined;
  activeTurnSteerability?: PendingForegroundSteerability | undefined;
  resolveActiveTurnSteerability?: (() => PendingForegroundSteerability) | undefined;
  pendingQueueDeliveryTiming?: PendingQueueDeliveryTiming | undefined;
  resolvePendingQueueDeliveryTiming?: (() => PendingQueueDeliveryTiming | undefined) | undefined;
  metadataWaitRetryBackoffMs?: number | undefined;
}

type WakeWinner =
  | { kind: 'queue'; hasMessages: boolean }
  | { kind: 'meta'; ok: boolean };

function buildMaterializeOptions(
  reconcileWhenEmpty: PendingMaterializationReconcileWhenEmpty,
  activeTurnSteerability: PendingForegroundSteerability | undefined,
  pendingQueueDeliveryTiming: PendingQueueDeliveryTiming | undefined,
  expectedRuntimeActivityRevision?: number,
): MaterializeNextPendingOptions {
  return {
    reconcileWhenEmpty,
    ...(activeTurnSteerability ? { activeTurnSteerability } : {}),
    ...(pendingQueueDeliveryTiming ? { pendingQueueDeliveryTiming } : {}),
    ...(expectedRuntimeActivityRevision !== undefined ? { expectedRuntimeActivityRevision } : {}),
  };
}

function readCommittedIdleRuntimeActivityRevision(
  tail: RuntimeActivitySnapshotTail,
): number | undefined {
  const settlement = tail.settlement;
  if (tail.custody !== null || settlement === null) return undefined;
  if (
    typeof settlement.identity.mutationKey !== 'string'
    || settlement.identity.mutationKey.trim().length === 0
    || !Number.isSafeInteger(settlement.identity.admissionOrder)
    || settlement.identity.admissionOrder <= 0
    || (settlement.result !== 'applied' && settlement.result !== 'unchanged')
    || settlement.desiredValue.state !== 'idle'
    || settlement.desiredValue.activeCount !== 0
    || settlement.committedProjection.state !== 'idle'
    || settlement.committedProjection.activeCount !== 0
    || !Number.isSafeInteger(settlement.committedRevision)
    || settlement.committedRevision < 0
    || settlement.committedProjection.revision !== settlement.committedRevision
  ) return undefined;
  return settlement.committedRevision;
}

async function materializeWithRuntimeActivityTail(
  session: SessionProviderInputConsumerSession,
  options: ReturnType<typeof buildMaterializeOptions>,
  abortSignal: AbortSignal,
): Promise<PendingMaterializationResult> {
  const first = await observePendingInputPhase(
    'materialize',
    async (onDiagnosticPhase) => await session.materializeNextPendingMessageSafely({
      ...options,
      onDiagnosticPhase,
    }),
  );
  if (first.type !== 'deferred' || first.reason !== 'runtime_activity_unknown') return first;

  while (!abortSignal.aborted) {
    const tail = session.readRuntimeActivitySnapshotTail?.();
    if (!tail) return first;
    const expectedRuntimeActivityRevision = readCommittedIdleRuntimeActivityRevision(tail);
    if (expectedRuntimeActivityRevision !== undefined) {
      return await observePendingInputPhase(
        'materialize_runtime_tail_retry',
        async (onDiagnosticPhase) => await session.materializeNextPendingMessageSafely({
          ...options,
          expectedRuntimeActivityRevision,
          onDiagnosticPhase,
        }),
      );
    }
    if (tail.custody === null || !session.waitForRuntimeActivitySnapshotTailChange) return first;
    if (!await session.waitForRuntimeActivitySnapshotTailChange(tail.sequence, abortSignal)) return first;
  }
  return first;
}

function readActiveTurnSteerability(opts: {
  activeTurnSteerability?: PendingForegroundSteerability | undefined;
  resolveActiveTurnSteerability?: (() => PendingForegroundSteerability) | undefined;
}): PendingForegroundSteerability | undefined {
  return opts.resolveActiveTurnSteerability?.() ?? opts.activeTurnSteerability;
}

function readPendingQueueDeliveryTiming(opts: {
  pendingQueueDeliveryTiming?: PendingQueueDeliveryTiming | undefined;
  resolvePendingQueueDeliveryTiming?: (() => PendingQueueDeliveryTiming | undefined) | undefined;
}): PendingQueueDeliveryTiming | undefined {
  return opts.resolvePendingQueueDeliveryTiming?.() ?? opts.pendingQueueDeliveryTiming;
}

function buildAttemptOptions(
  activeTurnSteerability: PendingForegroundSteerability | undefined,
  pendingQueueDeliveryTiming: PendingQueueDeliveryTiming | undefined,
): {
  activeTurnSteerability?: PendingForegroundSteerability;
  pendingQueueDeliveryTiming?: PendingQueueDeliveryTiming;
} {
  return {
    ...(activeTurnSteerability ? { activeTurnSteerability } : {}),
    ...(pendingQueueDeliveryTiming ? { pendingQueueDeliveryTiming } : {}),
  };
}

function logInputConsumerMaterializationDecision(opts: {
  source: 'waitForNextInput' | 'drainPending';
  reconcileWhenEmpty: PendingMaterializationReconcileWhenEmpty;
  activeTurnSteerability: PendingForegroundSteerability | undefined;
  result: PendingMaterializationResult;
}): void {
  logger.infoFile('[pendingQueue] input consumer materialization decision', {
    source: opts.source,
    reconcileWhenEmpty: opts.reconcileWhenEmpty,
    activeTurnSteerability: opts.activeTurnSteerability ?? 'unsteerable',
    resultType: opts.result.type,
    ...(opts.result.type === 'materialized'
      ? {
          localId: opts.result.localId,
          seq: opts.result.seq,
        }
      : {}),
    ...(opts.result.type === 'deferred' ? { deferredReason: opts.result.reason } : {}),
  });
}

function readPendingDeliveryLocalIdsFromError(error: unknown): string[] {
  if (!error || typeof error !== 'object') return [];
  const record = error as {
    localId?: unknown;
    localIds?: unknown;
    userMessageLocalIds?: unknown;
  };
  const rawValues = [
    record.localId,
    ...(Array.isArray(record.localIds) ? record.localIds : []),
    ...(Array.isArray(record.userMessageLocalIds) ? record.userMessageLocalIds : []),
  ];
  const seen = new Set<string>();
  const localIds: string[] = [];
  for (const rawValue of rawValues) {
    const localId = readPendingLocalId(rawValue) ?? '';
    if (!localId || seen.has(localId)) continue;
    seen.add(localId);
    localIds.push(localId);
  }
  return localIds;
}

export function createSessionProviderInputConsumer<Mode, Message>(
  opts: SessionProviderInputConsumerOptions<Mode, Message>,
): SessionProviderInputConsumer<Mode, Message> {
  let waitForNextInputTurn: Promise<void> = Promise.resolve();
  let drainPendingTurn: Promise<void> = Promise.resolve();
  let providerInputAdmissionOpen = true;
  let activeProviderInputDispatches = 0;
  let activePendingMaterializationRequests = 0;
  let providerInputBatchReserved = false;
  const retainedBatches: MessageBatch<Mode, Message>[] = [];
  const reservesPendingDelivery = (batch: MessageBatch<Mode, Message>): boolean =>
    batch.pendingProviderAction !== undefined && batch.userMessageLocalIds?.length === 1;
  const activeProviderInputAdmissionWorkDrainWaiters = new Set<() => void>();

  const notifyProviderInputAdmissionWorkDrained = (): void => {
    if (activeProviderInputDispatches > 0 || activePendingMaterializationRequests > 0) return;
    for (const notify of [...activeProviderInputAdmissionWorkDrainWaiters]) {
      activeProviderInputAdmissionWorkDrainWaiters.delete(notify);
      notify();
    }
  };

  const waitForActiveProviderInputAdmissionWork = async (): Promise<void> => {
    while (activeProviderInputDispatches > 0 || activePendingMaterializationRequests > 0) {
      await new Promise<void>((resolve) => activeProviderInputAdmissionWorkDrainWaiters.add(resolve));
    }
  };

  const runProviderInputDispatch = async <Value>(dispatchOpts: Readonly<{
    abortSignal: AbortSignal;
    dispatch: () => Promise<Value>;
  }>): Promise<Readonly<{ status: 'dispatched'; value: Value }> | Readonly<{ status: 'cancelled' }>> => {
    if (!providerInputAdmissionOpen || dispatchOpts.abortSignal.aborted) {
      return { status: 'cancelled' };
    }
    // This increment and closeProviderInputAdmissionAndWaitForDispatches's flag write are
    // synchronous, establishing the one event-loop order for replacement versus dispatch.
    providerInputBatchReserved = false;
    activeProviderInputDispatches += 1;
    try {
      return { status: 'dispatched', value: await dispatchOpts.dispatch() };
    } finally {
      activeProviderInputDispatches -= 1;
      notifyProviderInputAdmissionWorkDrained();
    }
  };

  let currentSession = opts.session;
  let sessionBindingGeneration = 0;
  let sessionRebindWaitController = new AbortController();
  let currentDrainClaimTurnToken: unknown = undefined;

  const admissionTrackedSession: SessionProviderInputConsumerSession = {
    materializeNextPendingMessageSafely: async (materializeOpts) => {
      if (!providerInputAdmissionOpen || retainedBatches.some(reservesPendingDelivery)) {
        return { type: 'no_pending' };
      }
      activePendingMaterializationRequests += 1;
      try {
        const targetSession = currentSession;
        let result: PendingMaterializationResult;
        try {
          result = await targetSession.materializeNextPendingMessageSafely(materializeOpts);
        } catch (error) {
          if ((!providerInputAdmissionOpen || targetSession !== currentSession) && readAuthenticationStatus(error) !== null) {
            return { type: 'deferred', reason: 'request_auth_source_cutover' };
          }
          throw error;
        }
        const isObsoleteSession = !providerInputAdmissionOpen || targetSession !== currentSession;
        if (
          isObsoleteSession
          && (
            result.type === 'auth_failure'
            || (result.type === 'deferred' && result.reason === 'supervisor_auth_failed')
          )
        ) {
          return { type: 'deferred', reason: 'request_auth_source_cutover' };
        }
        // Only admission close fails closed on a late materialized row. `rebindSession` only
        // transitions from an offline stub to the online session and must not block a live
        // materialized row (where `blockPendingMessageDelivery` can return `true` on transient
        // errors without durable effect, or collide with a message already queued for dispatch).
        if (!providerInputAdmissionOpen && result.type === 'materialized') {
          const localId = readPendingLocalId(result.localId);
          if (localId && targetSession.blockPendingMessageDelivery) {
            const blocked = await targetSession.blockPendingMessageDelivery({
              localIds: [localId],
              reason: 'unknown',
            }).catch(() => false);
            return blocked === true
              ? { type: 'no_pending' }
              : { type: 'retryable_transport' };
          }
          return { type: 'retryable_transport' };
        }
        return result;
      } finally {
        activePendingMaterializationRequests -= 1;
        notifyProviderInputAdmissionWorkDrained();
      }
    },
    waitForPendingEligibilityUpdate: async (abortSignal) => {
      if (abortSignal?.aborted || !providerInputAdmissionOpen) return false;
      const rebindController = sessionRebindWaitController;
      const waitSignal = abortSignal
        ? AbortSignal.any([abortSignal, rebindController.signal])
        : rebindController.signal;
      const result = await currentSession.waitForPendingEligibilityUpdate(waitSignal);
      if (rebindController.signal.aborted && !abortSignal?.aborted && providerInputAdmissionOpen) {
        return true;
      }
      return result;
    },
    waitForMetadataUpdate: async (abortSignal) => {
      if (abortSignal?.aborted || !providerInputAdmissionOpen) return false;
      const targetSession = currentSession;
      const rebindController = sessionRebindWaitController;
      const waitSignal = abortSignal
        ? AbortSignal.any([abortSignal, rebindController.signal])
        : rebindController.signal;
      if (typeof targetSession.waitForMetadataUpdate !== 'function') {
        const rebound = await new Promise<boolean>((resolve) => {
          if (waitSignal.aborted) {
            resolve(rebindController.signal.aborted && !abortSignal?.aborted);
            return;
          }
          const onAbort = () => {
            resolve(rebindController.signal.aborted && !abortSignal?.aborted);
          };
          waitSignal.addEventListener('abort', onAbort, { once: true });
        });
        if (rebound && providerInputAdmissionOpen) {
          return true;
        }
        return false;
      }
      const result = await targetSession.waitForMetadataUpdate(waitSignal);
      if (rebindController.signal.aborted && !abortSignal?.aborted && providerInputAdmissionOpen) {
        return true;
      }
      return result;
    },
    readRuntimeActivitySnapshotTail: () => currentSession.readRuntimeActivitySnapshotTail?.(),
    waitForRuntimeActivitySnapshotTailChange: async (sequence, signal) => {
      const fn = currentSession.waitForRuntimeActivitySnapshotTailChange;
      if (!fn) return false;
      const rebindController = sessionRebindWaitController;
      const waitSignal = signal
        ? AbortSignal.any([signal, rebindController.signal])
        : rebindController.signal;
      const result = await fn.call(currentSession, sequence, waitSignal);
      if (rebindController.signal.aborted && !signal?.aborted && providerInputAdmissionOpen) {
        return true;
      }
      return result;
    },
    shouldAttemptPendingMaterialization: (attemptOpts) =>
      currentSession.shouldAttemptPendingMaterialization?.(attemptOpts) ?? true,
    reconcilePendingQueueState: async (reconcileOpts) =>
      await currentSession.reconcilePendingQueueState?.(reconcileOpts),
    blockPendingMessageDelivery: async (params) =>
      (await currentSession.blockPendingMessageDelivery?.(params)) ?? false,
  };

  const reconcileReservedProviderInputBatch = async (): Promise<void> => {
    const targetSession = currentSession;
    if (
      !providerInputBatchReserved
      || !targetSession.reconcilePendingQueueState
      || !targetSession.shouldAttemptPendingMaterialization
    ) {
      return;
    }

    try {
      await targetSession.reconcilePendingQueueState({ force: false });
    } catch (error) {
      logger.debug('[pendingQueue] reserved provider-input reconciliation deferred', {
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (currentSession !== targetSession) {
      return;
    }
    const activeTurnSteerability = readActiveTurnSteerability(opts);
    const pendingQueueDeliveryTiming = readPendingQueueDeliveryTiming(opts);
    if (
      targetSession.shouldAttemptPendingMaterialization?.(
        buildAttemptOptions(activeTurnSteerability, pendingQueueDeliveryTiming),
      )
    ) {
      providerInputBatchReserved = false;
    }
  };

  const drainPending = async (drainOpts?: DrainPendingOptions): Promise<DrainPendingResult> => {
    const previousTurn = drainPendingTurn;
    let releaseTurn: () => void = () => {};
    const currentTurn = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    drainPendingTurn = previousTurn.catch(() => undefined).then(() => currentTurn);

    try {
      const abortSignal = drainOpts?.abortSignal ?? new AbortController().signal;
      const canStart = await waitForSerializedWaitTurn(previousTurn, abortSignal);
      if (!canStart) {
        return { materialized: 0, stoppedReason: 'aborted' };
      }
      if (retainedBatches.length > 0 || opts.messageQueue.size() > 0) {
        return { materialized: 0, stoppedReason: 'drain_disallowed' };
      }
      // A provider loop normally releases this reservation by dispatching the returned batch or
      // requesting its next input. If the exact durable row is instead resolved/discarded outside
      // that loop, reuse the session client's authoritative localId reconciliation before letting
      // the anonymous local reservation hide later Pending work.
      await reconcileReservedProviderInputBatch();
      if (providerInputBatchReserved) {
        return { materialized: 0, stoppedReason: 'drain_disallowed' };
      }
      const callerShouldContinue = drainOpts?.shouldContinue;
      const previousDrainClaimTurnToken = currentDrainClaimTurnToken;
      currentDrainClaimTurnToken = drainOpts?.claimTurnToken;
      try {
        return await drainPendingMessages(withDefaultDrainOptions(
          admissionTrackedSession,
          opts.activeTurnSteerability,
          opts.resolveActiveTurnSteerability,
          opts.pendingQueueDeliveryTiming,
          opts.resolvePendingQueueDeliveryTiming,
          {
            ...drainOpts,
            shouldContinue: () => (
              providerInputAdmissionOpen
              && (callerShouldContinue?.() ?? true)
            ),
          },
        ));
      } finally {
        currentDrainClaimTurnToken = previousDrainClaimTurnToken;
      }
    } finally {
      releaseTurn();
    }
  };

  return {
    runProviderInputDispatch,
    async closeProviderInputAdmissionAndWaitForDispatches() {
      providerInputAdmissionOpen = false;
      await waitForActiveProviderInputAdmissionWork();
    },
    async waitForNextInput(waitOpts) {
      const previousTurn = waitForNextInputTurn;
      let releaseTurn: () => void = () => {};
      const currentTurn = new Promise<void>((resolve) => {
        releaseTurn = resolve;
      });
      waitForNextInputTurn = previousTurn.catch(() => undefined).then(() => currentTurn);

      try {
        const selection = waitOpts.selection;
        const waitSignal = selection
          ? AbortSignal.any([waitOpts.abortSignal, selection.signal])
          : waitOpts.abortSignal;
        const canStart = await waitForSerializedWaitTurn(previousTurn, waitSignal);
        if (!canStart || waitSignal.aborted || !providerInputAdmissionOpen) {
          return null;
        }
        // Requesting the next input is the provider loop's acknowledgement that the previously
        // returned batch has left the dequeue-to-invocation gap. This is the completion signal
        // for long-lived provider dispatches that consume multiple batches within one dispatch.
        providerInputBatchReserved = false;
        const accepts = selection?.accepts;
        const onMetadataUpdate = waitOpts.onMetadataUpdate === undefined
          ? opts.onMetadataUpdate
          : waitOpts.onMetadataUpdate;
        let index = retainedBatches.findIndex((batch) => accepts?.(batch.pendingProviderAction) ?? true);
        if (index < 0) {
          const batch = await waitForNextInput({
            ...opts,
            onMetadataUpdate,
            session: admissionTrackedSession,
            abortSignal: waitSignal,
            accepts,
            isProviderInputAdmissionOpen: () => providerInputAdmissionOpen,
            getSessionBindingGeneration: () => sessionBindingGeneration,
            getSessionRebindSignal: () => sessionRebindWaitController.signal,
          });
          if (!batch) return null;
          // Keep the dequeued batch, including isolation and Pending attribution, until a
          // compatible live waiter receives it. Only the serialized wait can move this custody.
          index = retainedBatches.push(batch) - 1;
        }
        await callMetadataUpdate(onMetadataUpdate, waitSignal);
        if (waitSignal.aborted || !providerInputAdmissionOpen) return null;
        const [batch] = retainedBatches.splice(index, 1);
        providerInputBatchReserved = reservesPendingDelivery(batch);
        return batch;
      } finally {
        releaseTurn();
      }
    },
    drainPending,
    async pumpPendingWhileActive(pumpOpts) {
      await pumpPendingWhileActive({
        ...pumpOpts,
        waitForPendingEligibilityUpdate: admissionTrackedSession.waitForPendingEligibilityUpdate,
        getSessionBindingGeneration: () => sessionBindingGeneration,
        getSessionRebindSignal: () => sessionRebindWaitController.signal,
        drainPending,
      });
    },
    getActiveDrainClaimTurnToken: () => currentDrainClaimTurnToken,
    rebindSession(nextSession) {
      if (currentSession === nextSession) return;
      currentSession = nextSession;
      sessionBindingGeneration += 1;
      const previous = sessionRebindWaitController;
      sessionRebindWaitController = new AbortController();
      try {
        previous.abort('session_rebound');
      } catch {
        // ignore
      }
    },
  };
}

async function pumpPendingWhileActive(
  opts: ActiveTurnPendingPumpOptions & Readonly<{
    waitForPendingEligibilityUpdate: SessionProviderInputConsumerSession['waitForPendingEligibilityUpdate'];
    getSessionBindingGeneration?: () => number;
    getSessionRebindSignal?: () => AbortSignal;
    drainPending: (drainOpts?: DrainPendingOptions) => Promise<DrainPendingResult>;
  }>,
): Promise<void> {
  while (!opts.abortSignal.aborted && (opts.shouldContinue?.() ?? true)) {
    const wakeController = new AbortController();
    const onAbort = () => wakeController.abort(opts.abortSignal.reason);
    opts.abortSignal.addEventListener('abort', onAbort, { once: true });
    if (opts.abortSignal.aborted) wakeController.abort(opts.abortSignal.reason);

    let passDirty = false;
    const armedWake = waitForWakeSignal({
      waitForPendingEligibilityUpdate: opts.waitForPendingEligibilityUpdate,
      getSessionBindingGeneration: opts.getSessionBindingGeneration,
      getSessionRebindSignal: opts.getSessionRebindSignal,
      controller: wakeController,
      metadataWaitRetryBackoffMs: DEFAULT_SESSION_METADATA_WAIT_RETRY_BACKOFF_MS,
    }).then((winner) => {
      const updated = winner.kind === 'meta' ? winner.ok : winner.hasMessages;
      if (updated) passDirty = true;
      return updated;
    });

    try {
      const result = await opts.drainPending({
        ...opts,
        abortSignal: opts.abortSignal,
      });
      if (
        opts.abortSignal.aborted
        || !(opts.shouldContinue?.() ?? true)
        || result.stoppedReason === 'aborted'
        || result.stoppedReason === 'auth_failure'
      ) return;
      if (passDirty) continue;
      if (!await armedWake) return;
    } finally {
      opts.abortSignal.removeEventListener('abort', onAbort);
      wakeController.abort('active-turn-pending-pass-complete');
    }
  }
}

async function waitForSerializedWaitTurn(previousTurn: Promise<void>, abortSignal: AbortSignal): Promise<boolean> {
  if (abortSignal.aborted) {
    return false;
  }

  return await new Promise<boolean>((resolve) => {
    let done = false;

    const finish = (canStart: boolean) => {
      if (done) return;
      done = true;
      abortSignal.removeEventListener('abort', onAbort);
      resolve(canStart);
    };

    const onAbort = () => finish(false);
    abortSignal.addEventListener('abort', onAbort, { once: true });

    previousTurn.then(
      () => finish(true),
      () => finish(true),
    );
  });
}

async function waitForNextInput<Mode, Message>(
  opts: SessionProviderInputConsumerOptions<Mode, Message> & {
    abortSignal: AbortSignal;
    accepts?: PendingInputSelection['accepts'] | undefined;
    isProviderInputAdmissionOpen: () => boolean;
    getSessionBindingGeneration?: () => number;
    getSessionRebindSignal?: () => AbortSignal;
  },
): Promise<MessageBatch<Mode, Message> | null> {
  const metadataWaitRetryBackoffMs = opts.metadataWaitRetryBackoffMs ?? DEFAULT_SESSION_METADATA_WAIT_RETRY_BACKOFF_MS;
  let timedMaterializationRejoinConsumed = false;

  while (true) {
    if (opts.abortSignal.aborted || !opts.isProviderInputAdmissionOpen()) {
      return null;
    }
    // Arm ordinary wakes before the complete reconcile/materialize pass. A wake at any awaited
    // phase marks this pass dirty and forces a full re-run; it never materializes directly.
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    opts.abortSignal.addEventListener('abort', onAbort, { once: true });
    if (opts.abortSignal.aborted) controller.abort();
    let passDirty = false;
    const wakePromise = waitForWakeSignal({
      messageQueue: opts.messageQueue,
      accepts: opts.accepts,
      waitForPendingEligibilityUpdate: opts.session.waitForPendingEligibilityUpdate,
      waitForMetadataUpdate: opts.session.waitForMetadataUpdate,
      onMetadataUpdate: opts.onMetadataUpdate,
      getSessionBindingGeneration: opts.getSessionBindingGeneration,
      getSessionRebindSignal: opts.getSessionRebindSignal,
      controller,
      metadataWaitRetryBackoffMs,
    }).then((winner) => {
      passDirty = true;
      return winner;
    });

    const existingBatch = await collectQueuedBatch(opts.messageQueue, opts.abortSignal, opts.accepts);
    if (existingBatch) {
      controller.abort('sessionProviderInputConsumer-batch');
      opts.abortSignal.removeEventListener('abort', onAbort);
      return existingBatch;
    }

    const materializationRetryAfterMs = await materializePendingMessage(opts);
    if (!opts.isProviderInputAdmissionOpen()) return null;

    const materializedBatch = await collectQueuedBatch(opts.messageQueue, opts.abortSignal, opts.accepts);
    if (materializedBatch) {
      controller.abort('sessionProviderInputConsumer-materialized');
      opts.abortSignal.removeEventListener('abort', onAbort);
      return materializedBatch;
    }

    if (materializationRetryAfterMs !== null && !timedMaterializationRejoinConsumed) {
      timedMaterializationRejoinConsumed = true;
      const retryOrWake = await Promise.race([
        wakePromise.then((winner) => ({ kind: 'wake' as const, winner })),
        waitForSessionMetadataRetryBackoff({
          abortSignal: controller.signal,
          backoffMs: materializationRetryAfterMs,
        }).then(() => ({ kind: 'retry' as const })),
      ]);
      controller.abort('sessionProviderInputConsumer-materialization-retry');
      opts.abortSignal.removeEventListener('abort', onAbort);
      if (opts.abortSignal.aborted || !opts.isProviderInputAdmissionOpen()) return null;
      if (retryOrWake.kind === 'wake') {
        if (retryOrWake.winner.kind === 'queue' && !retryOrWake.winner.hasMessages) return null;
        if (retryOrWake.winner.kind === 'meta' && retryOrWake.winner.ok) {
          await callMetadataUpdate(opts.onMetadataUpdate, opts.abortSignal);
        }
      }
      continue;
    }

    try {
      if (opts.messageQueue.hasEligibleMessages(opts.accepts) || passDirty || !opts.isProviderInputAdmissionOpen()) {
        controller.abort('sessionProviderInputConsumer-dirty-pass');
        if (!opts.isProviderInputAdmissionOpen()) return null;
        if (passDirty) {
          const dirtyWinner = await wakePromise;
          if (dirtyWinner.kind === 'meta' && dirtyWinner.ok) {
            await callMetadataUpdate(opts.onMetadataUpdate, opts.abortSignal);
          }
        }
        continue;
      }

      const winner = await wakePromise;

      if (winner.kind === 'meta' && !winner.ok) {
        controller.abort('sessionProviderInputConsumer-meta-false');

        if (opts.abortSignal.aborted) {
          return null;
        }

        continue;
      }

      controller.abort('sessionProviderInputConsumer');

      if (winner.kind === 'queue' && !winner.hasMessages) return null;
      if (winner.kind === 'meta' && winner.ok) {
        await callMetadataUpdate(opts.onMetadataUpdate, opts.abortSignal);
      }
      controller.abort('sessionProviderInputConsumer-rerun');
      continue;
    } finally {
      opts.abortSignal.removeEventListener('abort', onAbort);
    }
  }
}

async function collectQueuedBatch<Mode, Message>(
  messageQueue: MessageQueue2<Mode, Message>,
  abortSignal: AbortSignal,
  accepts?: PendingInputSelection['accepts'],
): Promise<MessageBatch<Mode, Message> | null> {
  if (!messageQueue.hasEligibleMessages(accepts)) return null;
  return await messageQueue.waitForMessagesAndGetAsString(abortSignal, accepts);
}

async function materializePendingMessage<Mode, Message>(
  opts: SessionProviderInputConsumerOptions<Mode, Message> & {
    abortSignal: AbortSignal;
    isProviderInputAdmissionOpen: () => boolean;
  },
): Promise<number | null> {
  const reconcileWhenEmpty = opts.reconcileWhenEmpty ?? 'skip';
  let activeTurnSteerability = readActiveTurnSteerability(opts);
  let result: PendingMaterializationResult;
  try {
    if (!opts.isProviderInputAdmissionOpen()) return null;
    activeTurnSteerability = readActiveTurnSteerability(opts);
    const pendingQueueDeliveryTiming = readPendingQueueDeliveryTiming(opts);
    result = await materializeWithRuntimeActivityTail(
      opts.session,
      buildMaterializeOptions(
        reconcileWhenEmpty,
        activeTurnSteerability,
        pendingQueueDeliveryTiming,
      ),
      opts.abortSignal,
    );
  } catch (error) {
    if (
      opts.abortSignal.aborted
      && error instanceof Error
      && error.name === 'AbortError'
    ) return null;
    if (readAuthenticationStatus(error) !== null) {
      throw new PendingQueueMaterializationAuthError();
    }
    logger.debug('[pendingQueue] input consumer materialization failed (non-fatal)', error);
    const localIds = readPendingDeliveryLocalIdsFromError(error);
    if (localIds.length === 1 && opts.session.blockPendingMessageDelivery) {
      await opts.session.blockPendingMessageDelivery({
        localIds,
        reason: 'unknown',
      });
    }
    return null;
  }
  logInputConsumerMaterializationDecision({
    source: 'waitForNextInput',
    reconcileWhenEmpty,
    activeTurnSteerability,
    result,
  });
  if (result.type === 'materialized') {
    // The transcript update path owns queue delivery; do not synthesize a provider batch from the pending payload.
    return null;
  }
  if (result.type === 'auth_failure') {
    throw new PendingQueueMaterializationAuthError();
  }
  if (result.type === 'deferred' && result.reason === 'supervisor_auth_failed') {
    throw new PendingQueueMaterializationAuthError();
  }
  if (result.type !== 'retryable_transport' || !opts.isProviderInputAdmissionOpen()) return null;

  // A transport retry without a server-provided delay can otherwise consume the only
  // eligibility wake and then wait forever for another event. Reuse the session client's
  // authoritative reconciliation hook before one bounded local retry; connection recovery
  // remains responsible for publishing subsequent wakes, so this is not a polling loop.
  if (opts.session.reconcilePendingQueueState) {
    await Promise.resolve(opts.session.reconcilePendingQueueState({ force: true })).catch((error: unknown) => {
      logger.debug('[pendingQueue] retryable transport reconciliation failed (non-fatal)', error);
    });
  }
  return result.retryAfterMs
    ?? opts.metadataWaitRetryBackoffMs
    ?? DEFAULT_SESSION_METADATA_WAIT_RETRY_BACKOFF_MS;
}

function withDefaultDrainOptions(
  session: SessionProviderInputConsumerSession,
  defaultActiveTurnSteerability: PendingForegroundSteerability | undefined,
  defaultResolveActiveTurnSteerability: (() => PendingForegroundSteerability) | undefined,
  defaultPendingQueueDeliveryTiming: PendingQueueDeliveryTiming | undefined,
  defaultResolvePendingQueueDeliveryTiming: (() => PendingQueueDeliveryTiming | undefined) | undefined,
  drainOpts: DrainPendingOptions | undefined,
): DrainPendingOptions & { session: SessionProviderInputConsumerSession } {
  const steerabilityOverride = drainOpts?.activeTurnSteerability !== undefined;
  const deliveryTimingOverride = drainOpts?.pendingQueueDeliveryTiming !== undefined;

  return {
    ...(drainOpts ?? {}),
    session,
    activeTurnSteerability: drainOpts?.activeTurnSteerability ?? defaultActiveTurnSteerability,
    resolveActiveTurnSteerability: drainOpts?.resolveActiveTurnSteerability
      ?? (steerabilityOverride ? undefined : defaultResolveActiveTurnSteerability),
    pendingQueueDeliveryTiming: drainOpts?.pendingQueueDeliveryTiming ?? defaultPendingQueueDeliveryTiming,
    resolvePendingQueueDeliveryTiming: drainOpts?.resolvePendingQueueDeliveryTiming
      ?? (deliveryTimingOverride ? undefined : defaultResolvePendingQueueDeliveryTiming),
  };
}

async function drainPendingMessages(
  opts: DrainPendingOptions & { session: SessionProviderInputConsumerSession },
): Promise<DrainPendingResult> {
  // A materialized row has already left durable server custody and may be replaced locally by a
  // later isolate/control prompt, so one drain claims at most one row; the provider loop consumes
  // that invocation before the next drain. The server claim rule decides which row comes next.
  try {
    if (opts.abortSignal?.aborted) {
      return { materialized: 0, stoppedReason: 'aborted' };
    }
    if (opts.shouldContinue && !opts.shouldContinue()) {
      return { materialized: 0, stoppedReason: 'drain_disallowed' };
    }

    const activeTurnSteerability = readActiveTurnSteerability(opts);
    const pendingQueueDeliveryTiming = readPendingQueueDeliveryTiming(opts);
    const attemptOpts = buildAttemptOptions(activeTurnSteerability, pendingQueueDeliveryTiming);
    const canMaterialize = opts.session.shouldAttemptPendingMaterialization?.(attemptOpts) ?? true;
    if (!canMaterialize) {
      await opts.session.reconcilePendingQueueState?.({ force: true });
      if (opts.abortSignal?.aborted) {
        return { materialized: 0, stoppedReason: 'aborted' };
      }
      if (!(opts.session.shouldAttemptPendingMaterialization?.(attemptOpts) ?? true)) {
        return { materialized: 0, stoppedReason: 'materialization_blocked' };
      }
    }

    const result = await materializeNextPendingForDrain(
      opts.session,
      opts,
    );
    return result === 'materialized'
      ? { materialized: 1, stoppedReason: 'max_pop_per_wake' }
      : { materialized: 0, stoppedReason: result };
  } catch (error) {
    return { materialized: 0, stoppedReason: readDrainErrorStoppedReason(error, opts) };
  }
}

async function materializeNextPendingForDrain(
  session: SessionProviderInputConsumerSession,
  opts: DrainPendingOptions,
): Promise<Exclude<DrainPendingResult['stoppedReason'], 'aborted' | 'drain_disallowed' | 'materialization_blocked' | 'max_pop_per_wake'> | 'materialized'> {
  try {
    const reconcileWhenEmpty = 'force';
    let activeTurnSteerability = readActiveTurnSteerability(opts);
    if (opts.shouldContinue && !opts.shouldContinue()) return 'no_pending';
    activeTurnSteerability = readActiveTurnSteerability(opts);
    const pendingQueueDeliveryTiming = readPendingQueueDeliveryTiming(opts);
    const result = await materializeWithRuntimeActivityTail(
      session,
      buildMaterializeOptions(
        reconcileWhenEmpty,
        activeTurnSteerability,
        pendingQueueDeliveryTiming,
      ),
      opts.abortSignal ?? new AbortController().signal,
    );
    logInputConsumerMaterializationDecision({
      source: 'drainPending',
      reconcileWhenEmpty,
      activeTurnSteerability,
      result,
    });
    if (result.type === 'materialized') {
      return 'materialized';
    }
    if (result.type === 'deferred') {
      if (result.reason === 'supervisor_auth_failed') {
        logTerminalAuthDrainStop(opts, null);
        return 'auth_failure';
      }
      return 'deferred';
    }
    if (result.type === 'auth_failure') {
      logTerminalAuthDrainStop(opts, result.statusCode);
      return 'auth_failure';
    }
    if (result.type === 'retryable_transport') return 'error';
    return 'no_pending';
  } catch (error) {
    return readDrainErrorStoppedReason(error, opts);
  }
}

function readDrainErrorStoppedReason(error: unknown, opts: DrainPendingOptions): 'auth_failure' | 'error' {
  const terminalAuthStatus = readAuthenticationStatus(error);
  if (terminalAuthStatus !== null) {
    logTerminalAuthDrainStop(opts, terminalAuthStatus);
    return 'auth_failure';
  }
  return 'error';
}

function logTerminalAuthDrainStop(opts: DrainPendingOptions, status: 401 | 403 | null): void {
  logger.debug(`${opts.logPrefix ?? '[INPUT-CONSUMER]'} Stopping pending queue drain after terminal auth failure`, {
    ...(status !== null ? { status } : {}),
    ...(opts.reason ? { reason: opts.reason } : {}),
  });
}

async function waitForWakeSignal<Mode, Message>(opts: {
  messageQueue?: MessageQueue2<Mode, Message>;
  accepts?: PendingInputSelection['accepts'] | undefined;
  waitForPendingEligibilityUpdate: (abortSignal?: AbortSignal) => Promise<boolean>;
  waitForMetadataUpdate?: ((abortSignal?: AbortSignal) => Promise<boolean>) | undefined;
  onMetadataUpdate?: ((abortSignal: AbortSignal) => void | Promise<void>) | null | undefined;
  getSessionBindingGeneration?: (() => number) | undefined;
  getSessionRebindSignal?: (() => AbortSignal) | undefined;
  controller: AbortController;
  metadataWaitRetryBackoffMs: number;
}): Promise<WakeWinner> {
  const initialBindingGeneration = opts.getSessionBindingGeneration?.() ?? 0;
  const hasSessionRebound = () => (
    !opts.controller.signal.aborted
    && (opts.getSessionBindingGeneration?.() ?? 0) !== initialBindingGeneration
  );
  const queueWait = opts.messageQueue
    ?.waitForMessagesSignal(opts.controller.signal, opts.accepts)
    .then((hasMessages) => ({ kind: 'queue' as const, hasMessages }));
  const waitForControls = () => opts.onMetadataUpdate && opts.waitForMetadataUpdate
    ? opts.waitForMetadataUpdate(opts.controller.signal).then(
      (ok) => ({ kind: 'controls' as const, ok }),
      () => ({ kind: 'controls' as const, ok: false }),
    )
    : undefined;
  let controlsWait = waitForControls();
  try {
    while (true) {
      if (opts.controller.signal.aborted) {
        return { kind: 'meta', ok: false };
      }
      if (hasSessionRebound()) {
        return { kind: 'meta', ok: true };
      }

      const pendingWait = opts.waitForPendingEligibilityUpdate(opts.controller.signal).then(
        (ok) => ({ kind: 'meta' as const, ok }),
        () => ({ kind: 'meta' as const, ok: false }),
      );
      let winner: WakeWinner;
      while (true) {
        if (opts.controller.signal.aborted) return { kind: 'meta', ok: false };
        if (hasSessionRebound()) return { kind: 'meta', ok: true };
        const next = await Promise.race([
          ...(queueWait ? [queueWait] : []), pendingWait,
          ...(controlsWait ? [controlsWait] : []),
        ]);
        if (next.kind !== 'controls') {
          winner = next;
          break;
        }
        // Keep observing before the callback awaits provider I/O. Metadata controls never
        // settle the Pending wake or authorize another materialization pass.
        controlsWait = next.ok ? waitForControls() : undefined;
        if (next.ok) await callMetadataUpdate(opts.onMetadataUpdate, opts.controller.signal);
      }
      if (hasSessionRebound()) {
        return { kind: 'meta', ok: true };
      }
      if (winner.kind !== 'meta' || winner.ok || opts.controller.signal.aborted) {
        return winner;
      }

      // Offline/deferred adapters may have no live wake source yet. Retry attaching to that
      // source without polling the queue; real client waits survive transient disconnects.
      const rebindSignal = opts.getSessionRebindSignal?.();
      const backoffSignal = rebindSignal
        ? AbortSignal.any([opts.controller.signal, rebindSignal])
        : opts.controller.signal;
      const queueIdleOrBackoffWinner = await Promise.race([
        ...(queueWait ? [queueWait] : []),
        waitForSessionMetadataRetryBackoff({
          abortSignal: backoffSignal,
          backoffMs: opts.metadataWaitRetryBackoffMs,
        }).then(() => null),
      ]);
      if (queueIdleOrBackoffWinner) {
        return queueIdleOrBackoffWinner;
      }
      if (hasSessionRebound()) {
        return { kind: 'meta', ok: true };
      }
    }
  } finally {
    // The caller owns the controller and aborts losing waits after each pass.
  }
}

async function callMetadataUpdate(
  onMetadataUpdate: ((abortSignal: AbortSignal) => void | Promise<void>) | null | undefined,
  abortSignal: AbortSignal,
): Promise<void> {
  if (!onMetadataUpdate || abortSignal.aborted) return;

  let releaseAbort: (() => void) | undefined;
  const aborted = new Promise<'aborted'>((resolve) => {
    const onAbort = () => resolve('aborted');
    abortSignal.addEventListener('abort', onAbort, { once: true });
    releaseAbort = () => abortSignal.removeEventListener('abort', onAbort);
  });
  const reconciled = Promise.resolve()
    .then(async () => await observePendingInputPhase(
      'metadata_reconcile',
      async () => await onMetadataUpdate(abortSignal),
    ))
    .then(
      () => 'reconciled' as const,
      () => 'failed' as const,
    );

  try {
    await Promise.race([reconciled, aborted]);
  } finally {
    releaseAbort?.();
  }
}

type PendingInputConsumerDiagnosticPhase =
  | 'materialize'
  | 'materialize_runtime_tail_retry'
  | 'metadata_reconcile'
  | PendingMaterializationDiagnosticPhase;

async function observePendingInputPhase<T>(
  initialPhase: PendingInputConsumerDiagnosticPhase,
  operation: (onPhase: (phase: PendingMaterializationDiagnosticPhase) => void) => Promise<T>,
): Promise<T> {
  let phase = initialPhase;
  let startedAt = Date.now();
  let slowDiagnosticEmitted = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const finishPhase = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (slowDiagnosticEmitted) {
      logger.infoFile('[pendingQueue] input consumer slow phase settled', {
        elapsedMs: Date.now() - startedAt,
        phase,
      });
    }
  };
  const startPhase = () => {
    startedAt = Date.now();
    slowDiagnosticEmitted = false;
    timer = setTimeout(() => {
      slowDiagnosticEmitted = true;
      logger.infoFile('[pendingQueue] input consumer phase remains unsettled', {
        elapsedMs: Date.now() - startedAt,
        phase,
      });
    }, PENDING_INPUT_SLOW_PHASE_DIAGNOSTIC_MS);
    timer.unref?.();
  };
  const onPhase = (nextPhase: PendingMaterializationDiagnosticPhase) => {
    if (nextPhase === phase) return;
    finishPhase();
    phase = nextPhase;
    startPhase();
  };

  startPhase();
  try {
    return await operation(onPhase);
  } finally {
    finishPhase();
  }
}
