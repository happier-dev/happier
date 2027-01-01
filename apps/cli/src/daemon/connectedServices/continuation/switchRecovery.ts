import { usageLimitRecoveryInputScope } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import type { ConnectedServiceContinuationOutcome } from './createConnectedServiceContinuationMessageDispatcher';
import type { SessionPendingQueueDeliveryTiming } from '@happier-dev/protocol/account/settings/sessionPendingQueueDeliveryTiming';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { AccountSettings, ConnectedAccountServiceKey, ConnectedServiceBindingsV2, ConnectedServiceId, SessionContinuationResumePromptModeV1, SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { resolveRoutedUsageLimitRecoveryResumePromptMode } from '@/session/usageLimitRecoveryControls/resolveRoutedUsageLimitRecoveryResumePromptMode';
import { isPendingUsageLimitRecoveryStatus, readSessionUsageLimitWaitFromMetadata } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { listPendingQueueV2DeliveryStatusesFromServer, readPendingQueueV2DeliveryEntryByLocalIdFromServer, updatePendingQueueV2RequestedAction } from '@/api/session/pendingQueueV2Transport';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { readPendingWaitForReplacedAccount } from '@/daemon/connectedServices/sessionAuthSwitch/bindingPersistence';
import { hasSameUsageLimitRecoveryIdentity } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { readLatestUsageLimitFailureIssue } from '@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue';
import { isSessionRuntimeIssueSignInFailure, SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { resolvePendingPriorityInvocation } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { readSessionRuntimeActivityProjectionForPendingDrain } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { releaseRefusedSessionInput } from './releaseRefusedSessionInput';
import { resolveUsageLimitContinuationOriginId, usageLimitContinuationAttemptId } from './continuationLocalId';
import type { TrackedSession } from "@/daemon/types";
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { sendSessionContinuationMessage } from '@/daemon/connectedServices/continuation/sendSessionContinuationMessage';
import type { ConnectedServiceRuntimeFailureClassification } from "@/daemon/connectedServices/runtimeAuth/types";
import { runSelectionPostSwitchRecovery } from "@/daemon/connectedServices/sessionAuthSwitch/runSelectionPostSwitchRecovery";
import { createConnectedServiceContinuationMessageDispatcher, type ConnectedServiceContinuationInterruption, type RuntimeAuthRecoveryContinuationAdmission } from "@/daemon/connectedServices/continuation/createConnectedServiceContinuationMessageDispatcher";
import type { ConnectedServiceSessionAuthSwitchReason } from "@/daemon/connectedServices/runtimeAuth/connectedServiceSessionAuthSwitchCore";

export async function resolveContinuationResumePromptMode(
  input: Readonly<{
    serviceId?: ConnectedAccountServiceKey;
    groupId?: string | null;
    explicit?: unknown;
    readAccountSettings?: () => unknown;
    loadGroupPolicy?: () => Promise<unknown> | unknown;
  }>,
): Promise<SessionContinuationResumePromptModeV1> {
  const readAccountSettings =
    input.readAccountSettings ??
    (() => getActiveAccountSettingsSnapshot()?.settings ?? null);
  return await resolveRoutedUsageLimitRecoveryResumePromptMode({
    explicit: input.explicit,
    accountSettings: readAccountSettings(),
    loadGroupPolicy: input.loadGroupPolicy,
  });
}

export function resolveConnectedServiceContinuationOriginId(
  input: Readonly<{
    source: 'daemon_report' | 'scheduler_retry';
    activeTurnId?: string | null;
    reportId?: string | null;
  }>,
): string | null {
  // Intake and replay supply the persisted attempt identity. A live user turn is not that identity.
  const reportId = input.reportId?.trim() ?? '';
  return reportId || null;
}

export function readContinuationCustomResumePrompt(
  settings: AccountSettings | null | undefined,
): string | null {
  return settings?.usageLimitRecoverySettingsV1?.customResumePrompt ?? null;
}

type SignInChange = Readonly<{ serviceIds: ReadonlySet<ConnectedAccountServiceKey>; previousBindings: ConnectedServiceBindingsV2 }>;

/**
 * The Session's latest Turn, when it ended because the account it had until this change needed a sign-in.
 * Another account, a lent one, another error or anything newer leaves nothing here to go on with.
 */
function readTurnEndedBySignIn(
  session: Awaited<ReturnType<typeof fetchSessionByIdCompat>>,
  { serviceIds, previousBindings }: SignInChange,
): string | null {
  if (!session || session.archivedAt != null || session.latestTurnStatus !== 'failed') return null;
  const issue = SessionRuntimeIssueV1Schema.safeParse(session.lastRuntimeIssue).data;
  if (!issue || !isSessionRuntimeIssueSignInFailure(issue)) return null;
  // A Turn that names no account ran on the one the Session had.
  const named = issue.usageLimit?.connectedService;
  const account = named?.profileId || named?.groupId ? named : null;
  const interrupted = [...serviceIds].some(serviceId => {
    const binding = previousBindings.bindingsByServiceId[serviceId];
    if (binding?.source !== 'connected' || !account) return binding?.source === 'connected';
    return account.serviceId === serviceId && (binding.selection === 'group'
      ? account.groupId === binding.groupId : account.profileId === binding.profileId);
  });
  return interrupted ? session.latestTurnId ?? null : null;
}

export async function releaseInputAfterUsageLimitContinuation(input: Readonly<{
  sessionId: string;
  classification: ConnectedServiceRuntimeFailureClassification;
  continuation: Readonly<{
    sessionId: string;
    action: 'hot_applied' | 'restart_requested';
    activeProfileId?: string;
    normalizedBindings?: ConnectedServiceBindingsV2;
  }>;
  outcome: ConnectedServiceContinuationOutcome | void;
  clear: (sessionId: string, scope: ReturnType<typeof usageLimitRecoveryInputScope>) => Promise<unknown>;
}>, failedTurnId: string | undefined): Promise<void> {
  const { sessionId, classification, continuation, outcome } = input;
  if (outcome?.status !== 'enqueued' || continuation.action !== 'hot_applied'
    || continuation.sessionId !== sessionId || classification.kind !== 'usage_limit'
    || !classification.groupId || !failedTurnId
    || !continuation.activeProfileId || continuation.activeProfileId === classification.profileId) return;
  const binding = continuation.normalizedBindings?.bindingsByServiceId[classification.serviceId];
  if (binding?.source !== 'connected' || binding.selection !== 'group' || binding.groupId !== classification.groupId) return;

  // Home has accepted the interrupted input with priority. The report can still
  // be writing its recovery result, which owns neither the account nor Pending.
  await input.clear(sessionId, usageLimitRecoveryInputScope(failedTurnId));
}

export function createConnectedServiceContinuationHandler(
  params: Readonly<{
    credentials: Parameters<
      typeof updateSessionMetadataWithRetry
    >[0]['credentials'];
    isCurrent?: () => Promise<boolean>;
    interruptedOriginId?: string | null;
    resumePromptMode: SessionContinuationResumePromptModeV1;
    explicitResumePromptMode?: SessionContinuationResumePromptModeV1;
    resolveResumePromptMode?: () => Promise<SessionContinuationResumePromptModeV1>;
    customResumePrompt?: string | null;
    pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
    recoveryKind?: ConnectedServiceRuntimeFailureClassification['kind'] | null;
    runtimeAuthRecovery?: RuntimeAuthRecoveryContinuationAdmission;
    signInRepair?: Readonly<{
      refusedAt: number;
      rejectedInput?: ConnectedServiceRuntimeFailureClassification['rejectedInput'];
      signal: AbortSignal;
    }>;
    resolveInterruption: (
      input: Readonly<{
        sessionId: string;
        action: 'hot_applied' | 'restart_requested';
        switchReason?: ConnectedServiceSessionAuthSwitchReason;
      }>,
    ) => ConnectedServiceContinuationInterruption;
  }>,
): (input: Readonly<{
      sessionId: string;
      attemptId: string;
      endedWait?: SessionUsageLimitRecoveryV1;
      serviceIds?: ReadonlySet<ConnectedAccountServiceKey>;
      previousBindings?: ConnectedServiceBindingsV2;
      action: 'hot_applied' | 'restart_requested';
      switchReason?: ConnectedServiceSessionAuthSwitchReason;
    }>) => Promise<Awaited<ReturnType<ReturnType<typeof createConnectedServiceContinuationMessageDispatcher>['enqueueInterruptedOriginContinuation']>> | void> {
  return async (
    input: Readonly<{
      sessionId: string;
      attemptId: string;
      /** The usage-limit wait that identifies the interrupted turn and its saved prompt mode. */
      endedWait?: SessionUsageLimitRecoveryV1;
      serviceIds?: ReadonlySet<ConnectedAccountServiceKey>;
      previousBindings?: ConnectedServiceBindingsV2;
      action: 'hot_applied' | 'restart_requested';
      switchReason?: ConnectedServiceSessionAuthSwitchReason;
    }>,
  ) => {
    const { endedWait, serviceIds, previousBindings } = input;
    const { sessionId } = input;
    const { token } = params.credentials;
    // A Turn that a sign-in ended is no longer running, so only the Session's own record still names it.
    const repair = params.signInRepair;
    const afterSignIn = !endedWait && !params.interruptedOriginId?.trim() && (repair || input.switchReason === 'manual')
      && serviceIds && previousBindings ? { serviceIds, previousBindings } : null;
    const interruptedSession = endedWait || afterSignIn
      ? await fetchSessionByIdCompat({ reason: 'session-control', token, sessionId, signal: repair?.signal }) : null;
    const isAfterRefusal = (session: NonNullable<typeof interruptedSession>) =>
      repair !== undefined && (session.latestTurnStatus === 'failed'
        ? session.lastRuntimeIssue?.occurredAt ?? session.latestTurnStatusObservedAt ?? 0
        : session.latestTurnStatusObservedAt ?? 0) > repair.refusedAt;
    const isRepairCurrent = async () => !repair?.signal.aborted && (await params.isCurrent?.() ?? true);
    const startWaitingInputDuringHelpers = async (
      waiting: Awaited<ReturnType<typeof listPendingQueueV2DeliveryStatusesFromServer>>[number],
    ): Promise<void> => {
      if (!repair || interruptedSession?.active !== true || params.pendingQueueDeliveryTiming !== 'after_runtime_idle'
        || readSessionRuntimeActivityProjectionForPendingDrain(interruptedSession)?.state !== 'active'
        || (waiting.requestedAction && resolvePendingPriorityInvocation(waiting.requestedAction.kind, 'ready', true))
        || !await isRepairCurrent()) return;
      await updatePendingQueueV2RequestedAction({
        token, sessionId, localId: waiting.localId, requestedAction: { v: 1, kind: 'send_now' }, signal: repair.signal,
        resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }),
      });
    };
    if (afterSignIn && repair?.rejectedInput && interruptedSession) {
      // The provider refused this Pending input before accepting it as a Turn.
      // Home retains the original author and compares the exact refusal when releasing it.
      if (interruptedSession.archivedAt != null || isAfterRefusal(interruptedSession) || !await isRepairCurrent()) return;
      const refused = repair.rejectedInput;
      const pending = await listPendingQueueV2DeliveryStatusesFromServer({ token, sessionId, signal: repair.signal });
      // If another message is ready, keep the old refusal parked and start that message.
      const original = pending.find(entry => entry.localId === refused.localId);
      const waiting = pending.find(entry => entry.status === 'queued' && entry.personMessageAt !== undefined
        && entry.localId !== refused.localId && entry.personMessageAt >= (original?.createdAt ?? 0));
      if (waiting) {
        await startWaitingInputDuringHelpers(waiting);
      } else {
        const released = await releaseRefusedSessionInput({
          token, sessionId, refused, signal: repair.signal, isCurrent: isRepairCurrent,
        });
        if (released.status === 'not_ready') throw released.error;
        if (released.status !== 'released') return;
      }
      if (!interruptedSession.active && await isRepairCurrent()) {
        const sent = await sendSessionContinuationMessage({
          credentials: params.credentials, idOrPrefix: sessionId, localId: refused.localId,
          message: '', requestedAction: { v: 1, kind: 'send_now' }, pendingAdmissionMode: 'queued_user_input_only',
          wait: false, signal: repair.signal,
          canAdmitPendingInput: async ({ rawSession, metadata }) => !isAfterRefusal(rawSession)
            && await isRepairCurrent()
            && resolveSessionAutoResumeAdmissionV1({ metadata, archivedAt: rawSession.archivedAt,
              machineAvailable: true, authorityAvailable: true }) === 'eligible',
        });
        if (!sent.ok) throw new Error(`sign_in_repair_pending_start_failed:${sent.code}`);
      }
      return;
    }
    const signInTurnId = afterSignIn && interruptedSession && !isAfterRefusal(interruptedSession)
      ? readTurnEndedBySignIn(interruptedSession, afterSignIn) : null;
    if (repair && signInTurnId && interruptedSession?.active === true
      && params.pendingQueueDeliveryTiming === 'after_runtime_idle'
      && readSessionRuntimeActivityProjectionForPendingDrain(interruptedSession)?.state === 'active') {
      const queued = await listPendingQueueV2DeliveryStatusesFromServer({ token, sessionId, signal: repair.signal });
      const waiting = queued.find(entry => entry.status === 'queued' && entry.personMessageAt !== undefined);
      if (waiting) {
        await startWaitingInputDuringHelpers(waiting);
        return;
      }
    }
    if (endedWait && !interruptedSession) throw new Error('continued_turn_session_unavailable');
    const interruptedOriginId = endedWait && interruptedSession
      ? resolveUsageLimitContinuationOriginId(interruptedSession.latestTurnId,
        readLatestUsageLimitFailureIssue(interruptedSession)?.agentTurnId, endedWait.issueFingerprint)
      : signInTurnId ?? params.interruptedOriginId?.trim();
    if (!interruptedOriginId) return;
    const continuationMessageDispatcher = createConnectedServiceContinuationMessageDispatcher({
      credentials: params.credentials,
      sendMessage: async message => {
        if (params.isCurrent && !(await params.isCurrent())) throw new Error('requester_session_not_current');
        const sent = await sendSessionContinuationMessage(repair ? {
          ...message, resumeInactiveSession: true, signal: repair.signal,
        } : message);
        // The old reset can have admitted this same turn with different prompt text.
        if (endedWait && !sent.ok && sent.admissionResult?.status === 'rejected'
          && sent.admissionResult.code === 'session_input_idempotency_conflict') {
          const { localId } = message;
          // Read Pending before the transcript, following the direction in which Home moves input.
          const pending = await readPendingQueueV2DeliveryEntryByLocalIdFromServer({ token, sessionId, localId });
          if ((pending && pending.status !== 'discarded')
            || (await findTranscriptEncryptedMessageByLocalIdV2({ token, serverUrl: resolveServerHttpBaseUrl(), sessionId, localId })).type === 'found') {
            return { ok: true, sessionId, localId, waited: false };
          }
        }
        return sent;
      },
    });
    return await continuationMessageDispatcher.enqueueInterruptedOriginContinuation({
      sessionId,
      attemptId: endedWait ? usageLimitContinuationAttemptId(endedWait) : signInTurnId ?? input.attemptId,
      interruptedOriginId,
      interruption: endedWait || signInTurnId ? 'provider_failed_turn' : params.resolveInterruption({
        sessionId: input.sessionId,
        action: input.action,
        switchReason: input.switchReason,
      }),
      resumePromptMode: params.explicitResumePromptMode ?? endedWait?.resumePromptMode
        ?? await params.resolveResumePromptMode?.() ?? params.resumePromptMode,
      customResumePrompt: params.customResumePrompt,
      ...(params.pendingQueueDeliveryTiming ? { pendingQueueDeliveryTiming: params.pendingQueueDeliveryTiming } : {}),
      recoveryKind: endedWait ? 'usage_limit' : params.recoveryKind,
      runtimeAuthRecovery: params.runtimeAuthRecovery,
      ...(endedWait ? { isCurrent: ({ rawSession, metadata }) => {
        if (rawSession.archivedAt != null || (rawSession.latestTurnStatus ?? 'failed') !== 'failed'
          || rawSession.latestTurnId !== interruptedSession?.latestTurnId) return false;
        if (!metadata) return false;
        const current = readSessionUsageLimitWaitFromMetadata(metadata);
        return Boolean(current && isPendingUsageLimitRecoveryStatus(current.status)
          && (hasSameUsageLimitRecoveryIdentity(current, endedWait)
            || readPendingWaitForReplacedAccount(metadata, endedWait)));
      } } : {}),
      ...(afterSignIn && signInTurnId ? {
        isCurrent: ({ rawSession, metadata }) => !isAfterRefusal(rawSession)
          && readTurnEndedBySignIn(rawSession, afterSignIn) === signInTurnId
          && resolveSessionAutoResumeAdmissionV1({ metadata, machineAvailable: true, authorityAvailable: true }) === 'eligible',
      } : {}),
    });
  };
}

export function createSelectionPostSwitchRecoveryHandler(): (input: Readonly<{
      tracked: TrackedSession;
      sessionId: string;
      normalizedBindings: ConnectedServiceBindingsV2;
      serviceIds: ReadonlySet<ConnectedAccountServiceKey>;
      action: 'hot_applied' | 'restart_requested';
      runtimeAuthSelectionsByServiceId?: ReadonlyMap<
        ConnectedServiceId,
        unknown
      >;
    }>) => ReturnType<typeof runSelectionPostSwitchRecovery> {
  return async (
    input: Readonly<{
      tracked: TrackedSession;
      sessionId: string;
      normalizedBindings: ConnectedServiceBindingsV2;
      serviceIds: ReadonlySet<ConnectedAccountServiceKey>;
      action: 'hot_applied' | 'restart_requested';
      runtimeAuthSelectionsByServiceId?: ReadonlyMap<
        ConnectedServiceId,
        unknown
      >;
    }>,
  ) => {
    return await runSelectionPostSwitchRecovery({
      ...input,
      runtimeAuthSelectionsByServiceId: input.runtimeAuthSelectionsByServiceId,
    });
  };
}

export function resolveConnectedServiceContinuationInterruptionForSwitch(
  input: Readonly<{
    sessionId: string;
    interruptedSessionId?: string | null;
    action: 'hot_applied' | 'restart_requested';
    switchReason?: ConnectedServiceSessionAuthSwitchReason;
    groupSwitchTriggerReason?: string | null;
    failureDriven?: boolean;
  }>,
): ConnectedServiceContinuationInterruption {
  if (
    input.interruptedSessionId &&
    input.sessionId !== input.interruptedSessionId
  ) {
    return 'none';
  }
  if (
    input.interruptedSessionId === input.sessionId &&
    (input.failureDriven === true ||
      input.groupSwitchTriggerReason === 'usage_limit' ||
      input.groupSwitchTriggerReason === 'auth_expired' ||
      input.groupSwitchTriggerReason === 'refresh_failed')
  ) {
    return 'provider_failed_turn';
  }
  if (
    input.action === 'hot_applied' ||
    input.switchReason === 'pre_turn_group_policy'
  ) {
    return 'none';
  }
  return 'clean_boundary';
}
