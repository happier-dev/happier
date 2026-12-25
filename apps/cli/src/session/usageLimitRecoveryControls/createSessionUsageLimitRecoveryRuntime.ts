import { accountSettingsParse, type AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import {
  isSessionUsageLimitRecoveryForIssue, SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY, SessionUsageLimitRecoveryV1Schema,
  type SessionUsageLimitRecoveryV1,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { AccountSettingMutationV1Schema } from '@happier-dev/protocol/account/settings/accountSettingMutationV1';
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
import { isAccountSettingsMutationSuccess, updateAccountSettingsV2WithRetry } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import type { CliActionMachineAdmissionTransport } from '@/session/actions/createCliActionExecutorFromCredentials';
import { logger } from '@/ui/logger';
import { routeSessionUsageLimitRecoveryCheckNow } from './sessionUsageLimitRecoveryControlRouter';
import { buildRecoveryIntentFromLatestUsageLimitIssue, buildRecoveryIntentFromUsageLimitIssue } from './buildUsageLimitRecoveryIntent';
import { readLatestUsageLimitFailureIssue } from './readLatestUsageLimitFailureIssue';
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
  // The daemon-kept wait isn't readable here. Only a start or a failed turn can leave one, so ordinary turns report nothing.
  let daemonMayKeepWait = true;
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
    recover: async (intent) => {
      if (disposed) return { status: 'superseded' };
      const context = await readContext();
      if (!context) return { status: 'wait', nextCheckAtMs: null,
        lastProbeError: 'usage_limit_recovery_session_unavailable' };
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

  async function runRoutedCheck(context: NonNullable<Awaited<ReturnType<typeof readContext>>>, intent: SessionUsageLimitRecoveryV1) {
      return await deps.runRequest(async () => {
      return await routeSessionUsageLimitRecoveryCheckNow({ ...context,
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
          const continued = await continueSessionAfterUsageLimitReset({ credentials: context.credentials,
            sessionId: deps.sessionId, rawSession, metadata, recovery: parsed.data, readiness,
            ...(deps.machineAdmissionTransport ? { machineAdmissionTransport: deps.machineAdmissionTransport } : {}),
            nowMs: nowMs(), customResumePrompt: deps.getAccountSettings()?.usageLimitRecoverySettingsV1?.customResumePrompt,
            pendingQueueDeliveryTiming: deps.getAccountSettings()?.sessionPendingQueueDeliveryTiming,
            isCurrent: () => {
              const fresh = readOwn();
              return !disposed && Boolean(fresh && fresh.status !== 'cancelled' && fresh.status !== 'exhausted'
                && hasSameUsageLimitRecoveryIdentity(fresh, intent));
            },
          });
          return continued;
        },
      });
      });
  }

  async function enable(request: Parameters<RuntimeControls['enableUsageLimitWaitResume']>[0], probeUnknownTiming = true) {
    return await deps.runRequest(async () => {
    if (disposed || request.sessionId !== deps.sessionId) return { ok: false, errorCode: 'invalid_input' };
    if (deps.daemonOwner?.keepsWait()) return daemonOwned;
    const context = await readContext();
    if (!context) return { ok: false, errorCode: 'usage_limit_recovery_session_unavailable' };
    const existing = read();
    if (existing?.runtimeAuthRecoveryAttemptId) return { ok: false, errorCode: 'unsupported_session_runtime_method' };
    const resumePromptMode = await resolveRoutedUsageLimitRecoveryResumePromptMode({ explicit: request.resumePromptMode,
      existingIntent: existing, accountSettings: deps.getAccountSettings() });
    const intent = buildRecoveryIntentFromLatestUsageLimitIssue({ rawSession: context.rawSession,
      connectedServices: context.metadata.connectedServices, resumePromptMode,
      ...(request.issueFingerprint ? { issueFingerprint: request.issueFingerprint } : {}) });
    if (!intent) return { ok: false, errorCode: 'usage_limit_issue_unavailable' };
    if (request.rememberPreference) {
      const saved = await updateAccountSettingsV2WithRetry({ credentials: context.credentials,
        prepareMutation: (raw) => AccountSettingMutationV1Schema.parse({ operations: [{ op: 'set', key: 'usageLimitRecoverySettingsV1',
          value: { ...accountSettingsParse(raw).usageLimitRecoverySettingsV1, v: 1, mode: 'auto_wait' } }] }) });
      if (!isAccountSettingsMutationSuccess(saved)) {
        return { ok: false, errorCode: ('reason' in saved && saved.reason) || saved.status };
      }
    }
    return await arm(intent, probeUnknownTiming && intent.nextCheckAtMs === null);
    });
  }

  async function arm(intent: SessionUsageLimitRecoveryV1, probeUnknownTiming: boolean) {
    const armed = mergeUsageLimitRecoveryExplicitRearm(read(), { ...intent, armedAtMs: nowMs() });
    await scheduler.upsertScheduled({ sessionId: deps.sessionId, intent: armed });
    if (probeUnknownTiming) {
      await scheduler.checkNow({ sessionId: deps.sessionId });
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
      const linked = read();
      if (linked?.runtimeAuthRecoveryAttemptId) {
        let settled = false;
        await deps.updateMetadata(metadata => {
          settled = false;
          const current = storedUsageLimitRecoverySchema.safeParse(metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]);
          if (!current.success || !hasSameUsageLimitRecoveryIdentity(current.data, request)) return metadata;
          settled = true;
          return { ...metadata, [SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]: {
            ...current.data, status: 'cancelled', nextCheckAtMs: null,
          } };
        });
        return settled ? { ok: true, status: 'cancelled' }
          : { ok: false, errorCode: 'usage_limit_recovery_attempt_superseded' };
      }
      const cancelled = await scheduler.cancelExact(request);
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
        const enabled = await enable(request, false);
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
    observeFailure: async (issue: SessionRuntimeIssueV1) => {
      acceptedFailure = issue.source === 'usage_limit' ? issue : null;
      daemonMayKeepWait = true;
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
      if (issue.source !== 'usage_limit' || !issue.usageLimit
        || issue.usageLimit.recoverability !== 'wait' || deps.getAccountSettings()?.usageLimitRecoverySettingsV1?.mode !== 'auto_wait') return;
      if (!await (deps.isFeatureEnabled ?? resolveUsageLimitRecoveryEnabled)() || disposed || acceptedFailure !== issue) return;
      const resumePromptMode = await resolveRoutedUsageLimitRecoveryResumePromptMode({ existingIntent: existing,
        accountSettings: deps.getAccountSettings() });
      const intent = buildRecoveryIntentFromUsageLimitIssue({ issue, resumePromptMode,
        connectedServices: deps.getMetadata()?.connectedServices });
      if (!intent) return;
      if (!daemonOwner) await arm(intent, intent.nextCheckAtMs === null);
      // A connected account's limit already reaches its own recovery in the daemon.
      else if (intent.selectedAuth.kind === 'native') await daemonOwner.publish({ kind: 'set', value: intent });
    },
    /** `published` settles once Home knows the turn, which the daemon checks before it ends the wait. */
    observeSupersession: async (turn: Readonly<{ turnId: string; observedAt: number }>, published?: Promise<void>) => {
      acceptedFailure = null;
      if (deps.daemonOwner?.keepsWait()) {
        if (disposed || !daemonMayKeepWait) return;
        daemonMayKeepWait = false;
        try {
          await published;
          if (!disposed) await deps.daemonOwner.publish({ kind: 'supersede', turnId: turn.turnId, observedAt: turn.observedAt });
        } catch (error) {
          daemonMayKeepWait = true;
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
