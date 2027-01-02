import type { SessionPendingQueueDeliveryTiming } from '@happier-dev/protocol/account/settings/sessionPendingQueueDeliveryTiming';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import {
  SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY,
  SessionUsageLimitRecoveryV1Schema,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import { fetchSessionByIdCompat, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import type { ScopedSessionRequester } from '@/daemon/spawn/scopedSessionLaunch';
import { tryReadSessionMetadataRecord } from '../sessionAuthSwitch/persistedState';
import type { RuntimeAuthRecoveryIntent, RuntimeAuthRecoveryScheduler } from '../runtimeAuth/RuntimeAuthRecoveryScheduler';
import { buildRuntimeAuthUsageLimitRecoveryProjection } from '../runtimeAuth/projection/connectedServiceRuntimeAuthRecoveryUsageLimitMetadata';
import { buildUsageLimitIssueFingerprint, isSessionUsageLimitRecoveryForIssue } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { readUsageLimitIssueFingerprintAgentId } from '@/session/usageLimitRecoveryControls/readUsageLimitIssueFingerprintAgentId';
import { hasSameUsageLimitRecoveryIdentity } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { readLatestUsageLimitFailureIssue } from '@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue';
import { matchesCurrentBinding } from '@/session/usageLimitRecoveryControls/usageLimitRecoverySelectedAuth';

import type { CliActionMachineAdmissionTransport } from '@/session/actions/createCliActionExecutorFromCredentials';
import { resolveUsageLimitContinuationOriginId, usageLimitContinuationAttemptId } from './continuationLocalId';
import { createConnectedServiceContinuationMessageDispatcher, type RuntimeAuthRecoveryContinuationAdmission } from './createConnectedServiceContinuationMessageDispatcher';
import { openRestrictedQuotaContinuationSession } from './sendSessionContinuationMessage';
import { releaseRefusedSessionInput } from './releaseRefusedSessionInput';
import { isCurrentUsageLimitRecoveryAccount, type UsageLimitRecoveryAccount } from '../runtimeAuth/isCurrentUsageLimitRecoveryAccount';
import type { ConnectedServiceRuntimeFailureClassification } from '../runtimeAuth/types';
import type { ConnectedServiceRuntimeBindingIdentity } from '../runtimeRegistry/target';
import type { ConnectedServiceAccountLimitAnswer } from '../quotas/ConnectedServiceQuotasCoordinator';

export type UsageLimitContinuationResult = Readonly<{
  status: 'continued' | 'suppressed' | 'disabled' | 'superseded' | 'not_ready' | 'reconnect_required';
  reason?: string;
}>;

export async function continueSingleAccountUsageLimitReset(input: Readonly<{
  intent: RuntimeAuthRecoveryIntent;
  probeRequired: boolean;
  scopedRequester?: ScopedSessionRequester;
  requestedResumePromptMode?: SessionUsageLimitRecoveryV1['resumePromptMode'];
  credentials: StoredCredentials;
  machineId: string;
  scheduler: Pick<RuntimeAuthRecoveryScheduler, 'isCurrentUsageLimitContinuation' | 'recordInputContinuation'>;
  readAccount: Parameters<typeof continueAccountQualifiedSessionAfterUsageLimitReset>[0]['readAccount'];
  readActiveBinding?: Parameters<typeof continueAccountQualifiedSessionAfterUsageLimitReset>[0]['readActiveBinding'];
  isBindingCurrent?: () => boolean;
  checkAccount?: () => Promise<ConnectedServiceAccountLimitAnswer>;
  resolveResumePromptMode?: () => Promise<SessionUsageLimitRecoveryV1['resumePromptMode']>;
  customResumePrompt?: string | null;
  pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
  machineAdmissionTransport?: CliActionMachineAdmissionTransport;
  assertAccountCurrent?: () => Promise<void>;
  signal?: AbortSignal;
  nowMs?: () => number;
}>): ReturnType<typeof continueAccountQualifiedSessionAfterUsageLimitReset> {
  const { intent, credentials } = input;
  let invalidationReason = 'usage_limit_reset_attempt_changed';
  const isCurrent = async () => {
    await input.assertAccountCurrent?.();
    if (!input.scheduler.isCurrentUsageLimitContinuation(intent)) return false;
    if (input.isBindingCurrent?.() === false) {
      invalidationReason = 'usage_limit_reset_binding_changed';
      return false;
    }
    return true;
  };
  if (!(await isCurrent())) return { status: 'recovery_superseded', reason: invalidationReason };
  const { rawSession, metadata } = await readSingleAccountUsageLimitResetSession({
    credentials, sessionId: intent.sessionId, scopedRequester: input.scopedRequester, signal: input.signal,
  });
  const recovery = buildRuntimeAuthUsageLimitRecoveryProjection(intent);
  if (!rawSession || metadata?.machineId !== input.machineId) {
    return { status: 'recovery_superseded', reason: rawSession && !metadata
      ? 'usage_limit_reset_metadata_unreadable' : 'usage_limit_reset_session_unavailable' };
  }
  if (!recovery) return { status: 'recovery_superseded', reason: 'usage_limit_reset_wait_unreadable' };
  const attemptId = intent.attemptId;
  const runtimeAuthRecovery: RuntimeAuthRecoveryContinuationAdmission | undefined = attemptId && intent.inputContinuations ? {
    armedAtMs: intent.armedAtMs,
    isCurrent: () => input.scheduler.isCurrentUsageLimitContinuation(intent),
    readActiveTurnId: () => null,
    recordLocalId: (localId, endedReason) => input.scheduler.recordInputContinuation({
      sessionId: intent.sessionId, attemptId, localId, ...(endedReason === undefined ? {} : { endedReason }),
    }),
  } : undefined;
  return await continueAccountQualifiedSessionAfterUsageLimitReset({
    classification: intent.classification, readAccount: input.readAccount, readActiveBinding: input.readActiveBinding,
    continuation: {
      credentials,
      scopedRequester: input.scopedRequester,
      sessionId: intent.sessionId,
      rawSession,
      metadata,
      recovery,
      nowMs: input.nowMs?.() ?? Date.now(),
      ...(input.probeRequired ? { checkAccount: input.checkAccount ?? (async () => 'unavailable') }
        : { readiness: 'explicit_retry' }),
      requestedResumePromptMode: input.requestedResumePromptMode,
      resolveResumePromptMode: input.resolveResumePromptMode,
      customResumePrompt: input.customResumePrompt,
      pendingQueueDeliveryTiming: input.pendingQueueDeliveryTiming,
      machineAdmissionTransport: input.machineAdmissionTransport,
      runtimeAuthRecovery,
      rejectedInput: intent.classification.rejectedInput,
      signal: input.signal,
      isCurrent,
    },
    readInvalidationReason: () => invalidationReason,
  });
}

async function readSingleAccountUsageLimitResetSession(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  scopedRequester?: ScopedSessionRequester;
  signal?: AbortSignal;
}>) {
  const { credentials, sessionId } = input;
  const { token } = credentials;
  if (input.scopedRequester || readRestrictedMachineCredentialScope(token)) {
    const { session, readRecoveryMetadata } = await openRestrictedQuotaContinuationSession({
      sessionId, token, scopedRequester: input.scopedRequester, signal: input.signal,
    });
    try {
      return { rawSession: session.rawSession, metadata: readRecoveryMetadata() };
    } finally {
      if (session.material.mode === 'e2ee') session.material.dataEncryptionKey.fill(0);
    }
  }
  const [rawSession, accountEncryptionCurrentness] = await Promise.all([
    fetchSessionByIdCompat({ reason: 'session-control', token, sessionId }),
    fetchAccountEncryptionCurrentness({ credentials, token }),
  ]);
  return { rawSession, metadata: rawSession ? tryReadSessionMetadataRecord({
    rawSession, credentials, accountEncryptionMode: accountEncryptionCurrentness.mode,
  }) : null };
}

export async function continueAccountQualifiedSessionAfterUsageLimitReset(input: Readonly<{
  continuation: Parameters<typeof continueSessionAfterUsageLimitReset>[0];
  classification: ConnectedServiceRuntimeFailureClassification;
  readAccount: () => Promise<UsageLimitRecoveryAccount | null>;
  readInvalidationReason?: () => string;
  readActiveBinding?: () => ConnectedServiceRuntimeBindingIdentity | undefined;
}>): Promise<Readonly<{
  status: 'continuation_enqueued' | 'continuation_cancelled' | 'recovery_superseded' | 'not_ready' | 'reconnect_required';
  credentialRevision?: string | null;
  reason?: string;
}>> {
  let admittedCredentialRevision: string | null = null;
  let accountChanged = false;
  const result = await continueSessionAfterUsageLimitReset({
    ...input.continuation,
    isCurrent: async () => {
      if (!(await input.continuation.isCurrent())) return false;
      const freshAccount = await input.readAccount();
      if (!freshAccount || !isCurrentUsageLimitRecoveryAccount({ classification: input.classification, ...freshAccount })) {
        accountChanged = true;
        return false;
      }
      if (!(await input.continuation.isCurrent())) return false;
      admittedCredentialRevision = 'scopedCredentialRevision' in freshAccount
        ? freshAccount.scopedCredentialRevision : freshAccount.credentialRevision;
      return true;
    },
  });
  if (result.status === 'not_ready' || result.status === 'reconnect_required') {
    return { status: result.status };
  }
  if (result.status !== 'continued') {
    const reason = accountChanged ? 'usage_limit_reset_account_changed'
      : result.reason === 'usage_limit_reset_attempt_changed' ? input.readInvalidationReason?.() ?? result.reason
        : result.reason;
    return {
      status: result.status === 'suppressed' || result.status === 'disabled' ? 'continuation_cancelled' : 'recovery_superseded',
      reason,
    };
  }
  // The message is accepted: only the provider's answer settles the wait from here.
  // An incumbent may accept a refresh while Pending is being admitted. Capture its
  // settled binding now; an inactive session instead activates with the qualified row.
  return {
    status: 'continuation_enqueued',
    credentialRevision: input.readActiveBinding?.()?.credentialRevision ?? admittedCredentialRevision,
  };
}

function matchesAuth(left: SessionUsageLimitRecoveryV1['selectedAuth'], right: SessionUsageLimitRecoveryV1['selectedAuth']): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'native' && right.kind === 'native') {
    return !left.serviceId || !right.serviceId || left.serviceId === right.serviceId;
  }
  if (left.serviceId !== right.serviceId) return false;
  if (left.kind === 'profile' && right.kind === 'profile') return left.profileId === right.profileId;
  return left.kind === 'group' && right.kind === 'group'
    && left.groupId === right.groupId && left.profileId === right.profileId;
}

function isTerminal(recovery: SessionUsageLimitRecoveryV1): boolean {
  // Unowned backoff controls project ready as paused; daemon-owned paused means recovered.
  return recovery.status === 'cancelled' || recovery.status === 'exhausted'
    || (recovery.status === 'paused' && Boolean(recovery.runtimeAuthRecoveryAttemptId));
}

/** The wait was cancelled and turned on again: the Home still shows the cancelled state of this same attempt. */
function isEarlierStateOfAttempt(stored: SessionUsageLimitRecoveryV1, recovery: SessionUsageLimitRecoveryV1): boolean {
  return recovery.runtimeAuthRecoveryAttemptId !== undefined
    && stored.runtimeAuthRecoveryAttemptId === recovery.runtimeAuthRecoveryAttemptId
    && stored.issueFingerprint === recovery.issueFingerprint && stored.armedAtMs < recovery.armedAtMs;
}

async function readResetReadiness(input: Readonly<{
  recovery: SessionUsageLimitRecoveryV1;
  checkAccount?: () => Promise<ConnectedServiceAccountLimitAnswer>;
  readiness?: 'provider_ready' | 'explicit_retry';
  nowMs: number;
}>): Promise<UsageLimitContinuationResult | undefined> {
  const { recovery } = input;
  const owned = recovery.runtimeAuthRecoveryAttemptId !== undefined;
  const dueAtMs = owned && recovery.resetAtMs === null ? null
    : recovery.nextCheckAtMs ?? recovery.resetAtMs ?? (!owned && recovery.status === 'paused' ? input.nowMs : null);
  const due = dueAtMs !== null && input.nowMs >= dueAtMs;
  if (input.checkAccount) {
    const answer = await input.checkAccount();
    if (answer === 'reconnect_required') return { status: answer };
    if (answer === 'cannot_check' && dueAtMs === null) return { status: 'suppressed', reason: 'usage_limit_reset_quota_unavailable' };
    // When usage is unreadable, the scheduled attempt lets the provider answer.
    if (answer === 'waiting' || (answer !== 'ready' && (!due || recovery.resetAtMs === null))) {
      return { status: 'not_ready' };
    }
  } else if (input.readiness === undefined && !due) {
    return { status: 'not_ready' };
  }
  return undefined;
}

export async function continueSessionAfterUsageLimitReset(input: Readonly<{
  credentials: StoredCredentials;
  scopedRequester?: ScopedSessionRequester;
  sessionId: string;
  rawSession: RawSessionRecord;
  metadata: Record<string, unknown>;
  recovery: SessionUsageLimitRecoveryV1;
  resolveResumePromptMode?: () => Promise<SessionUsageLimitRecoveryV1['resumePromptMode']>;
  /** What the person chose with this Check now; the Home's copy of the wait may still show the earlier choice. */
  requestedResumePromptMode?: SessionUsageLimitRecoveryV1['resumePromptMode'];
  customResumePrompt?: string | null;
  pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
  readiness?: 'provider_ready' | 'explicit_retry';
  /** Before the reset the account itself decides; it is asked only while this Session still waits. */
  checkAccount?: () => Promise<ConnectedServiceAccountLimitAnswer>;
  nowMs: number;
  isCurrent: () => boolean | Promise<boolean>;
  /** Outside the daemon, the Session's own Machine transport. */
  machineAdmissionTransport?: CliActionMachineAdmissionTransport;
  runtimeAuthRecovery?: RuntimeAuthRecoveryContinuationAdmission;
  rejectedInput?: ConnectedServiceRuntimeFailureClassification['rejectedInput'];
  signal?: AbortSignal;
}>): Promise<UsageLimitContinuationResult> {
  const recovery = input.recovery;
  if (isTerminal(recovery)) return { status: 'superseded', reason: 'usage_limit_reset_wait_ended' };
  if (!(await input.isCurrent())) return { status: 'superseded', reason: 'usage_limit_reset_attempt_changed' };
  const currentValue = input.metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY];
  const currentParsed = createStoredReadSchema(SessionUsageLimitRecoveryV1Schema).safeParse(currentValue);
  if (currentValue !== undefined && !currentParsed.success) return { status: 'superseded', reason: 'usage_limit_reset_wait_unreadable' };
  if (currentParsed.success) {
    const current = currentParsed.data;
    if ((!isEarlierStateOfAttempt(current, recovery) && (isTerminal(current) || !hasSameUsageLimitRecoveryIdentity(current, recovery)))
      || current.resetAtMs !== recovery.resetAtMs
      || !matchesAuth(current.selectedAuth, recovery.selectedAuth)) return { status: 'superseded', reason: 'usage_limit_reset_wait_changed' };
  }

  // Scoped recovery qualifies the live loan in isCurrent, using the same picker as reopening.
  if (input.rawSession.id !== input.sessionId || input.rawSession.archivedAt != null) {
    return { status: 'superseded', reason: 'usage_limit_reset_session_unavailable' };
  }
  if (!input.scopedRequester && !matchesCurrentBinding(input.metadata, recovery.selectedAuth)) {
    return { status: 'superseded', reason: 'usage_limit_reset_binding_changed' };
  }
  if (input.rejectedInput) {
    const refusal = await readResetReadiness(input);
    if (refusal) return refusal;
    const released = await releaseRefusedSessionInput({
      token: input.credentials.token,
      sessionId: input.sessionId,
      refused: input.rejectedInput,
      isCurrent: input.isCurrent,
      signal: input.signal,
      recordLocalId: input.runtimeAuthRecovery?.recordLocalId,
    });
    if (released.status === 'superseded') return { status: 'superseded', reason: 'usage_limit_reset_refused_input_changed' };
    return { status: released.status === 'released' ? 'continued' : 'not_ready' };
  }

  const issue = input.rawSession.latestTurnStatus === 'failed'
    ? readLatestUsageLimitFailureIssue(input.rawSession) : null;
  if (!issue?.usageLimit) return { status: 'superseded', reason: 'usage_limit_reset_failed_turn_changed' };
  if (issue.usageLimit.recoverability === 'switch_account'
    || (issue.usageLimit.recoverability === 'manual' && input.readiness !== 'explicit_retry')) {
    return { status: 'superseded', reason: 'usage_limit_reset_manual_recovery_required' };
  }
  const fallbackAgentId = readUsageLimitIssueFingerprintAgentId(recovery.issueFingerprint);
  const fingerprint = buildUsageLimitIssueFingerprint(issue, fallbackAgentId);
  const owned = Boolean(recovery.runtimeAuthRecoveryAttemptId);
  const sameFailure = isSessionUsageLimitRecoveryForIssue(issue, recovery, fallbackAgentId);
  const legacyOwnedAttempt = owned && recovery.issueFingerprint === recovery.runtimeAuthRecoveryAttemptId;
  if (issue.occurredAt > recovery.armedAtMs || (!sameFailure && !legacyOwnedAttempt)) {
    return { status: 'superseded', reason: 'usage_limit_reset_failed_turn_changed' };
  }
  const interruptedOriginId = resolveUsageLimitContinuationOriginId(
    input.rawSession.latestTurnId, issue.agentTurnId, sameFailure ? recovery.issueFingerprint : null,
  );
  if (!interruptedOriginId) return { status: 'superseded', reason: 'usage_limit_reset_failed_turn_unidentified' };
  const refusal = await readResetReadiness(input);
  if (refusal) return refusal;
  // The wait may outlive a policy change. A failed policy read remains retryable
  // through the recovery scheduler rather than silently enabling continuation.
  // Off adds no prompt; the message that is already queued still starts a stopped Session.
  const resumePromptMode = input.requestedResumePromptMode
    ?? (currentParsed.success && currentParsed.data.resumePromptMode === 'off' ? 'off'
      : await input.resolveResumePromptMode?.() ?? recovery.resumePromptMode);
  const dispatcher = createConnectedServiceContinuationMessageDispatcher({ credentials: input.credentials,
    ...(input.scopedRequester ? { scopedRequester: input.scopedRequester } : {}),
    ...(input.machineAdmissionTransport ? { machineAdmissionTransport: input.machineAdmissionTransport } : {}) });
  const enqueued = await dispatcher.enqueueInterruptedOriginContinuation({
    sessionId: input.sessionId,
    attemptId: usageLimitContinuationAttemptId(recovery),
    interruptedOriginId,
    interruption: 'provider_failed_turn',
    resumePromptMode,
    customResumePrompt: input.customResumePrompt,
    ...(input.pendingQueueDeliveryTiming ? { pendingQueueDeliveryTiming: input.pendingQueueDeliveryTiming } : {}),
    recoveryKind: 'usage_limit',
    afterUsageLimitReset: true,
    ...(input.runtimeAuthRecovery ? { runtimeAuthRecovery: input.runtimeAuthRecovery } : {}),
    isCurrent: async ({ rawSession, metadata }) => {
      if (!(await input.isCurrent()) || rawSession.id !== input.sessionId || rawSession.latestTurnStatus !== 'failed'
        || rawSession.archivedAt != null || !metadata || rawSession.latestTurnId !== input.rawSession.latestTurnId) return false;
      const freshIssue = readLatestUsageLimitFailureIssue(rawSession);
      if (!freshIssue || !isSessionUsageLimitRecoveryForIssue(freshIssue, { issueFingerprint: fingerprint }, fallbackAgentId)
        || (!input.scopedRequester && !matchesCurrentBinding(metadata, recovery.selectedAuth))) return false;
      const source = issue.usageLimit?.connectedService;
      const freshSource = freshIssue.usageLimit?.connectedService;
      if (source?.serviceId !== freshSource?.serviceId || source?.profileId !== freshSource?.profileId
        || source?.groupId !== freshSource?.groupId) return false;
      const current = createStoredReadSchema(SessionUsageLimitRecoveryV1Schema).safeParse(metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]);
      return (!current.success && metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY] === undefined)
        || (current.success && (!isTerminal(current.data) || isEarlierStateOfAttempt(current.data, recovery)) && (input.requestedResumePromptMode !== undefined || resumePromptMode === 'off' || current.data.resumePromptMode !== 'off')
        && current.data.armedAtMs <= recovery.armedAtMs
        && (!current.data.runtimeAuthRecoveryAttemptId || current.data.runtimeAuthRecoveryAttemptId === recovery.runtimeAuthRecoveryAttemptId));
    },
  });
  if (enqueued.status !== 'enqueued') {
    if (!(await input.isCurrent())) return { status: 'superseded', reason: 'usage_limit_reset_attempt_changed' };
    if (enqueued.status === 'suppressed_newer_user_input') {
      return { status: 'suppressed', reason: 'usage_limit_reset_input_not_admitted' };
    }
    return { status: 'disabled', reason: resumePromptMode === 'off'
      ? 'usage_limit_reset_prompt_disabled' : 'usage_limit_reset_input_not_admitted' };
  }
  // Ordinary Pending admission owns activation, including adoption after a stale active projection.
  return { status: 'continued' };
}
