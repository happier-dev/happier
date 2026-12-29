import type { SessionPendingQueueDeliveryTiming } from '@happier-dev/protocol/account/settings/sessionPendingQueueDeliveryTiming';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { AccountSettings, ConnectedAccountServiceKey, ConnectedServiceBindingsV2, ConnectedServiceId, SessionContinuationResumePromptModeV1, SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { resolveRoutedUsageLimitRecoveryResumePromptMode } from '@/session/usageLimitRecoveryControls/resolveRoutedUsageLimitRecoveryResumePromptMode';
import { isPendingUsageLimitRecoveryStatus, readSessionUsageLimitWaitFromMetadata } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readPendingQueueV2DeliveryEntryByLocalIdFromServer } from '@/api/session/pendingQueueV2Transport';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { hasSameUsageLimitRecoveryIdentity } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { readLatestUsageLimitFailureIssue } from '@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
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
      action: 'hot_applied' | 'restart_requested';
      switchReason?: ConnectedServiceSessionAuthSwitchReason;
    }>) => Promise<Awaited<ReturnType<ReturnType<typeof createConnectedServiceContinuationMessageDispatcher>['enqueueInterruptedOriginContinuation']>> | void> {
  return async (
    input: Readonly<{
      sessionId: string;
      attemptId: string;
      /** The usage-limit wait that identifies the interrupted turn and its saved prompt mode. */
      endedWait?: SessionUsageLimitRecoveryV1;
      action: 'hot_applied' | 'restart_requested';
      switchReason?: ConnectedServiceSessionAuthSwitchReason;
    }>,
  ) => {
    const { endedWait } = input;
    const { sessionId } = input;
    const { token } = params.credentials;
    const interruptedSession = endedWait ? await fetchSessionByIdCompat({ reason: 'session-control', token, sessionId }) : null;
    if (endedWait && !interruptedSession) throw new Error('continued_turn_session_unavailable');
    const interruptedOriginId = endedWait && interruptedSession
      ? resolveUsageLimitContinuationOriginId(interruptedSession.latestTurnId,
        readLatestUsageLimitFailureIssue(interruptedSession)?.agentTurnId, endedWait.issueFingerprint)
      : params.interruptedOriginId?.trim();
    if (!interruptedOriginId) return;
    const continuationMessageDispatcher = createConnectedServiceContinuationMessageDispatcher({
      credentials: params.credentials,
      sendMessage: async message => {
        if (params.isCurrent && !(await params.isCurrent())) throw new Error('requester_session_not_current');
        const sent = await sendSessionContinuationMessage(message);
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
      attemptId: endedWait ? usageLimitContinuationAttemptId(endedWait) : input.attemptId,
      interruptedOriginId,
      interruption: endedWait ? 'provider_failed_turn' : params.resolveInterruption({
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
        const current = metadata && readSessionUsageLimitWaitFromMetadata(metadata);
        return Boolean(current && isPendingUsageLimitRecoveryStatus(current.status)
          && hasSameUsageLimitRecoveryIdentity(current, endedWait));
      } } : {}),
    });
  };
}

export function createSelectionPostSwitchRecoveryHandler(): (input: Readonly<{
      tracked: TrackedSession;
      sessionId: string;
      normalizedBindings: ConnectedServiceBindingsV2;
      serviceIds: ReadonlySet<ConnectedServiceId>;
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
      serviceIds: ReadonlySet<ConnectedServiceId>;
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
