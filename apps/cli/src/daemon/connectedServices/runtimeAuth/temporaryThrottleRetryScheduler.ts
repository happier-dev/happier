import { join } from 'node:path';
import { logger } from '@/ui/logger';

import { SessionContinuationResumePromptModeV1Schema } from '@happier-dev/protocol/sessions/continuation/recoveryV1';
import type { SessionContinuationResumePromptModeV1 } from '@happier-dev/protocol';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { projectTemporaryThrottleRecoveryMetadata } from './projection/temporaryThrottleRecoveryMetadata';
import { configuration } from '@/configuration';
import { projectTemporaryThrottleRecoveryFingerprint, type CancelTemporaryThrottleRecovery } from '@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl';
import type { SessionUsageLimitRecoveryReadinessProbeResult } from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryControlTypes';
import {
  DurableBackoffRecoveryScheduler,
  type DurableBackoffRecoveryStore,
} from '../recoveryScheduler/DurableBackoffRecoveryScheduler';
import { createRecoveryIntentFileStore } from '../recoveryScheduler/recoveryIntentFileStore';
import type { ConnectedAccountServiceKey, QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol';
import { projectQualifiedConnectedAccountGroupSelectorMembersV4 } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { readActiveSharedPoolMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { ProviderAccountUsageStore } from '../accountUsage/store';
import type { ConnectedServiceAccountLimitAnswer } from '../quotas/ConnectedServiceQuotasCoordinator';
import { resolvePostResetQuotaCheckAtMs } from './runtimeAuthRecoveryBackoff';
import { connectedServiceRecoveryScopeKey, type ConnectedServiceRecoveryScope } from '../runtimeRegistry/target';
import { buildContinuationResumePrompt } from '../continuation/continuationResumePrompt';
import {
  ConnectedServiceRuntimeAuthFailureKindSchema,
  type ConnectedServiceRuntimeAuthFailureKind,
} from './types';

import type { QuotaRecoveryWakeMatch } from '../recoveryScheduler/DurableBackoffRecoveryScheduler';

type TemporaryThrottleIntentStatus = 'waiting' | 'checking' | 'awaiting_outcome' | 'cancelled' | 'exhausted';

export type ConnectedServiceTemporaryThrottleContinuationIntent = Readonly<{
  interruptedOriginId: string;
  resumePromptMode: SessionContinuationResumePromptModeV1;
  customResumePrompt: string | null;
  recoveryKind: ConnectedServiceRuntimeAuthFailureKind;
}>;

export type ConnectedServiceTemporaryThrottleRetryIntent = Readonly<{
  v: 1;
  sessionId: string;
  /** sessionId is the durable scheduler's opaque key; scope is the runtime authority. */
  scope?: ConnectedServiceRecoveryScope;
  serviceId: string;
  profileId: string | null;
  groupId: string | null;
  status: TemporaryThrottleIntentStatus;
  issueFingerprint: string;
  armedAtMs: number;
  nextRetryAtMs: number | null;
  retryAfterMs: number | null;
  resetAtMs: number | null;
  attemptCount: number;
  maxAttempts: number;
  lastError: string | null;
  continuation: ConnectedServiceTemporaryThrottleContinuationIntent | null;
  capacityFailureCount?: number;
  followPoolAfterGeneration?: number;
}>;

type ConnectedServiceTemporaryThrottleRetrySchedulerDeps = Readonly<{
  shutdownSignal?: AbortSignal;
  nowMs: () => number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  jitterMs?: () => number;
  onStateChange?: (sessionId: string, intent: ConnectedServiceTemporaryThrottleRetryIntent | null, previous: ConnectedServiceTemporaryThrottleRetryIntent | null) => Promise<void> | void;
  store?: DurableBackoffRecoveryStore<ConnectedServiceTemporaryThrottleRetryIntent> | null;
  readUsageLimitReadiness?: (intent: ConnectedServiceTemporaryThrottleRetryIntent) => Promise<SessionUsageLimitRecoveryReadinessProbeResult | Readonly<{ status: 'superseded' }>>;
  wakeAttachedRunSession?: (runId: string, signal: AbortSignal) => Promise<'retry' | 'discard'>;
  resume: (
    intent: ConnectedServiceTemporaryThrottleRetryIntent,
    context: Readonly<{ sessionId: string }>,
  ) => Promise<
    | Readonly<{ status: 'continued' }>
    | Readonly<{ status: 'retry'; lastError: string }>
    | Readonly<{ status: 'superseded'; reason: string }>
    | Readonly<{ status: 'terminal'; lastError: string }>
  >;
}>;

type EnableTemporaryThrottleRetryInput = Readonly<{
  sessionId: string;
  scope?: ConnectedServiceRecoveryScope;
  serviceId: string;
  profileId: string | null;
  groupId: string | null;
  issueFingerprint: string;
  retryAfterMs?: number | null;
  resetAtMs?: number | null;
  followPoolAfterGeneration?: number;
  continuation?: ConnectedServiceTemporaryThrottleContinuationIntent | null;
}>;

function createDefaultTemporaryThrottleRetryStore(): DurableBackoffRecoveryStore<ConnectedServiceTemporaryThrottleRetryIntent> {
  return createRecoveryIntentFileStore(join(
    configuration.activeServerDir,
    'connected-services',
    'temporary-throttle-recovery.json',
  ));
}

function isRestorableRunWait(intent: ConnectedServiceTemporaryThrottleRetryIntent | null, retainedDetachedInput = false):
  intent is ConnectedServiceTemporaryThrottleRetryIntent {
  // A detached Run can still be waiting for its Home after the quota scheduler released it.
  return intent?.scope?.kind === 'run' && (intent.status === 'waiting' || intent.status === 'checking'
    || retainedDetachedInput && intent.status === 'awaiting_outcome');
}

/** Classify retained input without scheduling work from an inventory reader. */
export function hasPersistedExecutionRunRecoveryWait(runId: string, retainedDetachedInput: boolean): boolean {
  const key = connectedServiceRecoveryScopeKey({ kind: 'run', runId });
  const store = createDefaultTemporaryThrottleRetryStore();
  return isRestorableRunWait(normalizeIntent(store.readAuthoritative?.(key) ?? store.read(key)), retainedDetachedInput);
}

function normalizeNonNegativeInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const normalized = Math.trunc(value);
  return normalized >= 0 ? normalized : null;
}

function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeContinuationIntent(
  value: unknown,
): ConnectedServiceTemporaryThrottleContinuationIntent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const interruptedOriginId = normalizeString(record.interruptedOriginId);
  const resumePromptMode = SessionContinuationResumePromptModeV1Schema.safeParse(record.resumePromptMode);
  const recoveryKind = ConnectedServiceRuntimeAuthFailureKindSchema.safeParse(record.recoveryKind);
  if (!interruptedOriginId || !resumePromptMode.success || !recoveryKind.success) return null;
  return {
    interruptedOriginId,
    resumePromptMode: resumePromptMode.data,
    customResumePrompt: typeof record.customResumePrompt === 'string'
      ? record.customResumePrompt
      : null,
    recoveryKind: recoveryKind.data,
  };
}

function buildOccurrenceFingerprint(
  issueFingerprint: string,
  continuation: ConnectedServiceTemporaryThrottleContinuationIntent | null,
): string {
  return continuation
    ? `${issueFingerprint}:origin:${continuation.interruptedOriginId}`
    : issueFingerprint;
}

function normalizeIntent(value: unknown): ConnectedServiceTemporaryThrottleRetryIntent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.v !== 1) return null;
  if (
    record.status !== 'waiting'
    && record.status !== 'checking'
    && record.status !== 'awaiting_outcome'
    && record.status !== 'cancelled'
    && record.status !== 'exhausted'
  ) return null;
  const sessionId = normalizeString(record.sessionId);
  const serviceId = normalizeString(record.serviceId);
  const issueFingerprint = normalizeString(record.issueFingerprint);
  const armedAtMs = normalizeNonNegativeInteger(record.armedAtMs);
  const nextRetryAtMs = record.nextRetryAtMs === null ? null : normalizeNonNegativeInteger(record.nextRetryAtMs);
  const retryAfterMs = record.retryAfterMs === null ? null : normalizeNonNegativeInteger(record.retryAfterMs);
  const resetAtMs = record.resetAtMs === null ? null : normalizeNonNegativeInteger(record.resetAtMs);
  const attemptCount = normalizeNonNegativeInteger(record.attemptCount);
  const maxAttempts = normalizeNonNegativeInteger(record.maxAttempts);
  const continuation = normalizeContinuationIntent(record.continuation);
  const followPoolAfterGeneration = normalizeNonNegativeInteger(record.followPoolAfterGeneration);
  const rawScope = record.scope;
  const scope = rawScope && typeof rawScope === 'object' && !Array.isArray(rawScope)
    ? rawScope as Record<string, unknown> : null;
  if (scope && (scope.kind !== 'run' || !normalizeString(scope.runId) || sessionId !== connectedServiceRecoveryScopeKey({ kind: 'run', runId: normalizeString(scope.runId) }))) return null;
  const ownSignInRun = scope?.kind === 'run' && continuation?.recoveryKind === 'usage_limit'
    && record.serviceId === '' && record.profileId === null && record.groupId === null;
  if (
    !sessionId
    || (!serviceId && !ownSignInRun)
    || !issueFingerprint
    || armedAtMs === null
    || nextRetryAtMs === undefined
    || retryAfterMs === undefined
    || resetAtMs === undefined
    || attemptCount === null
    || maxAttempts === null
  ) return null;

  return {
    v: 1,
    sessionId,
    ...(scope ? { scope: { kind: 'run' as const, runId: normalizeString(scope.runId) } } : {}),
    serviceId,
    profileId: normalizeString(record.profileId) || null,
    groupId: normalizeString(record.groupId) || null,
    status: record.status,
    issueFingerprint,
    armedAtMs,
    nextRetryAtMs,
    retryAfterMs,
    resetAtMs,
    attemptCount,
    maxAttempts: 0,
    lastError: normalizeString(record.lastError) || null,
    continuation,
    ...(scope && record.groupId && record.profileId && continuation?.recoveryKind === 'usage_limit' && followPoolAfterGeneration !== null
      ? { followPoolAfterGeneration } : {}),
    ...(normalizeNonNegativeInteger(record.capacityFailureCount) !== null
      ? { capacityFailureCount: normalizeNonNegativeInteger(record.capacityFailureCount)! }
      : {}),
  };
}

function resolveInitialRetryAtMs(input: Readonly<{
  nowMs: number;
  retryAfterMs: number | null;
  resetAtMs: number | null;
  baseBackoffMs: number;
}>): number {
  if (input.resetAtMs !== null || input.retryAfterMs !== null) {
    return Math.max(input.nowMs, input.resetAtMs ?? 0, input.nowMs + (input.retryAfterMs ?? 0));
  }
  return input.nowMs + input.baseBackoffMs;
}

function isTemporaryProviderRetry(intent: ConnectedServiceTemporaryThrottleRetryIntent): boolean {
  const kind = intent.continuation?.recoveryKind;
  return kind === 'capacity' || kind === 'temporary_throttle';
}

function providerRetryFloorMs(intent: ConnectedServiceTemporaryThrottleRetryIntent): number {
  return Math.max(intent.retryAfterMs === null ? 0 : intent.armedAtMs + intent.retryAfterMs, intent.resetAtMs ?? 0);
}

function mergeTemporaryThrottleIntent(
  previous: ConnectedServiceTemporaryThrottleRetryIntent | null,
  next: ConnectedServiceTemporaryThrottleRetryIntent,
): ConnectedServiceTemporaryThrottleRetryIntent {
  if (!previous) return next;
  if (previous.issueFingerprint !== next.issueFingerprint) return next;
  if (previous.status === 'cancelled' || previous.status === 'exhausted') return previous;
  return {
    ...next,
    status: previous.status,
    attemptCount: previous.attemptCount,
    nextRetryAtMs: previous.nextRetryAtMs === null
      ? next.nextRetryAtMs
      : Math.min(previous.nextRetryAtMs, next.nextRetryAtMs ?? previous.nextRetryAtMs),
    lastError: previous.lastError,
    maxAttempts: 0,
  };
}

type RunWaitResult =
  | Readonly<{ status: 'resumed' | 'unavailable' }>
  | Readonly<{ status: 'cancelled'; reason?: 'reconnect_required' }>;
export type RestoredRunWaitResult =
  | Readonly<{ status: 'resumed'; input: string }>
  | Readonly<{ status: 'unavailable' }>
  | Extract<RunWaitResult, { status: 'cancelled' }>;
export type RunQuotaWake = Readonly<{
  store: ProviderAccountUsageStore;
  readGroup(input: Readonly<{ serviceId: ConnectedAccountServiceKey; groupId: string }>): Promise<QualifiedConnectedAccountGroupV4 | null>;
  providerLimitId?: string | null;
  isCurrent(): boolean;
}>;

type GroupedRunQuotaWait = ConnectedServiceTemporaryThrottleRetryIntent & {
  scope: Extract<ConnectedServiceRecoveryScope, { kind: 'run' }>;
  groupId: string;
  profileId: string;
};

function isGroupedRunQuotaWait(intent: ConnectedServiceTemporaryThrottleRetryIntent | null): intent is GroupedRunQuotaWait {
  return intent?.status === 'waiting' && intent.scope?.kind === 'run'
    && intent.continuation?.recoveryKind === 'usage_limit' && Boolean(intent.groupId && intent.profileId);
}

type RunRecoveryWaiter = Readonly<{
  quotaWake?: RunQuotaWake;
  signal: AbortSignal;
  settle(result: RunWaitResult): void;
  onWaiting(intent: ConnectedServiceTemporaryThrottleRetryIntent): void;
  checkAccountLimit?: () => Promise<ConnectedServiceAccountLimitAnswer>;
}>;

export class ConnectedServiceTemporaryThrottleRetryScheduler {
  readonly #nowMs: () => number;
  readonly #baseBackoffMs: number;
  readonly #hasDurableStore: boolean;
  readonly #scheduler: DurableBackoffRecoveryScheduler<ConnectedServiceTemporaryThrottleRetryIntent>;
  readonly #runWaiters = new Map<string, RunRecoveryWaiter>();

  constructor(private readonly deps: ConnectedServiceTemporaryThrottleRetrySchedulerDeps) {
    this.#nowMs = deps.nowMs;
    this.#baseBackoffMs = Math.max(1, Math.trunc(deps.baseBackoffMs ?? 1_000));
    const sourceStore = deps.store === undefined
      ? createDefaultTemporaryThrottleRetryStore()
      : deps.store;
    const settleRunWaiter = (key: string, intent: ConnectedServiceTemporaryThrottleRetryIntent | null) => {
      const waiter = this.#runWaiters.get(key);
      if (!waiter || intent?.scope?.kind !== 'run') return;
      if (intent.status === 'waiting') waiter.onWaiting(intent);
      else if (intent.status === 'awaiting_outcome') waiter.settle({ status: 'resumed' });
      else if (intent.status === 'cancelled' || intent.status === 'exhausted') {
        waiter.settle(intent.lastError === 'reconnect_required'
          ? { status: 'cancelled', reason: intent.lastError }
          : { status: 'cancelled' });
      }
    };
    const store: DurableBackoffRecoveryStore<ConnectedServiceTemporaryThrottleRetryIntent> | null = sourceStore ? {
      ...sourceStore,
      write: async (sessionId: string, intent: ConnectedServiceTemporaryThrottleRetryIntent) => {
        const previous = normalizeIntent(sourceStore.readAuthoritative?.(sessionId) ?? sourceStore.read(sessionId));
        await sourceStore.write(sessionId, intent);
        await deps.onStateChange?.(sessionId, intent, previous);
        settleRunWaiter(sessionId, intent);
      },
      ...(sourceStore.remove ? { remove: async (sessionId: string) => {
        const previous = normalizeIntent(sourceStore.readAuthoritative?.(sessionId) ?? sourceStore.read(sessionId));
        await sourceStore.remove!(sessionId);
        await deps.onStateChange?.(sessionId, null, previous);
        if (previous?.scope?.kind === 'run') this.#runWaiters.get(sessionId)?.settle({ status: 'cancelled' });
      } } : {}),
      ...(sourceStore.transact ? { transact: async <TResult>(sessionId: string, transaction: Parameters<NonNullable<typeof sourceStore.transact>>[1]): Promise<TResult> => {
        let previous: ConnectedServiceTemporaryThrottleRetryIntent | null = null;
        let intentChanged = false;
        const result = await sourceStore.transact!(sessionId, (current) => {
          previous = current.intent;
          const next = transaction(current);
          intentChanged = next.intent !== current.intent;
          return next;
        });
        // No-op cancellation and rejected stale occurrences have no presentation
        // change. In particular, Stop must not fetch Home state for null → null.
        if (!intentChanged) return result as TResult;
        const current = normalizeIntent(sourceStore.readAuthoritative?.(sessionId) ?? sourceStore.read(sessionId));
        await deps.onStateChange?.(sessionId, current, previous);
        settleRunWaiter(sessionId, current);
        return result as TResult;
      } } : {}),
    } : sourceStore;
    this.#hasDurableStore = Boolean(store);
    this.#scheduler = new DurableBackoffRecoveryScheduler<ConnectedServiceTemporaryThrottleRetryIntent>({
      nowMs: deps.nowMs,
      baseBackoffMs: this.#baseBackoffMs,
      maxBackoffMs: deps.maxBackoffMs,
      jitterMs: deps.jitterMs,
      ...(store ? { store } : {}),
      normalizeIntent,
      getStatus: (intent) => intent.status === 'awaiting_outcome' ? 'checking' : intent.status,
      getNextRetryAtMs: (intent) => intent.nextRetryAtMs,
      getAttemptCount: (intent) => intent.attemptCount,
      getMaxAttempts: () => 0,
      markChecking: (intent, attemptCount) => ({
        ...intent,
        status: 'checking',
        attemptCount,
      }),
      markWaiting: (intent, input) => ({
        ...intent,
        status: 'waiting',
        nextRetryAtMs: input.nextRetryAtMs,
        lastError: input.lastError,
      }),
      markCancelled: (intent) => ({
        ...intent,
        status: 'cancelled',
        nextRetryAtMs: null,
        lastError: intent.status === 'cancelled' ? intent.lastError : null,
      }),
      markExhausted: (intent, input) => ({
        ...intent,
        status: 'exhausted',
        nextRetryAtMs: null,
        lastError: input.lastError,
      }),
      recover: async (intent, context) => {
        let runWaiter = intent.scope?.kind === 'run' ? this.#runWaiters.get(context.sessionId) : null;
        if (intent.scope?.kind === 'run' && !runWaiter) {
          const wake = await deps.wakeAttachedRunSession?.(intent.scope.runId, context.signal);
          runWaiter = this.#runWaiters.get(context.sessionId);
          if (!runWaiter) {
            // The Session publishes its Run waiter after the launch begins. The same
            // durable attempt can be retried if the broker or the new host is still starting.
            return wake === 'retry' ? { status: 'wait' } : { status: 'superseded', reason: 'run_waiter_unavailable' };
          }
        }
        if (runWaiter?.checkAccountLimit) {
          const answer = await runWaiter.checkAccountLimit();
          if (answer === 'reconnect_required') {
            return { status: 'terminal', lastError: answer, intent: { ...intent, status: 'cancelled', lastError: answer } };
          }
          if (answer === 'waiting') {
            const nowMs = this.#nowMs();
            return { status: 'wait', nextRetryAtMs: resolvePostResetQuotaCheckAtMs(intent.resetAtMs ?? nowMs, nowMs) };
          }
        }
        if (!runWaiter && intent.continuation?.recoveryKind === 'usage_limit' && deps.readUsageLimitReadiness) {
          const readiness = await deps.readUsageLimitReadiness(intent);
          if (readiness.status === 'superseded') return { status: 'superseded', reason: 'session_not_here' };
          if (readiness.status !== 'ready') {
            return { status: 'wait',
              ...(readiness.status === 'waiting' && readiness.retryAfterMs !== undefined
                ? { nextRetryAtMs: this.#nowMs() + readiness.retryAfterMs } : {}),
              lastError: readiness.status === 'unavailable' ? readiness.errorCode : null,
            };
          }
          const current = this.read(context.sessionId);
          if (current?.status !== 'checking' || current.issueFingerprint !== intent.issueFingerprint
            || current.armedAtMs !== intent.armedAtMs) return { status: 'superseded' };
        }
        const result = await (runWaiter
          ? Promise.resolve({ status: 'continued' as const })
          : deps.resume(intent, { sessionId: context.sessionId })).catch((error: unknown) => {
          if (intent.continuation?.recoveryKind !== 'capacity') throw error;
          return { status: 'retry' as const, lastError: error instanceof Error ? error.message : 'temporary_throttle_resume_failed' };
        });
        if (result.status === 'retry') {
          return { status: 'wait', lastError: result.lastError };
        }
        if (result.status === 'superseded') {
          if (intent.continuation?.recoveryKind === 'capacity') {
            return { status: 'exhausted', lastError: result.reason, wakeResult: { status: 'superseded' } };
          }
          return {
            status: 'superseded',
            reason: result.reason,
            wakeResult: { status: 'superseded' },
          };
        }
        if (result.status === 'terminal') {
          return {
            status: 'terminal',
            lastError: result.lastError,
            intent: {
              ...intent,
              status: 'cancelled',
              nextRetryAtMs: null,
              lastError: result.lastError,
            },
            wakeResult: { status: 'terminal' },
          };
        }
        const recoveryKind = intent.continuation?.recoveryKind;
        if (runWaiter || recoveryKind === 'capacity' || recoveryKind === 'temporary_throttle' || recoveryKind === 'rate_limit') {
          return { status: 'pending', intent: { ...intent, status: 'awaiting_outcome', nextRetryAtMs: null }, wakeResult: { status: 'resumed' } };
        }
        return { status: 'success', wakeResult: { status: 'resumed' } };
      },
      honorTimerNotBefore: true,
      exhaustAfterWait: false,
    });
  }

  async enable(input: EnableTemporaryThrottleRetryInput): Promise<Readonly<{
    status: string;
    nextRetryAtMs: number | null;
    attemptCount: number;
    maxAttempts: number;
  }>> {
    if (!this.#hasDurableStore) {
      return {
        status: 'unsupported',
        nextRetryAtMs: null,
        attemptCount: 0,
        maxAttempts: 0,
      };
    }
    const sessionId = normalizeString(input.sessionId);
    const serviceId = normalizeString(input.serviceId);
    const baseIssueFingerprint = normalizeString(input.issueFingerprint);
    const continuation = normalizeContinuationIntent(input.continuation ?? null);
    const issueFingerprint = buildOccurrenceFingerprint(baseIssueFingerprint, continuation);
    const nowMs = this.#nowMs();
    const retryAfterMs = normalizeNonNegativeInteger(input.retryAfterMs);
    const resetAtMs = normalizeNonNegativeInteger(input.resetAtMs);
    const followPoolAfterGeneration = input.followPoolAfterGeneration;
    const intent: ConnectedServiceTemporaryThrottleRetryIntent = {
      v: 1,
      sessionId,
      ...(input.scope?.kind === 'run' ? { scope: input.scope } : {}),
      serviceId,
      profileId: normalizeString(input.profileId) || null,
      groupId: normalizeString(input.groupId) || null,
      status: 'waiting',
      issueFingerprint,
      armedAtMs: nowMs,
      ...(followPoolAfterGeneration !== undefined ? { followPoolAfterGeneration } : {}),
      nextRetryAtMs: followPoolAfterGeneration !== undefined ? null : resolveInitialRetryAtMs({
        nowMs,
        retryAfterMs,
        resetAtMs,
        baseBackoffMs: this.#baseBackoffMs,
      }),
      retryAfterMs,
      resetAtMs,
      attemptCount: 0,
      maxAttempts: 0,
      lastError: null,
      continuation,
    };
    const persisted = await this.#scheduler.upsertMerged({
      sessionId,
      intent,
      merge: (previous, next) => {
        if (next.followPoolAfterGeneration !== undefined) {
          if (previous?.issueFingerprint === next.issueFingerprint && previous.followPoolAfterGeneration === next.followPoolAfterGeneration
            && previous.serviceId === next.serviceId && previous.groupId === next.groupId && previous.profileId === next.profileId) return previous;
          return next;
        }
        const sameAccount = previous?.serviceId === next.serviceId
          && previous.profileId === next.profileId && previous.groupId === next.groupId;
        // A new refusal after a retry increases the wait unless the provider named a time.
        const retryBackoffAtMs = sameAccount && previous.status === 'awaiting_outcome'
          && previous.issueFingerprint !== next.issueFingerprint && next.resetAtMs === null && next.retryAfterMs === null
          && (next.continuation?.recoveryKind !== 'capacity' || next.scope?.kind === 'run')
          ? this.#scheduler.resolveNextRetryAtMs(previous.attemptCount)
          : null;
        if (next.continuation?.recoveryKind !== 'capacity') {
          // A refusal on the replacement gets its own wait even for the same interrupted input.
          if (isGroupedRunQuotaWait(next) && !sameAccount) return next;
          if (previous && retryBackoffAtMs !== null) {
            return { ...next, attemptCount: previous.attemptCount,
              nextRetryAtMs: retryBackoffAtMs };
          }
          return mergeTemporaryThrottleIntent(previous, next);
        }
        const sameSelection = sameAccount && previous.continuation?.recoveryKind === 'capacity';
        // Older successful handoffs also wrote cancelled, without a failure streak.
        // Preserve their old per-occurrence semantics rather than inventing a Stop.
        const sameStreak = sameSelection && (previous.capacityFailureCount ?? 0) > 0;
        const duplicate = sameSelection && previous.issueFingerprint === next.issueFingerprint;
        if (duplicate && (previous.status === 'cancelled' || previous.status === 'exhausted' || previous.status === 'checking' || previous.status === 'awaiting_outcome')) return previous;
        const capacityFailureCount = sameStreak
          ? (previous.capacityFailureCount ?? 1) + (duplicate ? 0 : 1)
          : 1;
        const nextRetryAtMs = duplicate && previous.nextRetryAtMs !== null
          ? Math.max(previous.nextRetryAtMs, previous.armedAtMs + (next.retryAfterMs ?? 0), next.resetAtMs ?? 0)
          : (sameStreak ? retryBackoffAtMs : null) ?? next.nextRetryAtMs;
        if (duplicate && previous.nextRetryAtMs === nextRetryAtMs) return previous;
        return {
          ...next,
          ...(duplicate ? { status: previous.status, armedAtMs: previous.armedAtMs } : {}),
          capacityFailureCount,
          attemptCount: sameStreak ? previous.attemptCount : 0,
          maxAttempts: 0,
          nextRetryAtMs,
          ...(sameStreak && previous.status === 'cancelled' ? { status: 'cancelled', nextRetryAtMs: null } : {}),
        };
      },
    });
    return {
      status: persisted.status,
      nextRetryAtMs: persisted.nextRetryAtMs,
      attemptCount: persisted.attemptCount,
      maxAttempts: persisted.maxAttempts,
    };
  }

  read(sessionId: string): ConnectedServiceTemporaryThrottleRetryIntent | null {
    return this.#scheduler.read(sessionId);
  }

  async wakeMatchingQuotaRecoveries(input: Readonly<{
    store: ProviderAccountUsageStore;
    fetchedAtMs: number;
    matches(intent: ConnectedServiceTemporaryThrottleRetryIntent, context: RunQuotaWake): Promise<QuotaRecoveryWakeMatch>;
  }>): Promise<void> {
    const eligible = (intent: ConnectedServiceTemporaryThrottleRetryIntent | null): intent is ConnectedServiceTemporaryThrottleRetryIntent =>
      isRestorableRunWait(intent) && intent.followPoolAfterGeneration === undefined
      && intent.continuation?.recoveryKind === 'usage_limit' && intent.armedAtMs <= input.fetchedAtMs;
    const wakes = [];
    for (const [sessionId, waiter] of this.#runWaiters) {
      const context = waiter.quotaWake;
      if (!context || context.store !== input.store || waiter.signal.aborted || !context.isCurrent()) continue;
      const intent = this.#scheduler.read(sessionId, { schedule: false });
      if (!eligible(intent)) continue;
      wakes.push((async () => {
        const match = await input.matches(intent, context);
        if (!match) return;
        await this.#scheduler.wake({
          sessionId, reason: 'quota_observed',
          expectedCurrent: current => this.#runWaiters.get(sessionId) === waiter && !waiter.signal.aborted && context.isCurrent()
            && eligible(current) && current.armedAtMs === intent.armedAtMs && current.issueFingerprint === intent.issueFingerprint,
          ...(typeof match === 'function' ? { admit: match } : {}),
        });
      })());
    }
    await Promise.all(wakes);
  }

  /** A change notice prompts one authoritative read per named pool for the Account's parked Runs. */
  async wakeMatchingPoolRecoveries(input: Readonly<{
    store: ProviderAccountUsageStore;
    serviceId?: ConnectedAccountServiceKey;
    groupId?: string;
    attached?: Readonly<{
      readGroup: RunQuotaWake['readGroup'];
      ownsRun(runId: string): Promise<boolean>;
    }>;
  }>): Promise<void> {
    const groups = new Map<string, Promise<QualifiedConnectedAccountGroupV4 | null>>();
    const matchesPool = (intent: ConnectedServiceTemporaryThrottleRetryIntent | null): intent is GroupedRunQuotaWait =>
      isGroupedRunQuotaWait(intent) && (!input.serviceId || input.serviceId === intent.serviceId)
        && (!input.groupId || input.groupId === intent.groupId);
    const waiters = [...this.#runWaiters].filter(([, waiter]) => waiter.quotaWake?.store === input.store && !waiter.signal.aborted);
    const attached = input.attached;
    const unhostedKeys = attached ? this.#scheduler.knownKeysMatching((intent, key) =>
      matchesPool(intent) && !this.#runWaiters.has(key)) : [];
    const read = this.#scheduler.readSnapshot([...waiters.map(([sessionId]) => sessionId), ...unhostedKeys], { schedule: false });
    await Promise.all([
      ...waiters.flatMap(([sessionId, waiter]) => {
        const intent = read(sessionId);
        return matchesPool(intent) ? [this.#wakeRunAfterPoolReplacement(sessionId, waiter, intent, groups)] : [];
      }),
      ...unhostedKeys.map(async sessionId => {
        const intent = read(sessionId);
        if (!attached || !matchesPool(intent) || !await attached.ownsRun(intent.scope.runId)
          || !await this.#hasPoolReplacement(intent, attached.readGroup, groups)) return;
        const waiter = this.#runWaiters.get(sessionId);
        if (waiter) {
          if (waiter.quotaWake?.store === input.store) await this.#wakeRunAfterPoolReplacement(sessionId, waiter, intent, groups);
          return;
        }
        // Reopen the parent through the existing durable wake. The Session restores the refused input.
        await this.#scheduler.wake({
          sessionId, reason: 'pool_replacement', expectedCurrent: current => this.#isSamePoolWait(current, intent),
        });
      }),
    ]);
  }

  async #wakeRunAfterPoolReplacement(
    sessionId: string,
    waiter: RunRecoveryWaiter,
    intent: ConnectedServiceTemporaryThrottleRetryIntent,
    groups = new Map<string, Promise<QualifiedConnectedAccountGroupV4 | null>>(),
  ): Promise<void> {
    const context = waiter.quotaWake;
    const isCurrent = () => this.#runWaiters.get(sessionId) === waiter && !waiter.signal.aborted && context?.isCurrent();
    if (!context || !isCurrent() || !isGroupedRunQuotaWait(intent)
      || !await this.#hasPoolReplacement(intent, context.readGroup, groups)) return;
    // Release the retained input through the same durable outcome as a timed wait.
    await this.#scheduler.transact({ sessionId, transaction: current => {
      if (!isCurrent() || !this.#isSamePoolWait(current, intent)) return { intent: current, result: undefined };
      return { intent: { ...current, status: 'awaiting_outcome', nextRetryAtMs: null }, result: undefined };
    } });
  }

  #isSamePoolWait(
    current: ConnectedServiceTemporaryThrottleRetryIntent | null,
    observed: ConnectedServiceTemporaryThrottleRetryIntent,
  ): current is ConnectedServiceTemporaryThrottleRetryIntent {
    return isGroupedRunQuotaWait(current) && current.issueFingerprint === observed.issueFingerprint
      && current.armedAtMs === observed.armedAtMs && current.followPoolAfterGeneration === observed.followPoolAfterGeneration
      && current.serviceId === observed.serviceId && current.groupId === observed.groupId && current.profileId === observed.profileId;
  }

  async #hasPoolReplacement(
    intent: GroupedRunQuotaWait,
    readGroup: RunQuotaWake['readGroup'],
    groups: Map<string, Promise<QualifiedConnectedAccountGroupV4 | null>>,
  ): Promise<boolean> {
    const { followPoolAfterGeneration, serviceId, groupId, profileId } = intent;
    const poolKey = `${serviceId}\0${groupId}`;
    const read = groups.get(poolKey) ?? readGroup({ serviceId, groupId });
    groups.set(poolKey, read);
    const group = await read;
    if (!group || (followPoolAfterGeneration !== undefined && group.generation <= followPoolAfterGeneration)) return false;
    const activeShared = group.activeTeamCredentialMemberKey ? readActiveSharedPoolMemberV4(group) : undefined;
    const activeProfileId = activeShared
      ? projectQualifiedConnectedAccountGroupSelectorMembersV4(group.members).find(({ member }) => member === activeShared)?.profileId
      : group.activeConnectedAccountId;
    return Boolean(activeProfileId && activeProfileId !== profileId);
  }

  async finishRun(runId: string, options?: Readonly<{ preserveWaiting?: boolean }>): Promise<void> {
    const sessionId = connectedServiceRecoveryScopeKey({ kind: 'run', runId });
    this.#runWaiters.get(sessionId)?.settle({ status: 'cancelled' });
    await this.#scheduler.transact({
      sessionId,
      transaction: current => ({
        intent: options?.preserveWaiting && isRestorableRunWait(current) ? current : null,
        result: undefined,
      }),
    });
  }

  async restoreRunWait(input: Readonly<{
    runId: string;
    signal: AbortSignal;
    retainedDetachedInput?: boolean;
    quotaWake?: RunQuotaWake;
    checkAccountLimit?: (intent: ConnectedServiceTemporaryThrottleRetryIntent) => Promise<ConnectedServiceAccountLimitAnswer>;
  }>): Promise<RestoredRunWaitResult> {
    const scope = { kind: 'run' as const, runId: input.runId };
    const intent = this.#scheduler.read(connectedServiceRecoveryScopeKey(scope), { schedule: false });
    if (input.signal.aborted) return { status: 'cancelled' };
    if (!isRestorableRunWait(intent, input.retainedDetachedInput) || !intent.continuation) return { status: 'unavailable' };
    if (intent.status === 'awaiting_outcome') {
      return { status: 'resumed', input: buildContinuationResumePrompt(intent.continuation) };
    }
    const result = await this.waitForRecovery({ scope, restore: true, quotaWake: input.quotaWake,
      ...(input.checkAccountLimit && intent.groupId === null && intent.profileId && intent.continuation.recoveryKind === 'usage_limit'
        ? { checkAccountLimit: () => input.checkAccountLimit!(intent) } : {}),
    }, input.signal);
    return result.status === 'resumed'
      ? { status: 'resumed', input: buildContinuationResumePrompt(intent.continuation) }
      : result.status === 'cancelled' ? result : { status: 'unavailable' };
  }

  async waitForRecovery(input: Readonly<{
    scope: Extract<ConnectedServiceRecoveryScope, { kind: 'run' }>;
    checkAccountLimit?: RunRecoveryWaiter['checkAccountLimit'];
    quotaWake?: RunQuotaWake;
  }> & (Omit<EnableTemporaryThrottleRetryInput, 'sessionId' | 'scope'> | Readonly<{ restore: true }>),
  signal: AbortSignal, onRecoveryWaiting?: (recovery: SessionUsageLimitRecoveryV1) => void): Promise<RunWaitResult> {
    if (signal.aborted) return { status: 'cancelled' };
    const sessionId = connectedServiceRecoveryScopeKey(input.scope);
    if (this.#runWaiters.has(sessionId)) return { status: 'unavailable' };
    const { promise: completed, resolve: settle } = Promise.withResolvers<RunWaitResult>();
    const waiter: RunRecoveryWaiter = {
      settle,
      checkAccountLimit: input.checkAccountLimit,
      quotaWake: input.quotaWake,
      signal,
      onWaiting: (intent) => {
        if (!onRecoveryWaiting || signal.aborted || (intent.nextRetryAtMs === null && intent.followPoolAfterGeneration === undefined)) return;
        const metadata = projectTemporaryThrottleRecoveryMetadata({}, intent, null);
        const recovery = metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY] as SessionUsageLimitRecoveryV1 | undefined;
        if (recovery) onRecoveryWaiting(recovery);
      },
    };
    this.#runWaiters.set(sessionId, waiter);
    let armed: ConnectedServiceTemporaryThrottleRetryIntent | null = null;
    const cancel = () => {
      settle({ status: 'cancelled' });
      if (armed && !('restore' in input) && !this.deps.shutdownSignal?.aborted) {
        void this.cancel({ sessionId, issueFingerprint: armed.issueFingerprint, armedAtMs: armed.armedAtMs });
      }
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if ('restore' in input) {
        const intent = this.#scheduler.read(sessionId, { schedule: false });
        if (!isRestorableRunWait(intent)) return { status: 'unavailable' };
        armed = intent;
        this.#scheduler.hydrate({ schedule: restored => restored.sessionId === sessionId });
        waiter.onWaiting(intent);
      } else {
        const enabled = await this.enable({ ...input, sessionId });
        armed = this.read(sessionId);
        if (enabled.status === 'unsupported' || enabled.status === 'cancelled' || enabled.status === 'exhausted') settle({ status: 'unavailable' });
        else if (armed?.followPoolAfterGeneration !== undefined && enabled.status === 'awaiting_outcome') settle({ status: 'resumed' });
      }
      if (signal.aborted) cancel();
      else if (armed) {
        // Catch a commit that preceded the durable park or arrived while the daemon was down.
        void this.#wakeRunAfterPoolReplacement(sessionId, waiter, armed).catch(() =>
          logger.warn('[DAEMON RUN] Could not check the current pool for a waiting Run'));
      }
      return await completed;
    } finally {
      signal.removeEventListener('abort', cancel);
      if (this.#runWaiters.get(sessionId) === waiter) this.#runWaiters.delete(sessionId);
    }
  }

  hydrate(options: Readonly<{ schedule?: boolean }> = {}): ReadonlyArray<ConnectedServiceTemporaryThrottleRetryIntent> {
    return this.#scheduler.hydrate(options);
  }

  scheduleAttachedRunWaits(runIds: ReadonlySet<string>): void {
    this.#scheduler.hydrate({ schedule: intent => isRestorableRunWait(intent) && intent.scope?.kind === 'run'
      && intent.continuation?.recoveryKind === 'usage_limit' && runIds.has(intent.scope.runId) });
  }

  /** After a daemon restart, restore Session limit waits and make interrupted temporary retries manual. */
  async resumeUsageLimitWaits(): Promise<void> {
    const restored = this.#scheduler.hydrate({
      schedule: (intent) => intent.continuation?.recoveryKind === 'usage_limit' && !intent.scope,
    });
    await Promise.all(restored
      .filter(intent => !intent.scope && isTemporaryProviderRetry(intent) && (intent.status === 'waiting' || intent.status === 'checking'))
      .map(intent => this.#scheduler.cancel({
        sessionId: intent.sessionId,
        matches: current => current.issueFingerprint === intent.issueFingerprint
          && current.armedAtMs === intent.armedAtMs
          && current.status === intent.status,
      })));
  }

  async wake(input: Readonly<{ sessionId: string; reason: 'timer' | 'manual' }>): Promise<Readonly<{ status: string }>> {
    let intent = this.#scheduler.read(input.sessionId, { schedule: false });
    if (input.reason === 'manual' && intent && isTemporaryProviderRetry(intent)) {
      intent = await this.#scheduler.transact({ sessionId: input.sessionId, transaction: (current) => {
        if (!current || !isTemporaryProviderRetry(current) || (current.status !== 'cancelled' && current.status !== 'exhausted')) {
          return { intent: current, result: current };
        }
        const providerNotBeforeMs = providerRetryFloorMs(current);
        const armedAtMs = Math.max(this.#nowMs(), current.armedAtMs + 1);
        const rearmed = {
          ...current,
          status: 'waiting' as const,
          armedAtMs,
          retryAfterMs: providerNotBeforeMs > armedAtMs ? providerNotBeforeMs - armedAtMs : null,
          nextRetryAtMs: Math.max(this.#nowMs(), providerNotBeforeMs),
        };
        return { intent: rearmed, result: rearmed };
      } });
    }
    if (intent?.status === 'awaiting_outcome') return { status: 'awaiting_outcome' };
    if (intent?.status === 'waiting' && intent.followPoolAfterGeneration !== undefined) return { status: 'waiting' };
    if (intent?.status === 'waiting' && isTemporaryProviderRetry(intent) && this.#nowMs() < providerRetryFloorMs(intent)) {
      return { status: 'waiting' };
    }
    return this.#scheduler.wake(input);
  }

  async recordTurnLifecycle(input: Readonly<{
    sessionId: string;
    observedAtMs: number;
    event: 'prompt_or_steer' | 'task_started' | 'assistant_message_end' | 'turn_cancelled';
    terminalStatus?: 'completed' | 'failed';
  }>): Promise<void> {
    if (input.event !== 'assistant_message_end' || input.terminalStatus !== 'completed') return;
    await this.#scheduler.transact({ sessionId: input.sessionId, transaction: (current) => {
      const recoveryKind = current?.continuation?.recoveryKind;
      const ended = current && (current.scope || recoveryKind === 'capacity' || recoveryKind === 'temporary_throttle' || recoveryKind === 'rate_limit' || recoveryKind === 'usage_limit') && input.observedAtMs >= current.armedAtMs;
      return { intent: ended ? null : current, result: undefined };
    } });
  }

  async cancelWaiting(input: Parameters<CancelTemporaryThrottleRecovery>[0]): ReturnType<CancelTemporaryThrottleRecovery> {
    let rejection: 'issue_mismatch' | 'inactive' = 'inactive';
    const cancelled = await this.#scheduler.cancel({
      sessionId: input.sessionId,
      matches: (intent) => {
        if (input.issueFingerprint !== undefined
          && (projectTemporaryThrottleRecoveryFingerprint(intent.issueFingerprint) !== input.issueFingerprint
            || intent.armedAtMs !== input.armedAtMs)) {
          rejection = 'issue_mismatch';
          return false;
        }
        return intent.status === 'waiting';
      },
    });
    return cancelled ? 'cancelled' : rejection;
  }

  cancel(input: Readonly<{ sessionId: string; issueFingerprint?: string; armedAtMs?: number }>): Promise<ConnectedServiceTemporaryThrottleRetryIntent | null> {
    return this.#scheduler.cancel({
      sessionId: input.sessionId,
      matches: (intent) => (input.issueFingerprint === undefined || intent.issueFingerprint === input.issueFingerprint)
        && (input.armedAtMs === undefined || intent.armedAtMs === input.armedAtMs),
    });
  }

  dispose(): void {
    for (const waiter of this.#runWaiters.values()) waiter.settle({ status: 'cancelled' });
    this.#runWaiters.clear();
    this.#scheduler.dispose();
  }
}
