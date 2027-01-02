import { usageLimitRecoveryInputScope } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import type { ConnectedServiceContinuationOutcome } from './createConnectedServiceContinuationMessageDispatcher';
import type { SessionPendingQueueDeliveryTiming } from '@happier-dev/protocol/account/settings/sessionPendingQueueDeliveryTiming';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { AccountSettings, ConnectedAccountServiceKey, ConnectedServiceBindingsV2, ConnectedServiceId, SessionContinuationResumePromptModeV1, SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { resolveRoutedUsageLimitRecoveryResumePromptMode } from '@/session/usageLimitRecoveryControls/resolveRoutedUsageLimitRecoveryResumePromptMode';
import { isPendingUsageLimitRecoveryStatus, readSessionUsageLimitWaitFromMetadata } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { listPendingQueueV2DeliveryStatusesFromServer, readPendingQueueV2DeliveryEntryByLocalIdFromServer } from '@/api/session/pendingQueueV2Transport';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { ConnectedServicesBindingsIngressSchema } from '@/daemon/connectedServices/parseConnectedServicesBindings';
import { resolvePersistedConnectedServiceSwitchSessionState, tryReadSessionMetadataRecord } from '../sessionAuthSwitch/persistedState';
import { readPendingWaitForReplacedAccount } from '@/daemon/connectedServices/sessionAuthSwitch/bindingPersistence';
import { hasSameUsageLimitRecoveryIdentity } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { readLatestUsageLimitFailureIssue } from '@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue';
import { isPendingStartSignInRefusal, isSessionRuntimeIssueSignInFailure, SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { fetchSessionByIdCompat, fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { resolveSessionMessageAdmissionTimeoutMs } from '@/session/transport/shared/sessionTimeouts';
import { releaseRefusedSessionInput } from './releaseRefusedSessionInput';
import { buildRuntimeAuthRecoveryAttemptId, buildTurnSignInReportId } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { resolveUsageLimitContinuationOriginId, usageLimitContinuationAttemptId } from './continuationLocalId';
import type { TrackedSession } from "@/daemon/types";
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { sendSessionContinuationMessage } from '@/daemon/connectedServices/continuation/sendSessionContinuationMessage';
import { isRuntimeAuthSignInFailure, type ConnectedServiceRuntimeFailureClassification, type ReadRuntimeAuthModelSourceSelection } from "@/daemon/connectedServices/runtimeAuth/types";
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
  stoppedTurn?: NonNullable<Awaited<ReturnType<typeof fetchSessionTurnsProjection>>>['turns'][number],
): string | null {
  if (!session || session.archivedAt != null) return null;
  const stopped = session.active !== true && session.latestTurnStatus === 'cancelled'
    && stoppedTurn?.turnId === session.latestTurnId && stoppedTurn?.status === 'cancelled';
  if (!stopped && session.latestTurnStatus !== 'failed') return null;
  const issue = SessionRuntimeIssueV1Schema.safeParse(stopped ? stoppedTurn?.lastRuntimeIssue : session.lastRuntimeIssue).data;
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
  readCurrentProviderPool?: () => string | null;
  clear: (sessionId: string, scope: ReturnType<typeof usageLimitRecoveryInputScope>) => Promise<unknown>;
}>, failedTurnId: string | undefined): Promise<void> {
  const { sessionId, classification, continuation, outcome } = input;
  if (outcome?.status !== 'enqueued' || continuation.action !== 'hot_applied'
    || continuation.sessionId !== sessionId || !classification.groupId || !failedTurnId
    || !continuation.activeProfileId || continuation.activeProfileId === classification.profileId) return;
  if (classification.limitCategory === 'auth_invalid') {
    if (input.readCurrentProviderPool?.() !== classification.groupId) return;
  } else {
    if (classification.kind !== 'usage_limit') return;
    const binding = continuation.normalizedBindings?.bindingsByServiceId[classification.serviceId];
    if (binding?.source !== 'connected' || binding.selection !== 'group' || binding.groupId !== classification.groupId) return;
  }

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
    readModelSourceSelection?: ReadRuntimeAuthModelSourceSelection;
    interruptedOriginId?: string | null;
    resumePromptMode: SessionContinuationResumePromptModeV1;
    explicitResumePromptMode?: SessionContinuationResumePromptModeV1;
    resolveResumePromptMode?: () => Promise<SessionContinuationResumePromptModeV1>;
    customResumePrompt?: string | null;
    pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
    recoveryKind?: ConnectedServiceRuntimeFailureClassification['kind'] | null;
    runtimeAuthRecovery?: RuntimeAuthRecoveryContinuationAdmission;
    signInRepair?: Readonly<{
      resumeInactiveSession?: boolean;
      queueWhileStopped?: boolean;
      refusedAt: number;
      rejectedInput?: ConnectedServiceRuntimeFailureClassification['rejectedInput'];
      signal: AbortSignal;
    }>;
    recordContinuationInput?: (localId: string) => void;
    onSignInContinuation?: (turnId: string, outcome: ConnectedServiceContinuationOutcome) => Promise<void>;
    bindManualSignInContinuation?: (turnId: string) => ((localId: string) => void) | undefined;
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
      normalizedBindings?: ConnectedServiceBindingsV2;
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
      normalizedBindings?: ConnectedServiceBindingsV2;
      action: 'hot_applied' | 'restart_requested';
      switchReason?: ConnectedServiceSessionAuthSwitchReason;
    }>,
  ) => {
    const { endedWait, serviceIds, previousBindings } = input;
    const { sessionId } = input;
    const { token } = params.credentials;
    // A Turn that a sign-in ended is no longer running, so only the Session's own record still names it.
    const repair = params.signInRepair;
    const afterSignIn = !endedWait && (repair || input.switchReason === 'manual')
      && serviceIds && previousBindings ? { serviceIds, previousBindings } : null;
    const interruptedSession = endedWait || afterSignIn
      ? await fetchSessionByIdCompat({ reason: 'session-control', token, sessionId, signal: repair?.signal }) : null;
    const isAfterRefusal = (session: NonNullable<typeof interruptedSession>) =>
      repair !== undefined && (session.latestTurnStatus === 'failed'
        ? session.lastRuntimeIssue?.occurredAt ?? session.latestTurnStatusObservedAt ?? 0
        : session.latestTurnStatusObservedAt ?? 0) > repair.refusedAt;
    const isRepairCurrent = async () => !repair?.signal.aborted && (await params.isCurrent?.() ?? true);
    if (afterSignIn && repair?.rejectedInput && interruptedSession) {
      // The provider refused this Pending input before accepting it as a Turn.
      // Home retains the original author and compares the exact refusal when releasing it.
      if (interruptedSession.archivedAt != null || isAfterRefusal(interruptedSession) || !await isRepairCurrent()) return;
      const refused = repair.rejectedInput;
      const released = await releaseRefusedSessionInput({
        token, sessionId, refused, signal: repair.signal, isCurrent: isRepairCurrent,
      });
      if (released.status === 'not_ready') throw released.error;
      if (released.status !== 'released') return;
      if (repair.resumeInactiveSession !== false && !interruptedSession.active && await isRepairCurrent()) {
        const sent = await sendSessionContinuationMessage({
          credentials: params.credentials, idOrPrefix: sessionId, localId: refused.localId,
          message: '', requestedAction: { v: 1, kind: 'send_now' }, pendingAdmissionMode: 'queued_user_input_only',
          wait: false, timeoutMs: resolveSessionMessageAdmissionTimeoutMs(), signal: repair.signal,
          canAdmitPendingInput: async ({ rawSession, metadata }) => !isAfterRefusal(rawSession)
            && await isRepairCurrent()
            && resolveSessionAutoResumeAdmissionV1({ metadata, archivedAt: rawSession.archivedAt,
              machineAvailable: true, authorityAvailable: true }) === 'eligible',
        });
        if (!sent.ok) throw new Error(`sign_in_repair_pending_start_failed:${sent.code}`);
      }
      return;
    }
    const stoppedTurnId = afterSignIn && (!repair || repair.queueWhileStopped) && interruptedSession?.active !== true
      && interruptedSession?.latestTurnStatus === 'cancelled' ? interruptedSession.latestTurnId : null;
    const stoppedTurn = stoppedTurnId
      ? (await fetchSessionTurnsProjection({ token, sessionId, turnIds: [stoppedTurnId], signal: repair?.signal }))
        ?.turns.find(turn => turn.turnId === stoppedTurnId)
      : undefined;
    const stillRefusedTurn = (session: NonNullable<typeof interruptedSession>) => {
      if (repair?.queueWhileStopped && stoppedTurn && stoppedTurn.turnId === session.latestTurnId) {
        const issue = SessionRuntimeIssueV1Schema.safeParse(stoppedTurn.lastRuntimeIssue).data;
        return issue !== undefined && issue.occurredAt <= repair.refusedAt;
      }
      return !isAfterRefusal(session);
    };
    const signInTurnId = afterSignIn && interruptedSession && stillRefusedTurn(interruptedSession)
      ? readTurnEndedBySignIn(interruptedSession, afterSignIn, stoppedTurn) : null;
    // After a Stop the choice only puts this Turn at the front of Pending. A Turn that failed by itself goes on.
    const isHeldByStop = async () => {
      if (repair || !signInTurnId || interruptedSession?.active === true) return false;
      if (stoppedTurn) return true;
      const { metadata } = await resolvePersistedConnectedServiceSwitchSessionState({
        token, credentials: params.credentials, sessionId,
      });
      return resolveSessionAutoResumeAdmissionV1({ metadata, machineAvailable: true, authorityAvailable: true }) === 'held_by_person';
    };
    if (endedWait && !interruptedSession) throw new Error('continued_turn_session_unavailable');
    const reportedOriginId = params.interruptedOriginId?.trim();
    // Pending can receive both switches while this Turn still projects failed.
    // Key a sign-in continuation by the report's Turn, independent of the replacement account.
    const signInAttemptId = signInTurnId ? buildRuntimeAuthRecoveryAttemptId(buildTurnSignInReportId(signInTurnId))
      : input.switchReason === 'automatic_runtime_failure' && isRuntimeAuthSignInFailure(params.recoveryKind) ? reportedOriginId : undefined;
    const interruptedOriginId = endedWait && interruptedSession
      ? resolveUsageLimitContinuationOriginId(interruptedSession.latestTurnId,
        readLatestUsageLimitFailureIssue(interruptedSession)?.agentTurnId, endedWait.issueFingerprint)
      : signInAttemptId ?? reportedOriginId;
    if (!interruptedOriginId) {
      // A refused start has no interrupted Turn. Release its existing Pending input.
      if (!afterSignIn || repair || !interruptedSession || interruptedSession.archivedAt != null
        || interruptedSession.pendingBlockedCount === 0
        || ![...afterSignIn.serviceIds].some(serviceId =>
          input.normalizedBindings?.bindingsByServiceId[serviceId]?.source === 'connected')) return;
      const queued = await listPendingQueueV2DeliveryStatusesFromServer({ token, sessionId });
      const refusedStarts = queued.flatMap(({ localId, deliveryStatus }) =>
        deliveryStatus.status === 'blocked' && deliveryStatus.reason === 'runtime_config_blocked'
          && isPendingStartSignInRefusal(deliveryStatus.runtimeIssueV1)
          ? [{ localId, occurredAt: deliveryStatus.runtimeIssueV1.occurredAt }] : []);
      if (refusedStarts.length === 0) return;
      const { mode } = await readAccountEncryptionCurrentnessForRead({ token });
      const metadata = tryReadSessionMetadataRecord({
        rawSession: interruptedSession, credentials: params.credentials, accountEncryptionMode: mode,
      });
      const admission = resolveSessionAutoResumeAdmissionV1({
        metadata, machineAvailable: true, authorityAvailable: metadata != null,
      });
      if (admission !== 'eligible' && admission !== 'held_by_person') return;
      for (const refused of refusedStarts) {
        const released = await releaseRefusedSessionInput({
          token, sessionId, refused, isCurrent: isRepairCurrent,
          ...(admission === 'held_by_person' ? { resumeWhenAvailable: false } : {}),
        });
        if (released.status === 'not_ready') throw released.error;
      }
      return;
    }
    const automaticBindings = input.switchReason === 'automatic_runtime_failure'
      ? input.normalizedBindings?.bindingsByServiceId : undefined;
    // The person can commit a different selection after the automatic switch,
    // while its continuation is still preparing to enter Pending.
    const isAutomaticSelectionCurrent = async () => {
      if (!automaticBindings) return true;
      // The message can start assembling before the person commits a new selection.
      // Read the committed selection at admission, after that earlier Session snapshot.
      const { metadata } = await resolvePersistedConnectedServiceSwitchSessionState({
        token, credentials: params.credentials, sessionId,
      });
      const current = params.readModelSourceSelection ? undefined
        : ConnectedServicesBindingsIngressSchema.safeParse(metadata?.connectedServices).data?.bindingsByServiceId;
      for (const [serviceId, target] of Object.entries(automaticBindings)) {
        if (target.source !== 'connected') continue;
        const selected = params.readModelSourceSelection
          ? await params.readModelSourceSelection(serviceId, metadata)
          : current?.[serviceId];
        if (selected === undefined) continue;
        if (selected?.source !== 'connected') return false;
        const matches = target.selection === 'group'
          ? selected.selection === 'group' && selected.groupId === target.groupId
          : selected.selection === 'profile' && selected.profileId === target.profileId;
        if (!matches) return false;
      }
      return true;
    };
    const continuationMessageDispatcher = createConnectedServiceContinuationMessageDispatcher({
      credentials: params.credentials,
      sendMessage: async message => {
        if (params.isCurrent && !(await params.isCurrent())) throw new Error('requester_session_not_current');
        const sent = await sendSessionContinuationMessage(repair ? {
          ...message, resumeInactiveSession: repair.resumeInactiveSession ?? true, signal: repair.signal,
          ...(repair.queueWhileStopped ? { resumeWhenAvailable: false } : {}),
        } : await isHeldByStop() ? { ...message, resumeWhenAvailable: false } : message);
        // A reset or automatic switch can already have admitted different prompt text for this Turn.
        if ((endedWait || signInTurnId) && !sent.ok && sent.admissionResult?.status === 'rejected'
          && sent.admissionResult.code === 'session_input_idempotency_conflict') {
          const { localId } = message;
          // Read Pending before the transcript, following the direction in which Home moves input.
          const pending = await readPendingQueueV2DeliveryEntryByLocalIdFromServer({ token, sessionId, localId });
          if (signInTurnId && pending?.status === 'queued') {
            return { ok: true, sessionId, localId, waited: false };
          }
          if (endedWait && ((pending && pending.status !== 'discarded')
            || (await findTranscriptEncryptedMessageByLocalIdV2({ token, serverUrl: resolveServerHttpBaseUrl(), sessionId, localId })).type === 'found')) {
            return { ok: true, sessionId, localId, waited: false };
          }
        }
        return sent;
      },
    });
    const recordManualContinuation = signInTurnId ? params.bindManualSignInContinuation?.(signInTurnId) : undefined;
    const outcome = await continuationMessageDispatcher.enqueueInterruptedOriginContinuation({
      sessionId,
      attemptId: endedWait ? usageLimitContinuationAttemptId(endedWait) : signInAttemptId ?? input.attemptId,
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
      recordContinuationInput: recordManualContinuation ?? params.recordContinuationInput,
      ...(endedWait ? { isCurrent: async ({ rawSession, metadata }) => {
        if (!(await isAutomaticSelectionCurrent())) return false;
        if (rawSession.archivedAt != null || (rawSession.latestTurnStatus ?? 'failed') !== 'failed'
          || rawSession.latestTurnId !== interruptedSession?.latestTurnId) return false;
        if (!metadata) return false;
        const current = readSessionUsageLimitWaitFromMetadata(metadata);
        return Boolean(current && isPendingUsageLimitRecoveryStatus(current.status)
          && (hasSameUsageLimitRecoveryIdentity(current, endedWait)
            || readPendingWaitForReplacedAccount(metadata, endedWait)));
      } } : { isCurrent: isAutomaticSelectionCurrent }),
      ...(afterSignIn && signInTurnId ? {
        continueBeforeQueuedInput: true,
        isCurrent: ({ rawSession, metadata }) => {
          if (!stillRefusedTurn(rawSession) || readTurnEndedBySignIn(rawSession, afterSignIn, stoppedTurn) !== signInTurnId) return false;
          const admission = resolveSessionAutoResumeAdmissionV1({ metadata, machineAvailable: true, authorityAvailable: true });
          if (repair?.queueWhileStopped) return admission === 'held_by_person' && rawSession.active !== true;
          // A manual choice can put this Turn at the front of Pending while stopped.
          // The dispatcher does not wake the machine. A later person message can do so.
          return admission === 'eligible' || (admission === 'held_by_person'
            && input.switchReason === 'manual' && !repair && rawSession.active !== true);
        },
      } : {}),
    });
    if (signInTurnId && input.action === 'hot_applied') await params.onSignInContinuation?.(signInTurnId, outcome);
    return outcome;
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
