import type { MessageQueueBatch } from '@/agent/runtime/modeMessageQueue';
import type { HostRuntimeActivitySnapshot } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import type {
  MaterializeNextPendingOptions,
  MaterializeNextPendingResult,
  RuntimeActivitySnapshotTail,
} from '@/api/session/sessionClientPort';
import type { KnownPendingQueueState, PendingQueueState } from '@/api/session/pendingQueueState';
import type { AgentState } from '@/api/types';

export type SessionInputLiveWork = Readonly<{
  session: 'active' | 'settled' | 'unknown';
  input: 'active' | 'settled' | 'unknown';
  /** Native provider work, excluding child Execution Runs; omission is unknown. */
  nativeRuntimeActivity?: 'active' | 'settled' | 'unknown';
  /** Older runners omit these fields; omission cannot prove settlement. */
  agents?: 'active' | 'settled' | 'unknown';
  attention?: 'active' | 'settled' | 'unknown';
  agentsActiveCount?: number;
  settledAt?: number;
  /** An outstanding commitment can transfer to the next host even though the old host is settled. */
  needsHandover?: true;
}>;

export type MessageBatch<Mode, Message> = MessageQueueBatch<Mode, Message>;

export type PendingMaterializationReconcileWhenEmpty = 'force' | 'throttled' | 'skip';

export type SessionProviderInputConsumerSession = Readonly<{
  waitForMetadataUpdate: (abortSignal?: AbortSignal) => Promise<boolean>;
  getMetadataSnapshot?: () => unknown;
  getPendingMessageEditHoldIds?: () => readonly string[] | null;
  getAgentStateSnapshot?: () => AgentState | null;
  publishCollectionDeadline?: (collectUntilMs: number | undefined) => void;
  readSubagentLiveWork?: () => Readonly<{ state: 'active' | 'settled' | 'unknown'; activeCount: number }>;
  subscribeSubagentLiveWork?: (listener: () => void) => () => void;
  readNativeRuntimeActivitySnapshot?: () => HostRuntimeActivitySnapshot;
  readRuntimeActivitySnapshotTail?: () => RuntimeActivitySnapshotTail;
  waitForRuntimeActivitySnapshotTailChange?: (
    sequence: number,
    abortSignal?: AbortSignal,
  ) => Promise<boolean>;
  materializeNextPendingMessageSafely?: (opts?: MaterializeNextPendingOptions) => Promise<MaterializeNextPendingResult>;
  returnInputForPreparation?: (localId: string, claimUpdatedAt: number, signal: AbortSignal) => Promise<boolean>;
  /** Compatibility-only surface; the session-input owner never invokes it. */
  popPendingMessage?: () => Promise<boolean>;
  shouldAttemptPendingMaterialization?: () => boolean | Promise<boolean>;
  /** Only claimed messages the Agent never got are held, these among them: ending this process returns them to the Home. */
  holdsOnlyUndispatchedProviderInput?: (localIds: readonly string[]) => boolean;
  /**
   * Synchronous observed Pending state at the context-only dispatch ordering point. Claimed next-turn
   * context stays counted at the Home until a turn carries it; those retained here aren't waiting input.
   */
  hasPendingProviderInput?: (retainedContextLocalIds: readonly string[]) => boolean;
  /** Home confirmed that every remaining input is retained for a later turn. */
  hasOnlyRetainedPendingContext?: (state: KnownPendingQueueState) => boolean;
  /** `beforeClaim`: the claim reply carries settled custody's statuses, so no separate list read. */
  reconcilePendingProviderInputCustodyBeforeMaterialization?: (opts?: Readonly<{ beforeClaim?: boolean; retainedFollowWakeLocalIds?: readonly string[]; collectedSessionMessageLocalIds?: readonly string[] }>) => Promise<boolean>;
  reconcilePendingQueueState?: (opts: { force: boolean }) => unknown | Promise<unknown>;
  getCurrentPendingQueueStateForLiveWork?: () => PendingQueueState | undefined;
  readPendingQueueStateForLiveWork?: () => Promise<PendingQueueState>;
  /** Incumbent synchronous projection, used only to detect change edges. */
  getPendingQueueState?: () => PendingQueueState;
}>;

export type DrainPendingStoppedReason =
  | typeof import('@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol').REQUESTER_ADMITTED_FACTS_UNAVAILABLE
  | 'action_required'
  | 'aborted'
  | 'auth_failure'
  | 'deferred'
  | 'drain_disallowed'
  | 'error'
  | 'materialization_blocked'
  | 'materialized'
  | 'no_pending';

export type DrainPendingOptions = Readonly<{
  reason?: string;
  beforeFirstPrompt?: true;
  abortSignal?: AbortSignal;
  togetherWithLocalId?: string;
  shouldContinue?: () => boolean | Promise<boolean>;
  logPrefix?: string;
}>;

export type DrainPendingResult = Readonly<{
  materialized: number;
  stoppedReason: DrainPendingStoppedReason;
  /** The materialization owner's delay for rejoining its retained claim. */
  retryAfterMs?: number;
}>;

export type ActiveTurnPendingPumpOptions = Omit<DrainPendingOptions, 'abortSignal'> & Readonly<{
  abortSignal: AbortSignal;
}>;

export type WaitForNextProviderInputOptions = Readonly<{
  abortSignal: AbortSignal;
  /** The prompt loop can retain the original input while the selected pool is unavailable. */
  takeInputForGroupRefusal?: boolean;
  beforeCollectQueuedBatch?: (() => void | Promise<void>) | null;
  readQueuedFollowWakeLocalIds?: () => readonly string[];
  beforePendingMaterialize?: (() => boolean | Promise<boolean>) | null;
  onMetadataUpdate?: (() => void | Promise<void>) | null;
  /** Runs before this consumer parks awaiting a later input or admission. */
  beforeWaitingForInput?: () => Promise<void>;
}>;

export type SessionProviderInputConsumer<Mode, Message> = Readonly<{
  /** Re-evaluate Pending eligibility after the runtime's settled-turn boundary. */
  notifyInputReadinessChanged: () => void;
  /** Bind the foreground turn owner and return the callback for its custody edges. */
  bindForegroundTurnActivity: (readActive: () => boolean) => () => void;
  /** `forHandover`: a message that only waits for its next preparation counts as settled; the next host prepares it. */
  readLiveWork: (opts?: Readonly<{ forHandover?: boolean }>) => Promise<SessionInputLiveWork>;
  /** The prompt loop's wait before it prepares the same message again. */
  waitForPreparationRetry: (localIds: readonly string[], wait: () => Promise<void>) => Promise<void>;
  /** An observation without current Pending facts requires a fresh read before publication. */
  subscribeLiveWork: (listener: (activity: SessionInputLiveWork | undefined) => void) => () => void;
  /** The prompt-loop owner releases the batch after preparation/turn custody settles. */
  releaseInputBatch: () => void;
  /** A taken foreground input owns the runner until settlement, even before a turn start is published. */
  observeForegroundInputBoundary: (signal: AbortSignal, onBoundary?: () => void) => Promise<boolean> | null;
  waitForNextInput: (opts: WaitForNextProviderInputOptions) => Promise<MessageBatch<Mode, Message> | null>;
  deferContextOnlyInput: (batch: MessageBatch<Mode, Message>) => void;
  finalizeContextOnlyInput: (opts: Readonly<{
    batch: MessageBatch<Mode, Message>;
    abortSignal: AbortSignal;
    recheck: () => Promise<boolean>;
    /** Invoked synchronously after the queue's positive check; false means withdrawn. */
    commit: () => Promise<boolean>;
  }>) => Promise<'committed' | 'deferred' | 'withdrawn'>;
  waitUntilProviderInputAdmitted: (opts: { abortSignal: AbortSignal; hasModelChange?: () => boolean }) => Promise<boolean>;
  runProviderInputDispatch: <Value>(opts: Readonly<{
    abortSignal: AbortSignal;
    onGroupUnavailable?: (admission: ProviderInputGroupUnavailableDisposition) => never;
    dispatch: () => Promise<Value>;
  }>) => Promise<
    | Readonly<{ status: 'dispatched'; value: Value }>
    | Readonly<{ status: 'cancelled' }>
  >;
  runProviderInputDispatchFromAdmission: <Value>(opts: Readonly<{
    admission: Extract<
      ProviderInputActionRequiredDisposition,
      { reason: 'generation_pending' }
    >;
    abortSignal: AbortSignal;
    dispatch: () => Promise<Value>;
  }>) => Promise<
    | Readonly<{ status: 'dispatched'; value: Value }>
    | Readonly<{ status: 'cancelled' }>
  >;
  drainPending: (opts?: DrainPendingOptions) => Promise<DrainPendingResult>;
  pumpPendingWhileActive: (opts: ActiveTurnPendingPumpOptions) => Promise<void>;
  enforceProviderInputAdmission: (
    disposition: ProviderInputActionRequiredDisposition,
    opts?: Readonly<{ waitForCurrentWork: false }>,
  ) => Promise<Readonly<{ status: 'enforced'; disposition: ProviderInputActionRequiredDisposition }>>;
  clearProviderInputAdmission: (scope: Readonly<{
    serviceId: string;
    groupId: string;
    epochId?: string;
  }>) => Promise<Readonly<{ status: 'cleared' | 'not_matched' }>>;
  readProviderInputAdmission: () => ProviderInputAdmissionDisposition;
  findUnavailableGroup: (
    applies: (scope: ProviderInputGroupUnavailableDisposition) => boolean,
  ) => ProviderInputGroupUnavailableDisposition | null;
}>;

export type ProviderInputGroupUnavailableDisposition = Readonly<{
  kind: 'action_required';
  reason: 'group_unavailable' | 'group_missing';
  serviceId: string;
  groupId: string;
}>;

export type ProviderInputActionRequiredDisposition = ProviderInputGroupUnavailableDisposition | Readonly<{
  kind: 'action_required';
  reason: 'generation_pending';
  serviceId: string;
  groupId: string;
  epochId: string;
}>;

export type ProviderInputAdmissionDisposition =
  | Readonly<{ kind: 'admitted' }>
  | ProviderInputActionRequiredDisposition;
