import { readSessionModelSelectionV2FromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import type { UsageLimitRecoveryAdmissionV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import {
  isSessionUsageLimitRecoveryForIssue, readSessionUsageLimitWaitFromMetadata,
  SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY, SessionUsageLimitRecoveryV1Schema,
  type SessionUsageLimitRecoveryV1,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { Metadata } from '@/api/types';
import type { SessionOwnerRuntimeFacts } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import type { StoredCredentials } from '@/persistence';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import type { SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import type { SessionRuntimeControls } from '@/rpc/handlers/sessionControls';
import { resolveUsageLimitRecoveryEnabled } from '@/features/usageLimitRecoveryFeatureGate';
import { UsageLimitRecoveryScheduler } from '@/daemon/connectedServices/usageLimitRecovery/UsageLimitRecoveryScheduler';
import { resolveInactiveUsageLimitRecoverySchedulerResult } from '@/daemon/connectedServices/usageLimitRecovery/resolveInactiveUsageLimitRecoverySchedulerResult';
import { continueSessionAfterUsageLimitReset } from '@/daemon/connectedServices/continuation/continueSessionAfterUsageLimitReset';
import { resolveRoutedUsageLimitRecoveryResumePromptMode } from './resolveRoutedUsageLimitRecoveryResumePromptMode';
import type { CliActionMachineAdmissionTransport } from '@/session/actions/createCliActionExecutorFromCredentials';
import { logger } from '@/ui/logger';
import { routeSessionUsageLimitRecoveryCheckNow } from './sessionUsageLimitRecoveryControlRouter';
import { buildRecoveryIntentFromUsageLimitIssue, shouldAutomaticallyWaitForUsageLimit } from './buildUsageLimitRecoveryIntent';
import { readLatestUsageLimitFailureIssue, readUsageLimitWaitIssueMismatch } from './readLatestUsageLimitFailureIssue';
import { readRuntimeAuthUsageLimitRecoveryAttemptId } from './runtimeAuthUsageLimitRecoveryControl';
import { hasSameUsageLimitRecoveryIdentity, isPendingUsageLimitRecoveryStatus, mergeUsageLimitRecoveryExplicitRearm } from './mergeUsageLimitRecoveryIntent';
import { mergeUsageLimitRecoveryFieldIntoMetadata } from './mergeUsageLimitRecoveryFieldIntoMetadata';

const storedUsageLimitRecoverySchema = createStoredReadSchema(SessionUsageLimitRecoveryV1Schema);

type RuntimeControls = Required<Pick<SessionRuntimeControls,
  'enableUsageLimitWaitResume' | 'cancelUsageLimitWaitResume' | 'checkUsageLimitRecoveryNow'>>;

/** The live Session owns ordinary quota waits; inactive recovery uses the same router and Pending continuation. */
export function createSessionUsageLimitRecoveryRuntime(deps: Readonly<{
  sessionId: string;
  getMetadata: () => Metadata | null;
  updateMetadata: (update: (metadata: Metadata) => Metadata) => Promise<void>;
  /** Current owner credentials and storage envelopes come from the bound Session transport owner. */
  readContext: () => Promise<(Readonly<{
    credentials: StoredCredentials;
    rawSession: RawSessionRecord;
    metadata: Record<string, unknown>;
  }> & SessionStoredContentCryptoContext) | null>;
  currentMachineId: string | null;
  machineAdmissionTransport?: CliActionMachineAdmissionTransport;
  runRequest: <T>(operation: () => Promise<T>) => Promise<T>;
  isFeatureEnabled?: () => Promise<boolean>;
  /** A runner that holds only the Session key can't save a wait: its daemon keeps it and answers for it. */
  daemonOwner?: Readonly<{
    keepsWait: () => boolean;
    publish: (fact: NonNullable<SessionOwnerRuntimeFacts['usageLimitRecovery']>) => Promise<void>;
  }>;
  readNativeReadiness?: RuntimeControls['checkUsageLimitRecoveryNow'];
  getAccountSettings: () => AccountSettings | null;
  nowMs?: () => number;
}>) {
  const nowMs = deps.nowMs ?? Date.now;
  let disposed = false;
  let acceptedFailure: SessionRuntimeIssueV1 | null = null;
  // A reopened runner can inherit a wait. After that, a quota failure can arm another one.
  let daemonMayKeepWait: boolean | undefined;
  const daemonOwned = { ok: false, errorCode: 'unsupported_session_runtime_method' } as const;
  const read = (): SessionUsageLimitRecoveryV1 | null => {
    const parsed = storedUsageLimitRecoverySchema.safeParse(deps.getMetadata()?.[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]);
    return parsed.success ? parsed.data : null;
  };
  /** Once the daemon's attempt keeps the wait, a timer this Session set earlier has nothing left to settle. */
  const readOwn = (): SessionUsageLimitRecoveryV1 | null => {
    const intent = read();
    return intent?.runtimeAuthRecoveryAttemptId ? null : intent;
  };
  const persist = async (intent: SessionUsageLimitRecoveryV1, expectedCurrent?: SessionUsageLimitRecoveryV1 | null) => {
    await deps.updateMetadata((metadata) => {
      return mergeUsageLimitRecoveryFieldIntoMetadata({ latestMetadata: metadata,
        ...(expectedCurrent === undefined ? {} : { baseMetadata: { [SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]: expectedCurrent } }),
        candidateMetadata: { [SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]: intent } }) as Metadata;
    });
  };
  const scheduler = new UsageLimitRecoveryScheduler({ nowMs,
    store: {
      read: readOwn,
      readAuthoritative: readOwn,
      write: async (_sessionId, intent, expectedCurrent) => await persist(intent, expectedCurrent),
    },
    recover: async (intent, { reason }) => {
      if (disposed) return { status: 'superseded' };
      const context = await readContext();
      if (!context) {
        return reason === 'explicit_retry'
          ? { status: 'superseded', lastProbeError: 'usage_limit_recovery_session_unavailable' }
          : { status: 'wait', nextCheckAtMs: null, lastProbeError: 'usage_limit_recovery_session_unavailable' };
      }
      const latest = readLatestUsageLimitFailureIssue(context.rawSession);
      const current = readOwn();
      if (!current || !isPendingUsageLimitRecoveryStatus(current.status) || !hasSameUsageLimitRecoveryIdentity(current, intent)) return { status: 'superseded' };
      if (!latest || !isSessionUsageLimitRecoveryForIssue(latest, intent)) {
        const awaitingAcceptedFailure = acceptedFailure && isSessionUsageLimitRecoveryForIssue(acceptedFailure, intent)
          && (latest?.occurredAt ?? 0) < acceptedFailure.occurredAt
          && (context.rawSession.latestTurnStatusObservedAt ?? 0) < acceptedFailure.occurredAt;
        return awaitingAcceptedFailure ? { status: 'wait', nextCheckAtMs: null,
          lastProbeError: 'usage_limit_recovery_terminal_mutation_pending' } : { status: 'superseded' };
      }
      if (reason === 'explicit_retry') {
        try {
          const result = await deps.runRequest(() => continueInterruptedTurn(context, intent, 'explicit_retry'));
          if (result.status === 'continued') return { status: 'resumed' };
        } catch (error) {
          return { status: 'superseded',
            lastProbeError: readRpcErrorCode(error) ?? 'session_usage_limit_recovery_resume_failed' };
        }
        return { status: 'superseded', lastProbeError: 'session_usage_limit_recovery_resume_failed' };
      }
      const result = await runRoutedCheck(context, intent);
      return resolveInactiveUsageLimitRecoverySchedulerResult({ result });
    },
  });

  async function readContext() {
    const context = await deps.readContext();
    if (!context) return null;
    return { ...context, token: context.credentials.token, sessionId: deps.sessionId,
      currentMachineId: deps.currentMachineId };
  }

  async function continueInterruptedTurn(
    context: NonNullable<Awaited<ReturnType<typeof readContext>>>,
    intent: SessionUsageLimitRecoveryV1,
    readiness?: 'provider_ready' | 'explicit_retry',
  ) {
    return await continueSessionAfterUsageLimitReset({ credentials: context.credentials,
      sessionId: deps.sessionId, rawSession: context.rawSession, metadata: context.metadata, recovery: intent, readiness,
      ...(readiness === 'explicit_retry' && intent.resumePromptMode === 'off' ? { requestedResumePromptMode: 'standard' } : {}),
      ...(deps.machineAdmissionTransport ? { machineAdmissionTransport: deps.machineAdmissionTransport } : {}),
      nowMs: nowMs(), customResumePrompt: deps.getAccountSettings()?.usageLimitRecoverySettingsV1?.customResumePrompt,
      pendingQueueDeliveryTiming: deps.getAccountSettings()?.sessionPendingQueueDeliveryTiming,
      isCurrent: () => {
        const fresh = readOwn();
        return !disposed && Boolean(fresh && fresh.status !== 'cancelled' && fresh.status !== 'exhausted'
          && hasSameUsageLimitRecoveryIdentity(fresh, intent));
      },
    });
  }

  async function runRoutedCheck(context: NonNullable<Awaited<ReturnType<typeof readContext>>>, intent: SessionUsageLimitRecoveryV1) {
    return await deps.runRequest(async () => await routeSessionUsageLimitRecoveryCheckNow({ ...context,
      request: { sessionId: deps.sessionId },
      readCurrentUsageLimitRecovery: () => read(),
      callLiveSessionRpc: async () => deps.readNativeReadiness
        ? await deps.readNativeReadiness({ sessionId: deps.sessionId })
        : { ok: false, errorCode: 'unsupported_session_runtime_method' },
      // This attached Session owns its native probe. It must not launch an
      // inactive provider client when the active runtime has no such control.
      ...(context.rawSession.active ? { resolveAdapter: async () => null } : {}),
      resumeInactiveSessionWhenReady: async ({ rawSession, metadata, readiness }) => {
        // This Session runs, so its queue goes on by itself once the wait ends.
        if (intent.resumePromptMode === 'off') return false;
        const parsed = storedUsageLimitRecoverySchema.safeParse(metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]);
        if (!parsed.success) return false;
        return await continueInterruptedTurn({ ...context, rawSession, metadata }, parsed.data, readiness);
      },
    }));
  }

  async function enable(
    request: Parameters<RuntimeControls['enableUsageLimitWaitResume']>[0],
    source: 'enable' | 'check_now' = 'enable',
  ) {
    return await deps.runRequest(async () => {
      if (disposed || request.sessionId !== deps.sessionId) return { ok: false, errorCode: 'invalid_input' };
      if (deps.daemonOwner?.keepsWait()) return daemonOwned;
      const context = await readContext();
      if (!context) return { ok: false, errorCode: 'usage_limit_recovery_session_unavailable' };
      const currentIssue = readLatestUsageLimitFailureIssue(context.rawSession);
      if (!currentIssue) return { ok: false, errorCode: 'usage_limit_issue_unavailable' };
      if (readRuntimeAuthUsageLimitRecoveryAttemptId(context.metadata, currentIssue)) return daemonOwned;
      const mismatch = readUsageLimitWaitIssueMismatch(currentIssue, request.issueFingerprint);
      if (mismatch) return mismatch;
      const existing = read();
      const resumePromptMode = await resolveRoutedUsageLimitRecoveryResumePromptMode({ explicit: request.resumePromptMode,
        existingIntent: existing, accountSettings: deps.getAccountSettings() });
      const intent = buildRecoveryIntentFromUsageLimitIssue({ issue: currentIssue,
        connectedServices: context.metadata.connectedServices, resumePromptMode,
        ...(request.issueFingerprint ? { issueFingerprint: request.issueFingerprint } : {}) });
      if (!intent) return { ok: false, errorCode: 'usage_limit_issue_unavailable' };
      // The App's Resume now addresses the failed turn and supplies the continuation mode.
      const explicitRetry = source === 'enable' && request.issueFingerprint && request.resumePromptMode
        && intent.nextCheckAtMs === null && context.rawSession.active && intent.selectedAuth.kind === 'native'
        && readSessionModelSelectionV2FromMetadata(context.metadata)?.ref.source !== 'team_resource';
      return await arm(intent, explicitRetry ? 'explicit_retry'
        : source === 'enable' && intent.nextCheckAtMs === null ? 'check_now' : undefined);
    });
  }

  async function arm(intent: SessionUsageLimitRecoveryV1, reason?: 'check_now' | 'explicit_retry') {
    const current = read();
    const armed = mergeUsageLimitRecoveryExplicitRearm(current, { ...intent, armedAtMs: nowMs() });
    // The scheduler already owns the running attempt. A second press shares its wake.
    if (reason !== 'explicit_retry' || current?.status !== 'checking' || !hasSameUsageLimitRecoveryIdentity(current, armed)) {
      await scheduler.upsertScheduled({ sessionId: deps.sessionId, intent: armed });
    }
    if (reason) {
      const wake = await scheduler.wake({ sessionId: deps.sessionId, reason });
      if (reason === 'explicit_retry' && wake.errorCode) return { ok: false, errorCode: wake.errorCode };
    }
    const recovery = read() ?? armed;
    return { ok: true, status: isPendingUsageLimitRecoveryStatus(recovery.status) ? 'waiting'
      : recovery.status === 'paused' ? 'ready' : recovery.status, recovery };
  }

  const controls: RuntimeControls = {
    enableUsageLimitWaitResume: enable,
    cancelUsageLimitWaitResume: async (request) => {
      if (request.sessionId !== deps.sessionId) return { ok: false, errorCode: 'invalid_input' };
      if (deps.daemonOwner?.keepsWait()) return daemonOwned;
      if (request.issueFingerprint === undefined) {
        const intent = await scheduler.cancel({ ...request, keepPendingQueue: true });
        return intent ? { ok: true, status: 'cancelled', recovery: intent }
          : { ok: false, status: 'inactive', errorCode: 'session_usage_limit_recovery_control_inactive' };
      }
      if (request.runtimeAuthRecoveryAttemptId) return daemonOwned;
      const cancelled = await scheduler.cancelExact({ ...request, keepPendingQueue: true });
      return cancelled.status === 'cancelled' ? { ok: true, status: 'cancelled', recovery: cancelled.intent }
        : { ok: false, errorCode: 'usage_limit_recovery_attempt_superseded' };
    },
    checkUsageLimitRecoveryNow: async (request) => {
      if (request.sessionId !== deps.sessionId) return { ok: false, errorCode: 'invalid_input' };
      if (deps.daemonOwner?.keepsWait()) return daemonOwned;
      let current = read();
      if (current?.status === 'cancelled') return { ok: true, status: 'cancelled' };
      if (current?.status === 'exhausted') return { ok: true, status: 'exhausted' };
      if (!current || current.status === 'paused') {
        const enabled = await enable(request, 'check_now');
        if (!enabled.ok) return enabled;
        current = read();
      }
      if (current && request.resumePromptMode && current.resumePromptMode !== request.resumePromptMode) {
        await persist({ ...current, resumePromptMode: request.resumePromptMode }, current);
      }
      return { ok: true, ...await scheduler.checkNow({ sessionId: deps.sessionId }) };
    },
  };

  return {
    controls,
    restore: async () => {
      if (deps.daemonOwner?.keepsWait()) return;
      const intent = readOwn();
      if (!intent || !isPendingUsageLimitRecoveryStatus(intent.status)) return;
      if (disposed) return;
      await scheduler.upsertScheduled({ sessionId: deps.sessionId, intent });
      if (intent.nextCheckAtMs === null) await scheduler.checkNow({ sessionId: deps.sessionId });
    },
    observeFailure: async (issue: SessionRuntimeIssueV1, preference?: UsageLimitRecoveryAdmissionV1) => {
      acceptedFailure = issue.source === 'usage_limit' ? issue : null;
      if (acceptedFailure) daemonMayKeepWait = true;
      if (disposed) return;
      const daemonOwner = deps.daemonOwner?.keepsWait() ? deps.daemonOwner : null;
      const existing = daemonOwner ? null : read();
      if (existing && isSessionUsageLimitRecoveryForIssue(issue, existing)) {
        if (!existing.runtimeAuthRecoveryAttemptId && isPendingUsageLimitRecoveryStatus(existing.status)) {
          await scheduler.upsertScheduled({ sessionId: deps.sessionId, intent: existing });
          if (existing.nextCheckAtMs === null || existing.nextCheckAtMs <= nowMs()) {
            await scheduler.checkNow({ sessionId: deps.sessionId });
          }
        }
        return;
      }
      if (!shouldAutomaticallyWaitForUsageLimit(issue, deps.getAccountSettings()?.usageLimitRecoverySettingsV1, preference)) return;
      if (!await (deps.isFeatureEnabled ?? resolveUsageLimitRecoveryEnabled)() || disposed || acceptedFailure !== issue) return;
      const resumePromptMode = await resolveRoutedUsageLimitRecoveryResumePromptMode({ existingIntent: existing,
        accountSettings: deps.getAccountSettings() });
      const intent = buildRecoveryIntentFromUsageLimitIssue({ issue, resumePromptMode,
        connectedServices: deps.getMetadata()?.connectedServices });
      if (!intent) return;
      if (!daemonOwner) await arm(intent, intent.nextCheckAtMs === null ? 'check_now' : undefined);
      // A connected account's limit already reaches its own recovery in the daemon.
      else if (intent.selectedAuth.kind === 'native') await daemonOwner.publish({ kind: 'set', value: intent });
    },
    /** `published` settles once Home knows the turn, which the daemon checks before it ends the wait. */
    observeSupersession: async (turn: Readonly<{ turnId: string; observedAt: number }>, published?: Promise<void>) => {
      acceptedFailure = null;
      if (deps.daemonOwner?.keepsWait()) {
        if (disposed) return;
        daemonMayKeepWait ??= readSessionUsageLimitWaitFromMetadata(deps.getMetadata()) !== null;
        if (!daemonMayKeepWait) return;
        // Begin can settle a native wait. A connected account still needs the terminal turn.
        if (!published) daemonMayKeepWait = false;
        try {
          await published;
          if (!disposed) await deps.daemonOwner.publish({ kind: 'supersede', turnId: turn.turnId, observedAt: turn.observedAt });
        } catch (error) {
          if (!published) daemonMayKeepWait = true;
          throw error;
        }
        return;
      }
      const intent = readOwn();
      if (intent) await scheduler.cancelExact({ sessionId: deps.sessionId,
        issueFingerprint: intent.issueFingerprint, armedAtMs: intent.armedAtMs });
    },
    dispose: () => { disposed = true; scheduler.dispose(); },
    reportError: (error: unknown) => logger.warn('[usage-limit-recovery] Session recovery could not progress', {
      sessionId: deps.sessionId, errorType: error instanceof Error ? error.name : 'unknown' }),
  };
}
