import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { ForegroundInputStop } from '@/agent/runtime/session/input/foregroundInputStop';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readNativeRuntimeActivity } from '../activity/createHostRuntimeActivityProjection';

import type { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { readAuthenticationStatus } from '@/api/client/httpStatusError';
import { logger } from '@/ui/logger';
import { countMaterializablePendingRows, type PendingQueueState } from '@/api/session/pendingQueueState';
import { isSessionPendingQueueHoldBlockingPendingDrain } from '@happier-dev/protocol/sessions/metadata/sessionPendingQueueHoldV1';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import type { SessionPendingQueueDeliveryTiming } from '@happier-dev/protocol';
import { POOL_WITHOUT_ACCOUNT } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { SessionAgentActivityHeadlineV1Schema, SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1';
import { isInProgressAgentActivityStatus } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityStatusV1';
import { SessionActionConfirmationsV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import { derivePendingRequestFlagsFromAgentState } from '@happier-dev/session-core/pending';
import {
  DEFAULT_SESSION_METADATA_WAIT_RETRY_BACKOFF_MS,
  waitForSessionMetadataRetryBackoff,
} from '@/agent/runtime/session/metadataWaitRetryBackoff';

import type {
  ActiveTurnPendingPumpOptions,
  DrainPendingOptions,
  DrainPendingResult,
  MessageBatch,
  PendingMaterializationReconcileWhenEmpty,
  ProviderInputActionRequiredDisposition,
  ProviderInputGroupUnavailableDisposition,
  SessionProviderInputConsumer,
  SessionProviderInputConsumerSession,
  SessionInputLiveWork,
  WaitForNextProviderInputOptions,
} from './_types';
import type {
  MaterializeNextPendingOptions,
  MaterializeNextPendingResult,
  RuntimeActivitySnapshotTail,
} from '@/api/session/sessionClientPort';

type WakeWinner =
  | { kind: 'queue'; hasMessages: boolean; refreshBeforeReturn?: boolean }
  | { kind: 'meta'; ok: boolean }
  | { kind: 'admission'; changed: boolean }
  | { kind: 'context_only'; changed: boolean };

export class ProviderInputGroupUnavailableError extends Error {
  readonly code: 'connected_service_auth_group_authority_group_missing' | typeof POOL_WITHOUT_ACCOUNT;
  readonly failureCause: Readonly<{
    code: ProviderInputGroupUnavailableError['code'];
    phase: 'turn_start';
    failureReason: 'unknown';
    poolWaitingInputLocalIds?: readonly string[];
  }>;

  constructor(readonly reason: ProviderInputGroupUnavailableDisposition['reason'], waitingInputLocalIds: readonly string[] = []) {
    const code = reason === 'group_missing'
      ? 'connected_service_auth_group_authority_group_missing'
      : POOL_WITHOUT_ACCOUNT;
    super(code);
    this.name = 'ProviderInputGroupUnavailableError';
    this.code = code;
    this.failureCause = {
      code, phase: 'turn_start', failureReason: 'unknown',
      ...(code === POOL_WITHOUT_ACCOUNT && waitingInputLocalIds.length > 0
        ? { poolWaitingInputLocalIds: waitingInputLocalIds } : {}),
    };
  }
}

export class PendingQueueMaterializationAuthError extends Error {
  constructor() {
    super('Pending queue materialization stopped after supervisor authentication failure');
    this.name = 'PendingQueueMaterializationAuthError';
  }
}

export type SessionProviderInputConsumerOptions<Mode, Message> = Readonly<{
  messageQueue: MessageQueue2<Mode, Message>;
  session: SessionProviderInputConsumerSession;
  readInputLocalIds?: (message: Message) => readonly string[];
  appliesToProviderInput?: (scope: ProviderInputActionRequiredDisposition) => boolean;
  beforeCollectQueuedBatch?: (() => void | Promise<void>) | null;
  readQueuedFollowWakeLocalIds?: () => readonly string[];
  beforePendingMaterialize?: (() => boolean | Promise<boolean>) | null;
  onMetadataUpdate?: ((abortSignal: AbortSignal) => void | Promise<void>) | null;
  reconcileWhenEmpty?: PendingMaterializationReconcileWhenEmpty;
  pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
  resolveSessionMessageCollectMinutes?: () => number | null;
  resolvePendingQueueDeliveryTiming?: () => SessionPendingQueueDeliveryTiming;
  /** @deprecated Wake polling is disabled; provider input wakes only from canonical queue/metadata events. */
  metadataWaitRetryBackoffMs?: number;
  refreshBeforeQueuedBatch?: boolean;
  /** Host-private, non-queued input source used by centralized runtime owners. */
  takeContextOnlyInput?: ((abortSignal: AbortSignal) => Promise<MessageBatch<Mode, Message> | null>) | null;
  /** Remains ready for an unobserved source change until the corresponding take observes it. */
  waitForContextOnlyInputChange?: ((abortSignal: AbortSignal) => Promise<boolean>) | null;
}>;

export function createSessionProviderPendingDrainAdapter(
  session: SessionProviderInputConsumerSession,
  defaults?: Readonly<{
    pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
    afterDrain?: () => Promise<void>;
    runPass?: (drain: () => Promise<DrainPendingResult>) => Promise<DrainPendingResult>;
    waitForInputChange?: (abortSignal: AbortSignal) => Promise<boolean>;
  }>,
): Pick<SessionProviderInputConsumer<never, never>, 'drainPending' | 'pumpPendingWhileActive'> {
  // One pass at a time: an overlapping look would claim a message that is just being let go.
  let lastPass: Promise<unknown> = Promise.resolve();
  const drainPending = async (options?: DrainPendingOptions): Promise<DrainPendingResult> => {
    const pass = lastPass.then(async () => {
      // The admission hold waits for the claim. Its Run already tracks custody
      // through handover, and publication at Home can finish independently.
      const result = await (defaults?.runPass?.(() => drainOnce(options)) ?? drainOnce(options));
      await defaults?.afterDrain?.();
      return result;
    });
    lastPass = pass.catch(() => undefined);
    return await pass;
  };
  const drainOnce = (options?: DrainPendingOptions): Promise<DrainPendingResult> => drainPendingMessages(
    withDefaultDrainOptions(
      session,
      defaults?.pendingQueueDeliveryTiming,
      undefined,
      options,
    ),
  );
  return {
    drainPending,
    pumpPendingWhileActive: async (options) => await pumpPendingWhileActive({
      ...options,
      waitForMetadataUpdate: session.waitForMetadataUpdate,
      waitForAdmissionChange: defaults?.waitForInputChange,
      drainPending,
    }),
  };
}

type WaitForNextInputOptions<Mode, Message> = SessionProviderInputConsumerOptions<Mode, Message> & {
  abortSignal: AbortSignal;
  waitUntilInputCanBeTaken: (abortSignal: AbortSignal) => Promise<boolean>;
  canTakeInput: () => boolean;
  beforeWaitingForInput?: () => Promise<void>;
  waitForAdmissionChange: (abortSignal: AbortSignal) => Promise<boolean>;
  collectionWake: ReturnType<typeof createCollectionWake>;
  hasPendingInputAheadOfContext: () => boolean;
  collection: CollectionDrain;
  takeReservedBatch: () => MessageBatch<Mode, Message> | null;
  takeDeferredContextOnlyBatch: () => MessageBatch<Mode, Message> | null;
  hasDeferredContextOnlyBatch: () => boolean;
  resumeDeferredContextOnlyBatch: () => void;
  prepareContextOnlyInput: ((abortSignal: AbortSignal) => Promise<PromiseSettledResult<MessageBatch<Mode, Message> | null>>) | null;
  retainPreparedContextOnlyInput: (result: PromiseSettledResult<MessageBatch<Mode, Message> | null>) => boolean;
  reserveBatch: (batch: MessageBatch<Mode, Message>) => void;
  hasLocalInputCustody: () => boolean;
  isAdmitted: () => boolean;
  readPassSequence: () => number;
  runPendingMaterializationExclusive: <Value>(operation: () => Promise<Value>) => Promise<Value>;
  runAdmittedMaterialization: NonNullable<MaterializeNextPendingOptions['runAdmittedMaterialization']>;
};

type CollectionDrain = {
  collecting: boolean;
  released: boolean;
  successor?: Readonly<{ localId: string; expectedLocalId: string }>;
};

type RetainedPendingInputs = Readonly<{
  retainedFollowWakeLocalIds?: readonly string[];
  collectedSessionMessageLocalIds?: readonly string[];
  collectionExpectedLocalId?: string;
}>;

function buildMaterializeOptions(
  reconcileWhenEmpty: PendingMaterializationReconcileWhenEmpty,
  pendingQueueDeliveryTiming: SessionPendingQueueDeliveryTiming | undefined,
  expectedRuntimeActivityRevision?: number,
): MaterializeNextPendingOptions {
  return {
    reconcileWhenEmpty,
    ...(pendingQueueDeliveryTiming ? { deliveryTiming: pendingQueueDeliveryTiming } : {}),
    ...(expectedRuntimeActivityRevision !== undefined ? { expectedRuntimeActivityRevision } : {}),
  };
}

function readExactIdleRuntimeActivityRevision(
  tail: RuntimeActivitySnapshotTail,
): number | undefined {
  return tail.custody === null ? readSettledIdleRevision(tail.settlement) : undefined;
}

function readSettledSince(tail: RuntimeActivitySnapshotTail | undefined) {
  return tail?.settlement?.settledSince ?? tail?.settlement?.committedProjection.observedAt;
}

function readSettledIdleRevision(settlement: RuntimeActivitySnapshotTail['settlement']): number | undefined {
  if (settlement === null) return undefined;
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
  options: MaterializeNextPendingOptions,
  abortSignal: AbortSignal,
): Promise<MaterializeNextPendingResult> {
  const materializeOptions = { ...options, admissionSignal: abortSignal };
  const first = await session.materializeNextPendingMessageSafely?.(materializeOptions)
    ?? { type: 'retryable_transport' as const };
  if (
    options.deliveryTiming !== 'after_runtime_idle'
    || first.type !== 'deferred'
    || first.reason !== 'runtime_activity_unknown'
  ) return first;

  while (!abortSignal.aborted) {
    const tail = session.readRuntimeActivitySnapshotTail?.();
    if (!tail) return first;
    const committedRevision = readExactIdleRuntimeActivityRevision(tail);
    if (committedRevision !== undefined) {
      return await session.materializeNextPendingMessageSafely?.({
        ...materializeOptions,
        expectedRuntimeActivityRevision: committedRevision,
      }) ?? { type: 'retryable_transport' as const };
    }
    if (tail.custody === null || !session.waitForRuntimeActivitySnapshotTailChange) return first;
    if (!await session.waitForRuntimeActivitySnapshotTailChange(tail.sequence, abortSignal)) return first;
  }
  return first;
}

export function usageLimitRecoveryInputScope(turnId: string) {
  return { serviceId: 'host-runtime', groupId: 'usage-limit-recovery', epochId: turnId };
}

export function holdProviderInputForRecovery<Mode, Message>(
  consumer: SessionProviderInputConsumer<Mode, Message>,
  scope: Readonly<{ serviceId: string; groupId: string; epochId: string }>,
  signal?: AbortSignal,
): () => void {
  // The admission write is synchronous even when existing dispatches still have to settle.
  void consumer.enforceProviderInputAdmission({ kind: 'action_required', reason: 'generation_pending', ...scope });
  const clear = () => { void consumer.clearProviderInputAdmission(scope); };
  return () => {
    // Native recovery stops immediately. Home takes custody of unread input with the exact Stop.
    const stop = signal?.reason;
    if (stop instanceof ForegroundInputStop && stop.publication) void stop.publication.then(clear);
    else clear();
  };
}

export function createSessionProviderInputConsumer<Mode, Message>(
  opts: SessionProviderInputConsumerOptions<Mode, Message>,
): SessionProviderInputConsumer<Mode, Message> {
  const collection: CollectionDrain = { collecting: false, released: false };
  let collectionWake: ReturnType<typeof createCollectionWake> | undefined;
  // A quiet note this queue already holds waits for the next turn itself; it is no input ahead of one.
  const hasPendingInputAheadOfContext = () => hasHeldPendingInput(opts.session)
    || (!collection.collecting && opts.session.hasPendingProviderInput?.(
      opts.messageQueue.getContextOnlyMessages().flatMap(message => opts.readInputLocalIds?.(message) ?? [])) === true);
  let waitForNextInputTurn: Promise<void> = Promise.resolve();
  let pendingMaterializationTurn: Promise<void> = Promise.resolve();
  let reservedBatch: MessageBatch<Mode, Message> | null = null;
  let deferredContextOnlyBatch: MessageBatch<Mode, Message> | null = null;
  let deferredContextOnlyWaitingForChange = false;
  let contextOnlyPreparation: Promise<PromiseSettledResult<MessageBatch<Mode, Message> | null>> | null = null;
  let releasedInputBatch: MessageBatch<Mode, Message> | null = null;
  let preparationRetryLocalIds: readonly string[] | null = null;
  const liveWorkListeners = new Set<(activity: SessionInputLiveWork | undefined) => void>();
  let liveWorkObservation: AbortController | null = null;
  let unsubscribeQueueLiveWork: (() => void) | null = null;
  let unsubscribeSubagentLiveWork: (() => void) | null = null;
  let settledAt: number | undefined;
  let observedUnsettled = false;
  let priorLiveWorkSignature: string | null = null;
  let readForegroundTurnActive: (() => boolean) | undefined;
  let foregroundBoundary: { notify: () => void; holdNextTurn: boolean } | undefined;
  const notifyLiveWorkChanged = (): void => {
    foregroundBoundary?.notify();
    if (liveWorkListeners.size === 0) {
      // Retire an unobserved custody edge without querying Activity on the input path.
      settledAt = undefined;
      observedUnsettled = true;
      return;
    }
    const tail = opts.session.readRuntimeActivitySnapshotTail?.();
    const activity = readLiveWorkFacts(readLiveWorkInput(opts.session.getPendingQueueState?.()), tail);
    const signature = readLiveWorkNotificationSignature(tail, activity);
    if (signature === priorLiveWorkSignature) return;
    priorLiveWorkSignature = signature;
    const currentPending = opts.session.getCurrentPendingQueueStateForLiveWork?.();
    const report = currentPending !== undefined && readLiveWorkInput(currentPending) === activity.input ? activity : undefined;
    for (const listener of liveWorkListeners) listener(report);
  };
  const admissionKey = (scope: ProviderInputActionRequiredDisposition) =>
    `${scope.reason === 'generation_pending' ? scope.reason : 'group_unavailable'}\u0000${scope.serviceId}\u0000${scope.groupId}`;
  const admissions = new Map<string, ProviderInputActionRequiredDisposition>();
  const appliesToProviderInput = opts.appliesToProviderInput ?? (() => true);
  const readAdmission = (): ProviderInputActionRequiredDisposition | null => {
    for (const admission of admissions.values()) {
      if (appliesToProviderInput(admission)) return admission;
    }
    return null;
  };
  const admissionWaiters = new Set<() => void>();
  const providerInputDispatchCustody = new AsyncLocalStorage<{ active: boolean }>();
  let activeProviderInputDispatches = 0;
  const activeDispatchDrainWaiters = new Set<() => void>();
  let activePendingMaterializationTurns = 0;
  let activePendingMaterializationCustodies = 0;
  const activePendingMaterializationDrainWaiters = new Set<() => void>();
  let passSequence = 0;
  const markPassDirty = (): void => {
    passSequence += 1;
    notifyLiveWorkChanged();
  };

  const hasLocalInputCustody = (): boolean =>
    reservedBatch !== null
    || opts.messageQueue.size() > 0;
  const hasOtherInputCustody = (): boolean => hasLocalInputCustody()
    || deferredContextOnlyBatch !== null || contextOnlyPreparation !== null
    || activeProviderInputDispatches > 0 || activePendingMaterializationCustodies > 0;
  const hasAcceptedInputCustody = (): boolean => releasedInputBatch !== null || hasOtherInputCustody();
  /** The Agent never got the held message, and rows behind it wait at the Home: the next host takes them all. */
  const canHandOverInput = (): boolean => preparationRetryLocalIds !== null && !hasOtherInputCustody()
    && opts.session.holdsOnlyUndispatchedProviderInput?.(preparationRetryLocalIds) === true;
  const isTakingForegroundInput = (): boolean => {
    if (activeProviderInputDispatches > 0) return true;
    if (readAdmission() === null && preparationRetryLocalIds === null) {
      return releasedInputBatch !== null || hasLocalInputCustody();
    }
    // A parked input cannot reach this Agent. Retiring the runner returns its
    // undispatched claims to Pending, but a batch that reached the Agent must settle here.
    if (!releasedInputBatch) return false;
    const localIds = preparationRetryLocalIds ?? opts.readInputLocalIds?.(releasedInputBatch.message) ?? [];
    return opts.session.holdsOnlyUndispatchedProviderInput?.(localIds) !== true;
  };
  const readLiveWorkInput = (pending: PendingQueueState | undefined): SessionInputLiveWork['input'] =>
    // Held (blocked) rows wait for their person, and so does everything behind them.
    hasAcceptedInputCustody() || (pending?.known && pending.pendingBlockedCount === 0 && pending.pendingCount > 0
      && opts.session.hasOnlyRetainedPendingContext?.(pending) !== true)
      ? 'active' : pending?.known ? 'settled' : 'unknown';
  const readLiveWorkFacts = (
    rawInput: SessionInputLiveWork['input'],
    tail: RuntimeActivitySnapshotTail | undefined,
    forHandover = false,
  ): SessionInputLiveWork => {
    const transferInput = forHandover && canHandOverInput();
    const input = transferInput ? 'settled' : rawInput;
    // Provider Activity may be settled while a foreground turn still owns this host.
    const session = readForegroundTurnActive?.() === true ? 'active'
      : tail && readSettledIdleRevision(tail.settlement) !== undefined
        ? 'settled' : tail?.custody?.value.state === 'active'
          || tail?.settlement?.committedProjection.state === 'active' ? 'active' : 'unknown';
    const nativeSnapshot = opts.session.readNativeRuntimeActivitySnapshot?.();
    const nativeRuntimeActivity = readNativeRuntimeActivity(nativeSnapshot);
    const nativeWake = nativeSnapshot?.scheduledWake;
    // A native wake can still be due after the timing window used by live activity has elapsed.
    const needsHandover = forHandover && (transferInput || (nativeWake && nativeWake.outcome === undefined));
    const metadata = opts.session.getMetadataSnapshot?.();
    const record = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
      ? metadata as Record<string, unknown> : null;
    const subagents = opts.session.readSubagentLiveWork?.();
    const rawHeadline = record?.[SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY];
    const headline = rawHeadline === undefined ? null : SessionAgentActivityHeadlineV1Schema.safeParse(rawHeadline);
    const entries = headline?.success ? headline.data.activeEntries : [];
    const activeEntries = entries.filter(entry => isInProgressAgentActivityStatus(entry.status));
    const headlineCount = activeEntries.filter(entry => entry.kind === 'workflow_agent').length;
    const agentsActiveCount = (subagents?.activeCount ?? 0) + headlineCount;
    const agents = agentsActiveCount > 0 || activeEntries.length > 0 ? 'active' : !record || !subagents || subagents.state === 'unknown'
      || headline?.success === false || entries.some(entry => entry.status === 'unknown') ? 'unknown' : 'settled';
    const agentState = opts.session.getAgentStateSnapshot?.();
    // Request attention does not consume capability values, whose nullable host
    // semantics differ from the client state projection.
    const ownedFlags = derivePendingRequestFlagsFromAgentState(agentState == null ? agentState : {
      requests: agentState.requests, completedRequests: agentState.completedRequests,
    });
    const rawConfirmations = record?.actionConfirmationsV1;
    const confirmations = rawConfirmations === undefined ? null : SessionActionConfirmationsV1Schema.safeParse(rawConfirmations);
    const sharedFlags = derivePendingRequestFlagsFromAgentState(confirmations?.success ? confirmations.data : null);
    const attention = ownedFlags.hasPendingPermissionRequests || ownedFlags.hasPendingUserActionRequests
      || sharedFlags.hasPendingPermissionRequests || sharedFlags.hasPendingUserActionRequests ? 'active'
      : !record || agentState == null || confirmations?.success === false ? 'unknown' : 'settled';
    if (session === 'settled' && input === 'settled' && agents === 'settled' && attention === 'settled') {
      const observedAt = readSettledSince(tail);
      if (typeof observedAt === 'number' && Number.isSafeInteger(observedAt) && observedAt >= 0) {
        settledAt = Math.max(settledAt ?? observedAt, observedAt, observedUnsettled ? Date.now() : 0);
        observedUnsettled = false;
      } else {
        settledAt = undefined;
        observedUnsettled = true;
      }
    } else {
      settledAt = undefined;
      observedUnsettled = true;
    }
    return { session, input, nativeRuntimeActivity, agents, attention, agentsActiveCount,
      ...(settledAt !== undefined ? { settledAt } : {}), ...(needsHandover ? { needsHandover: true } : {}) };
  };
  const readLiveWorkNotificationSignature = (tail: RuntimeActivitySnapshotTail | undefined, observedActivity?: SessionInputLiveWork): string => {
    // `settledAt` is re-stamped with the clock by any read that could not prove a settled fact
    // (an observer's own re-read), so it is not a change. The time the Activity settled is.
    const { settledAt: _restamped, ...facts } = observedActivity
      ?? readLiveWorkFacts(readLiveWorkInput(opts.session.getPendingQueueState?.()), tail);
    return JSON.stringify({ ...facts, canHandOverInput: canHandOverInput(),
      settledSince: readSettledSince(tail) });
  };

  const runPendingMaterializationExclusive = async <Value>(
    operation: () => Promise<Value>,
  ): Promise<Value> => {
    const previousTurn = pendingMaterializationTurn;
    let releaseTurn: () => void = () => {};
    const currentTurn = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    pendingMaterializationTurn = previousTurn.catch(() => undefined).then(() => currentTurn);

    const pending = opts.session.getPendingQueueState?.();
    const holdsInputCustody = pending?.known !== true || pending.pendingCount > 0;
    if (holdsInputCustody) {
      activePendingMaterializationCustodies += 1;
      notifyLiveWorkChanged();
    }
    try {
      await previousTurn.catch(() => undefined);
      return await operation();
    } finally {
      if (holdsInputCustody) {
        activePendingMaterializationCustodies -= 1;
        notifyLiveWorkChanged();
      }
      releaseTurn();
    }
  };

  const notifyAdmissionChanged = (): void => {
    for (const notify of [...admissionWaiters]) notify();
  };

  const releaseAdmission = (key: string): void => {
    admissions.delete(key);
    // A dirty pass can skip its idle wake handler, so resume retained context here.
    deferredContextOnlyWaitingForChange = false;
    markPassDirty();
    notifyAdmissionChanged();
  };

  const waitForAdmissionChange = async (abortSignal: AbortSignal): Promise<boolean> => {
    if (abortSignal.aborted) return false;
    return await new Promise<boolean>((resolve) => {
      const onChanged = () => finish(true);
      const onAbort = () => finish(false);
      const finish = (value: boolean) => {
        admissionWaiters.delete(onChanged);
        abortSignal.removeEventListener('abort', onAbort);
        resolve(value);
      };
      admissionWaiters.add(onChanged);
      abortSignal.addEventListener('abort', onAbort, { once: true });
      if (abortSignal.aborted) onAbort();
    });
  };

  const waitUntil = async (isReady: () => boolean, abortSignal: AbortSignal): Promise<boolean> => {
    while (!isReady()) {
      if (!await waitForAdmissionChange(abortSignal)) return false;
    }
    return true;
  };

  const waitForActiveProviderInputDispatches = async (): Promise<void> => {
    // A replacement reached from provider preparation already holds dispatch
    // custody. Drain every other dispatch, without waiting for this call's own
    // finally. External callers and continuations of retired dispatches drain all.
    const custody = providerInputDispatchCustody.getStore();
    while (activeProviderInputDispatches > (custody?.active ? 1 : 0)) {
      await new Promise<void>((resolve) => {
        activeDispatchDrainWaiters.add(resolve);
      });
    }
  };

  const dispatchWithCustody = async <Value>(dispatch: () => Promise<Value>): Promise<Value> => {
    const custody = { active: true };
    activeProviderInputDispatches += 1;
    notifyLiveWorkChanged();
    try {
      return await providerInputDispatchCustody.run(custody, dispatch);
    } finally {
      custody.active = false;
      activeProviderInputDispatches -= 1;
      notifyLiveWorkChanged();
      // A caller holding its own custody can finish draining at one remaining
      // dispatch; external callers recheck until all dispatches have settled.
      for (const notify of [...activeDispatchDrainWaiters]) {
        activeDispatchDrainWaiters.delete(notify);
        notify();
      }
    }
  };

  const waitForActivePendingMaterializationTurns = async (): Promise<void> => {
    while (activePendingMaterializationTurns > 0) {
      await new Promise<void>((resolve) => {
        activePendingMaterializationDrainWaiters.add(resolve);
      });
    }
  };

  const runAdmittedMaterialization = async (
    canTakeInput: () => boolean,
    claim: Parameters<NonNullable<MaterializeNextPendingOptions['runAdmittedMaterialization']>>[0],
  ): Promise<MaterializeNextPendingResult> => {
    // The generation may have closed while this pass waited for receiving admission.
    // Check eligibility and take custody synchronously before beginning the claim.
    if (!canTakeInput()) return { type: 'no_pending' };
    activePendingMaterializationTurns += 1;
    try {
      // Keep this scope for the whole admitted claim, even if the boundary lands during transport setup.
      return await claim(foregroundBoundary?.holdNextTurn ? 'foreground_turn' : undefined);
    } finally {
      activePendingMaterializationTurns -= 1;
      if (activePendingMaterializationTurns === 0) {
        for (const notify of activePendingMaterializationDrainWaiters) notify();
        activePendingMaterializationDrainWaiters.clear();
      }
    }
  };

  const runProviderInputDispatch = async <Value>(dispatchOpts: Readonly<{
    abortSignal: AbortSignal;
    onGroupUnavailable?: (admission: ProviderInputGroupUnavailableDisposition) => never;
    dispatch: () => Promise<Value>;
  }>): Promise<Readonly<{ status: 'dispatched'; value: Value }> | Readonly<{ status: 'cancelled' }>> => {
    while (true) {
      if (dispatchOpts.abortSignal.aborted) {
        return { status: 'cancelled' };
      }
      const admission = readAdmission();
      if (admission) {
        if (admission.reason !== 'generation_pending') dispatchOpts.onGroupUnavailable?.(admission);
        if (!await waitForAdmissionChange(dispatchOpts.abortSignal)) {
          return { status: 'cancelled' };
        }
        continue;
      }

      // This increment and enforceProviderInputAdmission's admission write are synchronous,
      // establishing the one event-loop order that owns provider-input dispatch eligibility.
      return { status: 'dispatched', value: await dispatchWithCustody(dispatchOpts.dispatch) };
    }
  };

  const runProviderInputDispatchFromAdmission = async <Value>(
    dispatchOpts: Readonly<{
      admission: Extract<
        ProviderInputActionRequiredDisposition,
        { reason: 'generation_pending' }
      >;
      abortSignal: AbortSignal;
      dispatch: () => Promise<Value>;
    }>,
  ): Promise<
    | Readonly<{ status: 'dispatched'; value: Value }>
    | Readonly<{ status: 'cancelled' }>
  > => {
    const key = admissionKey(dispatchOpts.admission);
    const hasExactAdmission = (): boolean => {
      const admission = admissions.get(key);
      return admission?.reason === 'generation_pending'
        && admission.serviceId === dispatchOpts.admission.serviceId
        && admission.groupId === dispatchOpts.admission.groupId
        && admission.epochId === dispatchOpts.admission.epochId;
    };
    const releaseExactAdmission = (): void => {
      if (!hasExactAdmission()) return;
      releaseAdmission(key);
    };

    while (true) {
      if (!hasExactAdmission()) {
        return { status: 'cancelled' };
      }
      if (dispatchOpts.abortSignal.aborted) {
        releaseExactAdmission();
        return { status: 'cancelled' };
      }
      const hasOtherAdmission = [...admissions].some(
        ([candidate, admission]) => candidate !== key && appliesToProviderInput(admission),
      );
      if (hasOtherAdmission) {
        if (!await waitForAdmissionChange(dispatchOpts.abortSignal)) {
          releaseExactAdmission();
          return { status: 'cancelled' };
        }
        continue;
      }

      // Keep the exact transition admission installed while synchronously
      // acquiring dispatch custody. Other provider-input waiters therefore
      // remain closed, while a newer admission waits for this accepted
      // dispatch to settle. The finally block consumes this exact epoch on
      // success, cancellation after acquisition, and Provider failure.
      try {
        return {
          status: 'dispatched',
          value: await dispatchWithCustody(dispatchOpts.dispatch),
        };
      } finally {
        releaseExactAdmission();
      }
    }
  };

  const drainPending = async (drainOpts?: DrainPendingOptions): Promise<DrainPendingResult> => {
    // Startup restored the provider, but has no active turn to steer. Let the
    // normal foreground claim apply the receiving Session's collection decision.
    if (drainOpts?.beforeFirstPrompt && opts.resolveSessionMessageCollectMinutes?.() != null) return { materialized: 0, stoppedReason: 'materialization_blocked' };
    const result: DrainPendingResult = await runPendingMaterializationExclusive(async (): Promise<DrainPendingResult> => {
      if (readAdmission()) {
        return { materialized: 0, stoppedReason: 'action_required' };
      }
      if (hasLocalInputCustody()) {
        return { materialized: 0, stoppedReason: 'materialization_blocked' };
      }
      const callerShouldContinue = drainOpts?.shouldContinue;
      const result = await drainPendingMessages(withDefaultDrainOptions(
        opts.session,
        opts.resolvePendingQueueDeliveryTiming?.() ?? opts.pendingQueueDeliveryTiming,
        opts.resolvePendingQueueDeliveryTiming,
        {
          ...drainOpts,
          shouldContinue: async () => !readAdmission() && (await (callerShouldContinue?.() ?? true)),
        },
        claim => runAdmittedMaterialization(() => !readAdmission(), claim),
      ));
      return readAdmission()
        ? { materialized: result.materialized, stoppedReason: 'action_required' }
        : result;
    });
    markPassDirty();
    return result;
  };

  return {
    notifyInputReadinessChanged: notifyAdmissionChanged,
    bindForegroundTurnActivity(readActive) {
      readForegroundTurnActive = readActive;
      return notifyLiveWorkChanged;
    },
    async readLiveWork(readOpts): Promise<SessionInputLiveWork> {
      let pending: PendingQueueState | undefined;
      try {
        pending = await opts.session.readPendingQueueStateForLiveWork?.();
      } catch {
        // An old empty observation cannot prove current Pending settlement.
      }
      const tail = opts.session.readRuntimeActivitySnapshotTail?.();
      const activity = readLiveWorkFacts(readLiveWorkInput(pending), tail, readOpts?.forHandover);
      if (contextOnlyPreparation !== null && liveWorkListeners.size > 0) {
        // An observer can read an unannounced preparation as busy. Remember that
        // observation so even an empty result publishes the settlement it needs.
        priorLiveWorkSignature = readLiveWorkNotificationSignature(tail, activity);
      }
      return activity;
    },
    async waitForPreparationRetry(localIds, wait) {
      preparationRetryLocalIds = localIds;
      notifyLiveWorkChanged();
      try {
        await wait();
      } finally {
        preparationRetryLocalIds = null;
        notifyLiveWorkChanged();
      }
    },
    subscribeLiveWork(listener) {
      liveWorkListeners.add(listener);
      if (liveWorkObservation === null) {
        const controller = new AbortController();
        liveWorkObservation = controller;
        priorLiveWorkSignature = readLiveWorkNotificationSignature(opts.session.readRuntimeActivitySnapshotTail?.());
        unsubscribeQueueLiveWork = opts.messageQueue.subscribeChanges(batch => {
          // Transfer custody synchronously with queue removal, before any asynchronous fresh read.
          if (batch) releasedInputBatch = batch;
          notifyLiveWorkChanged();
        });
        unsubscribeSubagentLiveWork = opts.session.subscribeSubagentLiveWork?.(notifyLiveWorkChanged) ?? null;
        const observe = async (wait: () => Promise<boolean>): Promise<void> => {
          while (!controller.signal.aborted) {
            if (!await wait()) break;
            if (!controller.signal.aborted) notifyLiveWorkChanged();
          }
        };
        void observe(() => opts.session.waitForMetadataUpdate(controller.signal)).catch(notifyLiveWorkChanged);
        if (opts.session.readRuntimeActivitySnapshotTail && opts.session.waitForRuntimeActivitySnapshotTailChange) {
          void observe(() => opts.session.waitForRuntimeActivitySnapshotTailChange!(
            opts.session.readRuntimeActivitySnapshotTail!().sequence, controller.signal,
          )).catch(notifyLiveWorkChanged);
        }
      }
      return () => {
        liveWorkListeners.delete(listener);
        if (liveWorkListeners.size === 0) {
          liveWorkObservation?.abort();
          liveWorkObservation = null;
          unsubscribeQueueLiveWork?.();
          unsubscribeQueueLiveWork = null;
          unsubscribeSubagentLiveWork?.();
          unsubscribeSubagentLiveWork = null;
          priorLiveWorkSignature = null;
        }
      };
    },
    observeForegroundInputBoundary(signal, onBoundary) {
      if (!isTakingForegroundInput()) return null;
      let batch = releasedInputBatch;
      return new Promise<boolean>(resolve => {
        const finish = (settled: boolean) => {
          if (foregroundBoundary?.notify === onChange) foregroundBoundary = undefined;
          signal.removeEventListener('abort', onAbort);
          if (settled) onBoundary?.();
          resolve(settled);
        };
        const onChange = () => {
          if ((batch && batch !== releasedInputBatch) || !isTakingForegroundInput()) {
            finish(true);
          } else {
            batch ??= releasedInputBatch;
          }
        };
        const onAbort = () => finish(false);
        foregroundBoundary = { notify: onChange, holdNextTurn: onBoundary !== undefined };
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
    },
    releaseInputBatch() {
      if (releasedInputBatch === null) return;
      releasedInputBatch = null;
      markPassDirty();
    },
    deferContextOnlyInput(batch) {
      deferredContextOnlyBatch = batch;
      deferredContextOnlyWaitingForChange = true;
      markPassDirty();
    },
    async finalizeContextOnlyInput(finalizeOpts) {
      if (finalizeOpts.abortSignal.aborted || !await finalizeOpts.recheck()) return 'withdrawn';
      if (finalizeOpts.abortSignal.aborted) return 'withdrawn';
      // No await between this queue check and commit invocation: queue arrivals and
      // workflow withdrawal share the same event-loop ordering point.
      if (readAdmission() || hasLocalInputCustody() || hasPendingInputAheadOfContext()) {
        deferredContextOnlyBatch = finalizeOpts.batch;
        deferredContextOnlyWaitingForChange = false;
        markPassDirty();
        return 'deferred';
      }
      return await finalizeOpts.commit() ? 'committed' : 'withdrawn';
    },
    async enforceProviderInputAdmission(disposition, enforcement) {
      admissions.set(admissionKey(disposition), disposition);
      markPassDirty();
      notifyAdmissionChanged();
      if (enforcement?.waitForCurrentWork !== false && appliesToProviderInput(disposition)) {
        await Promise.all([
          waitForActiveProviderInputDispatches(),
          waitForActivePendingMaterializationTurns(),
        ]);
      }
      return { status: 'enforced', disposition };
    },
    async clearProviderInputAdmission(scope) {
      let disposition: ProviderInputActionRequiredDisposition;
      if (scope.epochId === undefined) {
        disposition = {
          kind: 'action_required',
          reason: 'group_unavailable',
          serviceId: scope.serviceId,
          groupId: scope.groupId,
        };
      } else {
        disposition = {
          kind: 'action_required',
          reason: 'generation_pending',
          serviceId: scope.serviceId,
          groupId: scope.groupId,
          epochId: scope.epochId,
        };
      }
      const key = admissionKey(disposition);
      const admission = admissions.get(key);
      if (!admission || (
        scope.epochId !== undefined
        && (
          admission.reason !== 'generation_pending'
          || admission.epochId !== scope.epochId
        )
      )) {
        return { status: 'not_matched' };
      }
      releaseAdmission(key);
      return { status: 'cleared' };
    },
    readProviderInputAdmission() {
      return readAdmission() ?? { kind: 'admitted' };
    },
    findUnavailableGroup(applies) {
      for (const admission of admissions.values()) {
        if (admission.reason !== 'generation_pending' && applies(admission)) return admission;
      }
      return null;
    },
    async waitUntilProviderInputAdmitted(waitOpts) {
      return await waitUntil(() => {
        const admission = readAdmission();
        return admission === null || (admission.reason !== 'generation_pending' && waitOpts.hasModelChange?.() === true);
      }, waitOpts.abortSignal);
    },
    runProviderInputDispatch,
    runProviderInputDispatchFromAdmission,
    async waitForNextInput(waitOpts: WaitForNextProviderInputOptions): Promise<MessageBatch<Mode, Message> | null> {
      const previousTurn = waitForNextInputTurn;
      let releaseTurn: () => void = () => {};
      const currentTurn = new Promise<void>((resolve) => {
        releaseTurn = resolve;
      });
      waitForNextInputTurn = previousTurn.catch(() => undefined).then(() => currentTurn);
      try {
        const canStart = await waitForSerializedWaitTurn(previousTurn, waitOpts.abortSignal);
        if (!canStart || waitOpts.abortSignal.aborted) {
          return null;
        }
        const canTakeInput = () => {
          const admission = readAdmission();
          return admission === null || (waitOpts.takeInputForGroupRefusal === true && admission.reason !== 'generation_pending');
        };
        collectionWake ??= createCollectionWake(opts.session);
        const batch = await waitForNextInput({
          ...opts,
          ...waitOpts,
          collectionWake,
          collection,
          hasPendingInputAheadOfContext,
          abortSignal: waitOpts.abortSignal,
          canTakeInput,
          waitUntilInputCanBeTaken: signal => {
            if (!waitOpts.beforeWaitingForInput || canTakeInput()) return waitUntil(canTakeInput, signal);
            return waitOpts.beforeWaitingForInput().then(() => waitUntil(canTakeInput, signal));
          },
          waitForAdmissionChange,
          takeReservedBatch: () => {
            const batch = reservedBatch;
            reservedBatch = null;
            if (batch) markPassDirty();
            return batch;
          },
          takeDeferredContextOnlyBatch: () => {
            if (deferredContextOnlyWaitingForChange) return null;
            const batch = deferredContextOnlyBatch;
            deferredContextOnlyBatch = null;
            return batch;
          },
          hasDeferredContextOnlyBatch: () => deferredContextOnlyBatch !== null,
          resumeDeferredContextOnlyBatch: () => { deferredContextOnlyWaitingForChange = false; },
          prepareContextOnlyInput: opts.takeContextOnlyInput ? (signal) => {
            // A take can acquire context custody before its asynchronous preparation
            // finishes. Keep that one operation across user-input wakes and waits.
            if (contextOnlyPreparation === null) {
              const preparation = (async () => await opts.takeContextOnlyInput?.(signal) ?? null)().then(
                value => ({ status: 'fulfilled' as const, value }),
                reason => ({ status: 'rejected' as const, reason }),
              );
              contextOnlyPreparation = preparation;
              // An empty take holds nothing once it settles, even when no pass retains it
              // (a pass parked behind held Pending rows never reaches the context path).
              void preparation.then((result) => {
                if (contextOnlyPreparation !== preparation || result.status !== 'fulfilled' || result.value !== null) return;
                contextOnlyPreparation = null;
                notifyLiveWorkChanged();
              });
              // No notification here: a context invalidation can yield an empty take,
              // which is not work. Readers still see the in-flight
              // preparation as busy; the retained result below is the edge observers are told about.
            }
            return contextOnlyPreparation;
          } : null,
          retainPreparedContextOnlyInput: (result) => {
            contextOnlyPreparation = null;
            if (result.status === 'rejected') {
              notifyLiveWorkChanged();
              throw result.reason;
            }
            deferredContextOnlyBatch = result.value;
            deferredContextOnlyWaitingForChange = false;
            if (result.value) markPassDirty();
            else notifyLiveWorkChanged();
            return result.value !== null;
          },
          reserveBatch: (batch) => {
            reservedBatch = batch;
            markPassDirty();
          },
          hasLocalInputCustody,
          isAdmitted: () => readAdmission() === null,
          readPassSequence: () => passSequence,
          runPendingMaterializationExclusive,
          runAdmittedMaterialization: claim => runAdmittedMaterialization(canTakeInput, claim),
        });
        if (batch) {
          releasedInputBatch = batch;
          markPassDirty();
        }
        return batch;
      } finally {
        if (waitOpts.abortSignal.aborted) collectionWake?.setDeadline();
        releaseTurn();
      }
    },
    drainPending,
    async pumpPendingWhileActive(pumpOpts) {
      await pumpPendingWhileActive({
        ...pumpOpts,
        waitForMetadataUpdate: opts.session.waitForMetadataUpdate,
        waitForAdmissionChange,
        drainPending,
      });
    },
  };
}

async function pumpPendingWhileActive(
  opts: ActiveTurnPendingPumpOptions & Readonly<{
    waitForMetadataUpdate: SessionProviderInputConsumerSession['waitForMetadataUpdate'];
    waitForAdmissionChange?: (abortSignal: AbortSignal) => Promise<boolean>;
    drainPending: (drainOpts?: DrainPendingOptions) => Promise<DrainPendingResult>;
  }>,
): Promise<void> {
  while (!opts.abortSignal.aborted && await (opts.shouldContinue?.() ?? true)) {
    const wakeController = new AbortController();
    const onAbort = () => wakeController.abort(opts.abortSignal.reason);
    opts.abortSignal.addEventListener('abort', onAbort, { once: true });
    if (opts.abortSignal.aborted) wakeController.abort(opts.abortSignal.reason);

    let passDirty = false;
    const armedWake = waitForWakeSignal({
      waitForMetadataUpdate: opts.waitForMetadataUpdate,
      waitForAdmissionChange: opts.waitForAdmissionChange,
      controller: wakeController,
      metadataWaitRetryBackoffMs: DEFAULT_SESSION_METADATA_WAIT_RETRY_BACKOFF_MS,
    }).then((winner) => {
      const didWake = winner.kind === 'meta' ? winner.ok
        : winner.kind === 'queue' ? winner.hasMessages : winner.changed;
      if (didWake) passDirty = true;
      return didWake;
    });

    try {
      const result = await opts.drainPending({
        ...opts,
        abortSignal: opts.abortSignal,
      });
      if (
        opts.abortSignal.aborted
        || !(await (opts.shouldContinue?.() ?? true))
        || result.stoppedReason === 'aborted'
        || result.stoppedReason === 'auth_failure'
      ) return;
      if (passDirty) continue;
      const didWake = result.retryAfterMs === undefined
        ? await armedWake
        : await Promise.race([
          armedWake,
          // Rejoin the retained claim under its owner's delay, just as the idle
          // consumer does; a missing metadata event cannot strand active input.
          waitForSessionMetadataRetryBackoff({
            abortSignal: wakeController.signal,
            backoffMs: result.retryAfterMs,
          }).then(() => true),
        ]);
      if (!didWake) return;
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

function createCollectionWake(session: SessionProviderInputConsumerSession) {
  let pending: { untilMs: number; due: AbortSignal; cancel: () => void; woke: boolean } | undefined;
  let publishedUntilMs = session.getAgentStateSnapshot?.()?.collectUntilMs;
  return {
    setDeadline(deferral?: Readonly<{ collectUntilMs: number; collectionWaitMs: number }>) {
      const untilMs = deferral?.collectUntilMs;
      if (pending?.untilMs !== untilMs || pending?.woke) {
        pending?.cancel();
        pending = undefined;
        if (deferral) {
          const deadline = new AbortController();
          const now = () => performance.now();
          const cancel = armDeadlineTimer(now() + deferral.collectionWaitMs, () => deadline.abort(), { now, unref: true });
          pending = { untilMs: deferral.collectUntilMs, due: deadline.signal, cancel, woke: false };
        }
      }
      if (publishedUntilMs === untilMs) return;
      session.publishCollectionDeadline?.(untilMs);
      publishedUntilMs = untilMs;
    },
    wait(pass: AbortSignal) {
      const current = pending;
      if (!current || current.woke || pass.aborted) return undefined;
      return new Promise<{ kind: 'collection' }>((resolve) => {
        const onDue = () => {
          current.woke = true;
          resolve({ kind: 'collection' });
        };
        if (current.due.aborted) onDue();
        else current.due.addEventListener('abort', onDue, { once: true, signal: pass });
      });
    },
  };
}

async function waitForNextInput<Mode, Message>(
  opts: WaitForNextInputOptions<Mode, Message>,
): Promise<MessageBatch<Mode, Message> | null> {
  const metadataWaitRetryBackoffMs =
    opts.metadataWaitRetryBackoffMs ?? DEFAULT_SESSION_METADATA_WAIT_RETRY_BACKOFF_MS;
  const refreshBeforeQueuedBatch = opts.refreshBeforeQueuedBatch !== false;
  let contextOnlyNeedsRead = true;

  while (true) {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    opts.abortSignal.addEventListener('abort', onAbort, { once: true });
    if (opts.abortSignal.aborted) {
      controller.abort();
    }

    try {
      const passSequence = opts.readPassSequence();
      const armedInputWake = waitForWakeSignal({
        messageQueue: opts.messageQueue,
        waitForMetadataUpdate: opts.session.waitForMetadataUpdate,
        waitForAdmissionChange: opts.waitForAdmissionChange,
        controller,
        metadataWaitRetryBackoffMs,
      });
      if (opts.abortSignal.aborted || opts.messageQueue.isClosed()) return null;
      if (!await opts.waitUntilInputCanBeTaken(opts.abortSignal)) return null;
      if (opts.resolveSessionMessageCollectMinutes?.() == null) {
        opts.collection.collecting = false;
        opts.collectionWake.setDeadline();
      }
      const reservedBatch = opts.takeReservedBatch();
      if (reservedBatch) {
        controller.abort('sessionProviderInputConsumer-reserved');
        return reservedBatch;
      }

      const existingBatch = await collectQueuedBatch(opts);
      if (existingBatch) {
        opts.resumeDeferredContextOnlyBatch();
        controller.abort('sessionProviderInputConsumer-existing');
        return await returnBatch(opts, existingBatch, refreshBeforeQueuedBatch);
      }

      const materialization = await materializePendingMessage(opts);
      const collectionDeferral = materialization?.type === 'deferred'
        && materialization.reason === 'collecting_session_messages' ? materialization : undefined;
      if (materialization !== null && materialization.type !== 'retryable_transport') {
        opts.collection.collecting = collectionDeferral !== undefined;
        opts.collectionWake.setDeadline(collectionDeferral);
      }
      if (materialization?.type === 'materialized') {
        opts.collection.released = materialization.collectionReleased === true;
        opts.collection.successor = materialization.collectionSuccessorLocalId === undefined ? undefined
          : { localId: materialization.localId, expectedLocalId: materialization.collectionSuccessorLocalId };
      } else if (materialization?.type === 'no_pending') {
        opts.collection.released = false;
      }
      const materializedBatch = await collectQueuedBatch(opts);
      if (materializedBatch) {
        opts.resumeDeferredContextOnlyBatch();
        controller.abort('sessionProviderInputConsumer-materialized');
        return await returnBatch(opts, materializedBatch, refreshBeforeQueuedBatch);
      }

      // A taken context-only item is retained outside the user queue, after both
      // direct and Pending input have had the opportunity to run.
      const canTakeContext = !opts.hasPendingInputAheadOfContext() && opts.isAdmitted();
      // Context changes retained behind Pending custody must be read once it drains.
      if (!canTakeContext) contextOnlyNeedsRead = true;
      const armContextOnlyWake = () => opts.waitForContextOnlyInputChange?.(controller.signal)
        .then(changed => {
          if (changed) contextOnlyNeedsRead = true;
          return { kind: 'context_only' as const, changed };
        });
      // A context source can stay ready until taken. Wait on queue/metadata/admission
      // alone while a foreground Pending input has priority.
      const contextOnlyWake = canTakeContext ? armContextOnlyWake() : undefined;

      let contextOnlyBatch = canTakeContext ? opts.takeDeferredContextOnlyBatch() : null;
      if (!contextOnlyBatch
        && canTakeContext
        && !opts.hasDeferredContextOnlyBatch()
        && (contextOnlyNeedsRead || !opts.waitForContextOnlyInputChange)
        && opts.prepareContextOnlyInput) {
        // An empty take stays settled until its source changes. Metadata updates
        // (including Guard's own notice) are not new context work.
        contextOnlyNeedsRead = false;
        // A context-ready signal may stay ready until its take settles. Only
        // user-input wakes interrupt preparation; they never cancel its custody.
        const preparation = await Promise.race([
          opts.prepareContextOnlyInput(opts.abortSignal).then(result => ({ kind: 'prepared' as const, result })),
          armedInputWake.then(() => ({ kind: 'wake' as const })),
        ]);
        if (preparation.kind === 'prepared') {
          // Recheck input priority after the asynchronous take, without repeating
          // the full preparation/materialization pass when nothing arrived.
          if (opts.abortSignal.aborted || opts.hasLocalInputCustody()
            || opts.hasPendingInputAheadOfContext() || !opts.isAdmitted()) {
            contextOnlyNeedsRead = true;
            continue;
          }
          if (opts.retainPreparedContextOnlyInput(preparation.result)) {
            contextOnlyBatch = opts.takeDeferredContextOnlyBatch();
          }
        } else contextOnlyNeedsRead = true;
      }
      if (contextOnlyBatch) {
        controller.abort('sessionProviderInputConsumer-context-only');
        return contextOnlyBatch;
      }

      if (
        opts.messageQueue.size() > 0
        || opts.readPassSequence() !== passSequence
        || !opts.canTakeInput()
      ) {
        controller.abort('sessionProviderInputConsumer-dirty-pass');
        continue;
      }

      // The claim can establish that only quiet context remains even when the
      // Home count stays the same. Subscribe before going idle at that version.
      const nextContextOnlyWake = opts.isAdmitted() && !opts.hasPendingInputAheadOfContext()
        ? contextOnlyWake ?? armContextOnlyWake() : undefined;
      const armedWake = Promise.race([
        armedInputWake,
        ...(nextContextOnlyWake ? [nextContextOnlyWake] : []),
      ]).then((winner) => {
        if ((winner.kind === 'meta' && winner.ok)
          || (winner.kind === 'queue' && winner.hasMessages)
          || ((winner.kind === 'context_only' || winner.kind === 'admission') && winner.changed)) {
          opts.resumeDeferredContextOnlyBatch();
        }
        return winner;
      });
      if (opts.beforeWaitingForInput) await opts.beforeWaitingForInput();
      const retryAfterMs = materialization?.type === 'retryable_transport' ? materialization.retryAfterMs : undefined;
      // The Pending owner retains a transport claim until settlement. Its retry hint
      // remains live after repeated uncertainty, even without another wake.
      const scheduledWake = retryAfterMs === undefined
        ? opts.collectionWake?.wait(controller.signal)
        : waitForSessionMetadataRetryBackoff({
          abortSignal: controller.signal,
          backoffMs: retryAfterMs,
        }).then(() => ({ kind: 'retry' as const }));
      const winner = scheduledWake ? await Promise.race([armedWake, scheduledWake]) : await armedWake;
      if (winner.kind === 'collection' || winner.kind === 'retry') continue;

      if (winner.kind === 'meta' && !winner.ok) {
        controller.abort('sessionProviderInputConsumer-meta-false');

        if (opts.abortSignal.aborted) {
          return null;
        }

        await callMetadataUpdate(opts.onMetadataUpdate, opts.abortSignal);
        continue;
      }

      controller.abort('sessionProviderInputConsumer');

      if (winner.kind === 'queue') {
        if (!winner.hasMessages) {
          return null;
        }
        const queuedBatch = await collectQueuedBatch(opts);
        if (queuedBatch) {
          return await returnBatch(
            opts,
            queuedBatch,
            refreshBeforeQueuedBatch || winner.refreshBeforeReturn === true,
          );
        }
        continue;
      }

      if (winner.kind === 'meta') {
        await callMetadataUpdate(opts.onMetadataUpdate, opts.abortSignal);
        const refreshedBatch = await collectQueuedBatch(opts);
        if (refreshedBatch) {
          return await returnBatch(opts, refreshedBatch, false);
        }
      }
    } finally {
      opts.abortSignal.removeEventListener('abort', onAbort);
      controller.abort('sessionProviderInputConsumer-pass-complete');
    }
  }
}

async function returnBatch<Mode, Message>(
  opts: WaitForNextInputOptions<Mode, Message>,
  batch: MessageBatch<Mode, Message>,
  refreshBeforeReturn: boolean,
): Promise<MessageBatch<Mode, Message> | null> {
  // Keep dequeued input in local custody across metadata and admission waits,
  // so concurrent Pending drains cannot overtake an interrupted batch.
  opts.reserveBatch(batch);
  if (!await opts.waitUntilInputCanBeTaken(opts.abortSignal)) {
    return null;
  }
  if (refreshBeforeReturn) {
    await callMetadataUpdate(opts.onMetadataUpdate, opts.abortSignal);
  }
  if (opts.abortSignal.aborted) {
    return null;
  }
  if (!await opts.waitUntilInputCanBeTaken(opts.abortSignal)) {
    return null;
  }
  return opts.takeReservedBatch();
}

async function collectQueuedBatch<Mode, Message>(
  opts: WaitForNextInputOptions<Mode, Message>,
): Promise<MessageBatch<Mode, Message> | null> {
  await opts.beforeCollectQueuedBatch?.();
  const readInputLocalIds = opts.readInputLocalIds;
  if (opts.collection.successor && readInputLocalIds) {
    const isLocalId = (localId: string) => (message: Message) => readInputLocalIds(message).includes(localId);
    const collectedSessionMessageLocalIds: string[] = [];
    while (opts.collection.successor && !opts.abortSignal.aborted) {
      const { localId, expectedLocalId }: NonNullable<CollectionDrain['successor']> = opts.collection.successor;
      const head = opts.messageQueue.readDispatchableMessages().next();
      if (head.done) {
        opts.collection.successor = undefined;
        break;
      }
      if (!isLocalId(localId)(head.value)) break;
      collectedSessionMessageLocalIds.push(localId);
      const next: MaterializeNextPendingResult | null = await materializePendingMessage(opts, {
        collectedSessionMessageLocalIds,
        collectionExpectedLocalId: expectedLocalId,
      });
      if (next?.type !== 'materialized') {
        opts.collection.successor = undefined;
        break;
      }
      opts.collection.released = next.collectionReleased === true;
      opts.collection.successor = next.collectionSuccessorLocalId === undefined ? undefined
        : { localId: next.localId, expectedLocalId: next.collectionSuccessorLocalId };
      if (opts.messageQueue.retainCollectionContext(isLocalId(localId), isLocalId(next.localId))) continue;
      try {
        if (next.updatedAt !== undefined && await opts.session.returnInputForPreparation?.(next.localId, next.updatedAt, opts.abortSignal)) {
          opts.collection.successor = undefined;
          opts.messageQueue.discardMatching(isLocalId(next.localId));
        }
      } catch (error) {
        // Keep local custody when Home could not confirm the return.
        logger.debug('[INPUT-CONSUMER] Could not return an undispatched collection successor', { error });
      }
      break;
    }
  }
  if (!opts.collection.released && opts.readQueuedFollowWakeLocalIds) {
    const pending = opts.session.getPendingQueueState?.();
    const queuedAtIntake = pending ? countMaterializablePendingRows(pending) : 0;
    let previousWakeCount = 0;
    // Home counts waiting rows here. Wakes already in the local queue have left that count.
    for (let remaining = queuedAtIntake; remaining > 0 && !opts.abortSignal.aborted; remaining--) {
      const ids = opts.readQueuedFollowWakeLocalIds();
      if (ids.length <= previousWakeCount) break;
      previousWakeCount = ids.length;
      await materializePendingMessage(opts, { retainedFollowWakeLocalIds: ids });
    }
  }
  if (opts.messageQueue.size() <= 0) {
    return null;
  }
  return await opts.messageQueue.waitForMessagesAndGetAsString(opts.abortSignal);
}

function logInputConsumerMaterializationDecision(opts: Readonly<{
  source: 'waitForNextInput' | 'drainPending';
  reconcileWhenEmpty: PendingMaterializationReconcileWhenEmpty;
  deliveryTiming: SessionPendingQueueDeliveryTiming | undefined;
  result: MaterializeNextPendingResult;
}>): void {
  logger.infoFile('[pendingQueue] input consumer materialization decision', {
    source: opts.source,
    reconcileWhenEmpty: opts.reconcileWhenEmpty,
    deliveryTiming: opts.deliveryTiming ?? 'after_foreground_ready',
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

async function materializePendingMessage<Mode, Message>(
  opts: WaitForNextInputOptions<Mode, Message>,
  retained: RetainedPendingInputs = {},
): Promise<MaterializeNextPendingResult | null> {
  return await opts.runPendingMaterializationExclusive(async () => {
    const { collectedSessionMessageLocalIds, retainedFollowWakeLocalIds } = retained;
    const hasPredecessor = () => {
      const collectionTail = collectedSessionMessageLocalIds?.at(-1);
      if (collectionTail !== undefined) {
        const queue = opts.messageQueue.readDispatchableMessages();
        const head = queue.next();
        return head.done || !opts.readInputLocalIds?.(head.value).includes(collectionTail) || !queue.next().done;
      }
      if (retainedFollowWakeLocalIds === undefined) return opts.hasLocalInputCustody();
      const currentIds = opts.readQueuedFollowWakeLocalIds?.();
      return retainedFollowWakeLocalIds.some((localId, index) => currentIds?.[index] !== localId);
    };
    if (opts.abortSignal.aborted || !opts.canTakeInput() || hasPredecessor()) return null;
    if (isSessionPendingDrainBlocked(opts.session)) return null;
    if ((await (opts.beforePendingMaterialize?.() ?? true)) !== true) return null;
    if (!opts.canTakeInput() || hasPredecessor()) return null;
    if ((await reconcilePendingProviderInputCustodyBeforeMaterialization(opts.session, retained)) !== true) return null;
    if (opts.abortSignal.aborted || !opts.canTakeInput() || hasPredecessor()) return null;

    let result: MaterializeNextPendingResult;
    const reconcileWhenEmpty = opts.reconcileWhenEmpty ?? 'throttled';
    const deliveryTiming = opts.resolvePendingQueueDeliveryTiming?.() ?? opts.pendingQueueDeliveryTiming;
    const configuredMinutes = opts.resolveSessionMessageCollectMinutes?.();
    const collectAfterMinutes = retainedFollowWakeLocalIds !== undefined ? undefined
      : collectedSessionMessageLocalIds?.length ? 0
      : configuredMinutes == null ? undefined
      : opts.collection.released ? 0 : configuredMinutes;
    try {
      result = await materializeWithRuntimeActivityTail(opts.session, {
        ...buildMaterializeOptions(reconcileWhenEmpty, deliveryTiming), ...retained,
        ...(collectAfterMinutes == null ? {} : { collectAfterMinutes }),
        runAdmittedMaterialization: opts.runAdmittedMaterialization,
      }, opts.abortSignal);
    } catch (error) {
      if (error instanceof PendingQueueMaterializationAuthError) throw error;
      if (readAuthenticationStatus(error) !== null) {
        throw new PendingQueueMaterializationAuthError();
      }
      logger.debug('[INPUT-CONSUMER] Pending materialization episode failed nonfatally', { error });
      return null;
    }
    logInputConsumerMaterializationDecision({
      source: 'waitForNextInput',
      reconcileWhenEmpty,
      deliveryTiming,
      result,
    });
    if (result.type === 'auth_failure' || (result.type === 'deferred' && result.reason === 'supervisor_auth_failed')) {
      throw new PendingQueueMaterializationAuthError();
    }
    return result;
  });
}

function withDefaultDrainOptions(
  session: SessionProviderInputConsumerSession,
  defaultPendingQueueDeliveryTiming: SessionPendingQueueDeliveryTiming | undefined,
  resolvePendingQueueDeliveryTiming: (() => SessionPendingQueueDeliveryTiming) | undefined,
  drainOpts: DrainPendingOptions | undefined,
  runAdmittedMaterialization?: MaterializeNextPendingOptions['runAdmittedMaterialization'],
): DrainPendingOptions & {
  session: SessionProviderInputConsumerSession;
  pendingQueueDeliveryTiming: SessionPendingQueueDeliveryTiming;
  runAdmittedMaterialization?: MaterializeNextPendingOptions['runAdmittedMaterialization'];
  resolvePendingQueueDeliveryTiming?: () => SessionPendingQueueDeliveryTiming;
} {
  return {
    ...(drainOpts ?? {}),
    session,
    runAdmittedMaterialization,
    pendingQueueDeliveryTiming: defaultPendingQueueDeliveryTiming ?? 'after_foreground_ready',
    ...(resolvePendingQueueDeliveryTiming ? { resolvePendingQueueDeliveryTiming } : {}),
  };
}

async function drainPendingMessages(
  opts: DrainPendingOptions & {
    session: SessionProviderInputConsumerSession;
    pendingQueueDeliveryTiming: SessionPendingQueueDeliveryTiming;
    runAdmittedMaterialization?: MaterializeNextPendingOptions['runAdmittedMaterialization'];
    resolvePendingQueueDeliveryTiming?: () => SessionPendingQueueDeliveryTiming;
  },
): Promise<DrainPendingResult> {
  try {
    if (opts.abortSignal?.aborted) {
      return { materialized: 0, stoppedReason: 'aborted' };
    }
    if (isSessionPendingDrainBlocked(opts.session)) {
      return { materialized: 0, stoppedReason: 'materialization_blocked' };
    }
    if ((await reconcilePendingProviderInputCustodyBeforeMaterialization(opts.session)) !== true) {
      return { materialized: 0, stoppedReason: 'materialization_blocked' };
    }
    if (opts.abortSignal?.aborted) {
      return { materialized: 0, stoppedReason: 'aborted' };
    }
    if (opts.shouldContinue && !(await opts.shouldContinue())) {
      return { materialized: 0, stoppedReason: 'drain_disallowed' };
    }
    if (isSessionPendingDrainBlocked(opts.session)) {
      return { materialized: 0, stoppedReason: 'materialization_blocked' };
    }

    if ((await (opts.session.shouldAttemptPendingMaterialization?.() ?? true)) !== true) {
      const currentPending = opts.session.getCurrentPendingQueueStateForLiveWork?.();
      if (currentPending?.known && currentPending.pendingCount === 0) {
        return { materialized: 0, stoppedReason: 'materialization_blocked' };
      }
      await opts.session.reconcilePendingQueueState?.({ force: true });
      if (opts.abortSignal?.aborted) {
        return { materialized: 0, stoppedReason: 'aborted' };
      }
      if (isSessionPendingDrainBlocked(opts.session)) {
        return { materialized: 0, stoppedReason: 'materialization_blocked' };
      }
      if ((await (opts.session.shouldAttemptPendingMaterialization?.() ?? true)) !== true) {
        return { materialized: 0, stoppedReason: 'materialization_blocked' };
      }
    }

    return await materializeNextPendingForDrain(
      opts.session,
      opts,
    );
  } catch (error) {
    return { materialized: 0, stoppedReason: readDrainErrorStoppedReason(error, opts) };
  }
}

/** The claim path: both callers claim next, so custody statuses ride on the claim reply. */
async function reconcilePendingProviderInputCustodyBeforeMaterialization(
  session: SessionProviderInputConsumerSession,
  retained: RetainedPendingInputs = {},
): Promise<boolean> {
  const { retainedFollowWakeLocalIds, collectedSessionMessageLocalIds } = retained;
  return await (session.reconcilePendingProviderInputCustodyBeforeMaterialization?.({
    beforeClaim: true, retainedFollowWakeLocalIds,
    ...(collectedSessionMessageLocalIds ? { collectedSessionMessageLocalIds } : {}),
  }) ?? true);
}

function hasHeldPendingInput(session: SessionProviderInputConsumerSession): boolean {
  const pending = session.getPendingQueueState?.();
  return pending?.known === true && pending.pendingCount > 0 && isSessionPendingDrainBlocked(session);
}

function isSessionPendingDrainBlocked(session: SessionProviderInputConsumerSession): boolean {
  const metadata = session.getMetadataSnapshot?.();
  return isSessionPendingQueueHoldBlockingPendingDrain(metadata, session.getPendingMessageEditHoldIds?.() ?? null)
    || (session.getMetadataSnapshot !== undefined && readSessionExplicitStopV1FromMetadata(metadata) !== null);
}

async function materializeNextPendingForDrain(
  session: SessionProviderInputConsumerSession,
  opts: DrainPendingOptions & {
    pendingQueueDeliveryTiming: SessionPendingQueueDeliveryTiming;
    runAdmittedMaterialization?: MaterializeNextPendingOptions['runAdmittedMaterialization'];
    resolvePendingQueueDeliveryTiming?: () => SessionPendingQueueDeliveryTiming;
  },
): Promise<DrainPendingResult> {
    try {
      const reconcileWhenEmpty = 'force';
      const deliveryTiming = opts.resolvePendingQueueDeliveryTiming?.() ?? opts.pendingQueueDeliveryTiming;
      const result = await materializeWithRuntimeActivityTail(
          session,
          {
            ...buildMaterializeOptions(reconcileWhenEmpty, deliveryTiming),
            runAdmittedMaterialization: opts.runAdmittedMaterialization,
            ...(opts.togetherWithLocalId && opts.abortSignal
              ? { togetherTurn: { localId: opts.togetherWithLocalId, signal: opts.abortSignal } } : {}),
          },
          opts.abortSignal ?? new AbortController().signal,
        );
      logInputConsumerMaterializationDecision({
        source: 'drainPending',
        reconcileWhenEmpty,
        deliveryTiming,
        result,
      });
      if (result.type === 'materialized') return { materialized: 1, stoppedReason: 'materialized' };
      if (result.type === 'auth_failure') {
        logTerminalAuthDrainStop(opts, null);
        return { materialized: 0, stoppedReason: 'auth_failure' };
      }
      if (result.type === 'deferred') {
        if (result.reason === REQUESTER_ADMITTED_FACTS_UNAVAILABLE) return { materialized: 0, stoppedReason: result.reason };
        if (result.reason === 'supervisor_auth_failed') {
          logTerminalAuthDrainStop(opts, null);
          return { materialized: 0, stoppedReason: 'auth_failure' };
        }
        return { materialized: 0, stoppedReason: 'deferred' };
      }
      if (result.type === 'retryable_transport') return { materialized: 0, stoppedReason: 'error',
        ...(result.retryAfterMs === undefined ? {} : { retryAfterMs: result.retryAfterMs }) };
      return { materialized: 0, stoppedReason: 'no_pending' };
    } catch (error) {
      return { materialized: 0, stoppedReason: readDrainErrorStoppedReason(error, opts) };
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
  waitForMetadataUpdate: (abortSignal?: AbortSignal) => Promise<boolean>;
  waitForAdmissionChange?: (abortSignal: AbortSignal) => Promise<boolean>;
  controller: AbortController;
  metadataWaitRetryBackoffMs: number;
}): Promise<WakeWinner> {
  const queueWait = opts.messageQueue
    ?.waitForMessagesSignal(opts.controller.signal)
    .then((hasMessages) => ({ kind: 'queue' as const, hasMessages }));
  const admissionWait = opts.waitForAdmissionChange?.(opts.controller.signal)
    .then((changed) => ({ kind: 'admission' as const, changed }));
  while (true) {
    if (opts.controller.signal.aborted) {
      return { kind: 'meta', ok: false };
    }

    const metaWait = opts.waitForMetadataUpdate(opts.controller.signal).then(
      (ok) => ({ kind: 'meta' as const, ok }),
      () => ({ kind: 'meta' as const, ok: false }),
    );
    const winner = await Promise.race([
      ...(queueWait ? [queueWait] : []),
      metaWait,
      ...(admissionWait ? [admissionWait] : []),
    ]);
    if (winner.kind !== 'meta' || winner.ok || opts.controller.signal.aborted) {
      return winner;
    }

    // Keep the adapter-unavailable retry bounded without polling the queue. Real client
    // waits retain their subscription through transient disconnects.
    const queueOrBackoffWinner = await Promise.race([
      ...(queueWait ? [queueWait] : []),
      ...(admissionWait ? [admissionWait] : []),
      waitForSessionMetadataRetryBackoff({
        abortSignal: opts.controller.signal,
        backoffMs: opts.metadataWaitRetryBackoffMs,
      }).then(() => null),
    ]);
    if (queueOrBackoffWinner) {
      return queueOrBackoffWinner.kind === 'queue'
        ? { ...queueOrBackoffWinner, refreshBeforeReturn: true }
        : queueOrBackoffWinner;
    }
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
    .then(async () => await onMetadataUpdate(abortSignal))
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
