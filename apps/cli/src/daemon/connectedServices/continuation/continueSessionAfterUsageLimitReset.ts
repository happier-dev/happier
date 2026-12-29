import type { SessionPendingQueueDeliveryTiming } from '@happier-dev/protocol/account/settings/sessionPendingQueueDeliveryTiming';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import {
  SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY,
  SessionUsageLimitRecoveryV1Schema,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { buildUsageLimitIssueFingerprint, isSessionUsageLimitRecoveryForIssue } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { readUsageLimitIssueFingerprintAgentId } from '@/session/usageLimitRecoveryControls/readUsageLimitIssueFingerprintAgentId';
import { hasSameUsageLimitRecoveryIdentity } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { readLatestUsageLimitFailureIssue } from '@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue';
import { matchesCurrentBinding, resolveUsageLimitRecoverySelectedAuthFromIssue } from '@/session/usageLimitRecoveryControls/usageLimitRecoverySelectedAuth';

import type { CliActionMachineAdmissionTransport } from '@/session/actions/createCliActionExecutorFromCredentials';
import { usageLimitContinuationAttemptId } from './continuationLocalId';
import { createConnectedServiceContinuationMessageDispatcher } from './createConnectedServiceContinuationMessageDispatcher';
import { isCurrentUsageLimitRecoveryAccount } from '../runtimeAuth/isCurrentUsageLimitRecoveryAccount';
import type { ConnectedServiceRuntimeFailureClassification } from '../runtimeAuth/types';
import type { ConnectedServiceRuntimeBindingIdentity } from '../runtimeRegistry/target';
import type { ConnectedServiceAccountLimitAnswer } from '../quotas/ConnectedServiceQuotasCoordinator';

export type UsageLimitContinuationResult = Readonly<{
  status: 'continued' | 'suppressed' | 'disabled' | 'superseded' | 'not_ready' | 'reconnect_required';
}>;

export async function continueAccountQualifiedSessionAfterUsageLimitReset(input: Readonly<{
  continuation: Parameters<typeof continueSessionAfterUsageLimitReset>[0];
  classification: ConnectedServiceRuntimeFailureClassification;
  readAccount: () => Promise<Readonly<{ providerAccountId: string | null; providerOrganizationId?: string | null; requiresProviderOrganizationId?: boolean; credentialRevision: string | null }> | null>;
  readActiveBinding: () => ConnectedServiceRuntimeBindingIdentity | undefined;
}>): Promise<Readonly<{
  status: 'continuation_enqueued' | 'continuation_cancelled' | 'recovery_superseded' | 'not_ready' | 'reconnect_required';
  credentialRevision?: string | null;
}>> {
  let admittedCredentialRevision: string | null = null;
  const result = await continueSessionAfterUsageLimitReset({
    ...input.continuation,
    isCurrent: async () => {
      if (!(await input.continuation.isCurrent())) return false;
      const freshAccount = await input.readAccount();
      if (!freshAccount
        || !isCurrentUsageLimitRecoveryAccount({ classification: input.classification, ...freshAccount })
        || !(await input.continuation.isCurrent())) return false;
      admittedCredentialRevision = freshAccount.credentialRevision;
      return true;
    },
  });
  if (result.status === 'not_ready' || result.status === 'reconnect_required') {
    return { status: result.status };
  }
  if (result.status !== 'continued') {
    return result.status === 'suppressed' || result.status === 'disabled'
      ? { status: 'continuation_cancelled' }
      : { status: 'recovery_superseded' };
  }
  // The message is accepted: only the provider's answer settles the wait from here.
  // An incumbent may accept a refresh while Pending is being admitted. Capture its
  // settled binding now; an inactive session instead activates with the qualified row.
  return {
    status: 'continuation_enqueued',
    credentialRevision: input.readActiveBinding()?.credentialRevision ?? admittedCredentialRevision,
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

export async function continueSessionAfterUsageLimitReset(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  rawSession: RawSessionRecord;
  metadata: Record<string, unknown>;
  recovery: SessionUsageLimitRecoveryV1;
  resolveResumePromptMode?: () => Promise<SessionUsageLimitRecoveryV1['resumePromptMode']>;
  /** What the person chose with this Check now; the Home's copy of the wait may still show the earlier choice. */
  requestedResumePromptMode?: SessionUsageLimitRecoveryV1['resumePromptMode'];
  customResumePrompt?: string | null;
  pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
  readiness?: 'provider_ready';
  /** Before the reset the account itself decides; it is asked only while this Session still waits. */
  checkAccount?: () => Promise<ConnectedServiceAccountLimitAnswer>;
  nowMs: number;
  isCurrent: () => boolean | Promise<boolean>;
  /** Outside the daemon, the Session's own Machine transport. */
  machineAdmissionTransport?: CliActionMachineAdmissionTransport;
}>): Promise<UsageLimitContinuationResult> {
  const recovery = input.recovery;
  if (isTerminal(recovery) || !(await input.isCurrent())) return { status: 'superseded' };
  const currentValue = input.metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY];
  const currentParsed = createStoredReadSchema(SessionUsageLimitRecoveryV1Schema).safeParse(currentValue);
  if (currentValue !== undefined && !currentParsed.success) return { status: 'superseded' };
  if (currentParsed.success) {
    const current = currentParsed.data;
    if ((!isEarlierStateOfAttempt(current, recovery) && (isTerminal(current) || !hasSameUsageLimitRecoveryIdentity(current, recovery)))
      || current.resetAtMs !== recovery.resetAtMs
      || !matchesAuth(current.selectedAuth, recovery.selectedAuth)) return { status: 'superseded' };
  }

  const issue = input.rawSession.latestTurnStatus === 'failed'
    ? readLatestUsageLimitFailureIssue(input.rawSession) : null;
  if (!issue?.usageLimit || input.rawSession.id !== input.sessionId || input.rawSession.archivedAt != null
    || issue.usageLimit.recoverability === 'manual' || issue.usageLimit.recoverability === 'switch_account'
    || !matchesCurrentBinding(input.metadata, recovery.selectedAuth)) return { status: 'superseded' };
  const failedAuth = resolveUsageLimitRecoverySelectedAuthFromIssue({ issue, connectedServices: input.metadata.connectedServices ?? null });
  if (!failedAuth || !matchesAuth(failedAuth, recovery.selectedAuth)) return { status: 'superseded' };

  const fallbackAgentId = readUsageLimitIssueFingerprintAgentId(recovery.issueFingerprint);
  const fingerprint = buildUsageLimitIssueFingerprint(issue, fallbackAgentId);
  const owned = Boolean(recovery.runtimeAuthRecoveryAttemptId);
  const sameFailure = isSessionUsageLimitRecoveryForIssue(issue, recovery, fallbackAgentId);
  const legacyOwnedAttempt = owned && recovery.issueFingerprint === recovery.runtimeAuthRecoveryAttemptId;
  if (issue.occurredAt > recovery.armedAtMs || (!sameFailure && !legacyOwnedAttempt)) return { status: 'superseded' };
  const interruptedOriginId = issue.agentTurnId
    ?? input.rawSession.latestTurnId
    ?? (sameFailure ? recovery.issueFingerprint : null);
  if (!interruptedOriginId) return { status: 'superseded' };
  const dueAtMs = owned ? recovery.resetAtMs : recovery.nextCheckAtMs ?? recovery.resetAtMs
    ?? (recovery.status === 'paused' ? input.nowMs : null);
  if (input.checkAccount) {
    const answer = await input.checkAccount();
    if (answer === 'reconnect_required') return { status: answer };
    // An account that cannot report readiness and has no known reset needs user action.
    if (answer === 'cannot_check' && dueAtMs === null) return { status: 'suppressed' };
    if (answer !== 'ready') return { status: 'not_ready' };
  } else if (input.readiness !== 'provider_ready' && (dueAtMs === null || input.nowMs < dueAtMs)) return { status: 'not_ready' };
  // The wait may outlive a policy change. A failed policy read remains retryable
  // through the recovery scheduler rather than silently enabling continuation.
  // Off adds no prompt; the message that is already queued still starts a stopped Session.
  const resumePromptMode = input.requestedResumePromptMode
    ?? (currentParsed.success && currentParsed.data.resumePromptMode === 'off' ? 'off'
      : await input.resolveResumePromptMode?.() ?? recovery.resumePromptMode);
  const dispatcher = createConnectedServiceContinuationMessageDispatcher({ credentials: input.credentials,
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
    isCurrent: async ({ rawSession, metadata }) => {
      if (!(await input.isCurrent()) || rawSession.id !== input.sessionId || rawSession.latestTurnStatus !== 'failed'
        || rawSession.archivedAt != null || !metadata || rawSession.latestTurnId !== input.rawSession.latestTurnId) return false;
      const freshIssue = readLatestUsageLimitFailureIssue(rawSession);
      if (!freshIssue || !isSessionUsageLimitRecoveryForIssue(freshIssue, { issueFingerprint: fingerprint }, fallbackAgentId)
        || !matchesCurrentBinding(metadata, recovery.selectedAuth)) return false;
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
    if (!(await input.isCurrent())) return { status: 'superseded' };
    return { status: enqueued.status === 'suppressed_newer_user_input' ? 'suppressed' : 'disabled' };
  }
  // Ordinary Pending admission owns activation, including adoption after a stale active projection.
  return { status: 'continued' };
}
