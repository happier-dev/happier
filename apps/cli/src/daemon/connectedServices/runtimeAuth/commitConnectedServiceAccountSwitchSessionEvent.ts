import { DeferredGuestConnectedAccountRefusalSchema, type DeferredGuestConnectedAccountRefusal } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { buildAgentEventLocalId } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { normalizeConnectedServiceUxDiagnosticV1 } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import type { ConnectedServiceUxDiagnosticV1 } from '@happier-dev/protocol';

import { isBackgroundConnectedServiceSwitchReason } from '../connectedServiceSwitchEventVisibility';
import type { DaemonSessionMutationCustody } from '../usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';

type ConnectedServiceRuntimeSwitchSessionEvent = Readonly<{
  type: 'connected_service_account_switch' | 'connected_service_auth_group_switch';
  serviceId: string;
  groupId: string | null;
  fromGroupId?: string;
  fromProfileId: string | null;
  toProfileId: string | null;
  reason: string;
  mode: ConnectedServiceAccountSwitchMode;
  generation?: number;
}>;

type AnnouncedConnectedServiceSwitch = Pick<ConnectedServiceRuntimeSwitchSessionEvent, 'serviceId' | 'groupId' | 'toProfileId'>;

type ConnectedServiceRuntimeSwitchDeferralSessionEvent = Partial<AnnouncedConnectedServiceSwitch> & Readonly<{
  type: 'connected_service_account_switch_deferred';
  occurrenceId: string;
  policy: 'defer_until_turn_boundary' | 'defer_until_idle';
  awaitingBoundary: boolean;
  timeoutMs: number;
}>;

type ConnectedServiceRuntimeSwitchDeferralCompletionSessionEvent = Readonly<{
  type: 'connected_service_account_switch_deferral_completed';
  occurrenceId: string;
  policy: 'defer_until_turn_boundary' | 'defer_until_idle';
  reason: 'completed_at_boundary' | 'aborted_after_timeout' | 'switch_cancelled' | 'session_terminated' | 'daemon_shutdown';
}>;

type ConnectedServiceRuntimeSwitchDeferralSupersededSessionEvent = Partial<AnnouncedConnectedServiceSwitch> & Readonly<{
  type: 'connected_service_account_switch_deferral_superseded';
  occurrenceId: string;
  policy?: 'defer_until_turn_boundary' | 'defer_until_idle';
}>;

type ConnectedServiceRuntimeSwitchAttemptVerification = Readonly<{
  status: 'verified' | 'weakly_verified';
  reason?: string;
}>;

type ConnectedServiceRuntimeSwitchAttemptSessionEvent = Readonly<{
  type: 'connected_service_account_switch_attempt';
  ok: boolean;
  action: 'restart_requested' | 'hot_applied' | 'metadata_updated';
  rawReason?: string;
  reason?: TranscriptSwitchReason;
  attemptedContinuityMode?: 'hot_apply' | 'restart' | 'metadata_only' | 'credential_refresh';
  outcome?: 'succeeded' | 'failed' | 'observed' | 'scheduled_retry' | 'terminal';
  outcomeAction?: 'hot_applied' | 'restarted' | 'metadata_updated' | 'credential_refreshed' | 'none';
  errorCode: string | null;
  diagnostic?: ConnectedServiceUxDiagnosticV1;
  serviceId?: string;
  groupId?: string;
  groupGeneration?: number;
  sessionAdoption?: 'applied' | 'failed' | 'observed_only' | 'not_applicable';
  sessionAdoptedGeneration?: number;
  partialState: 'metadata_may_reference_new_binding' | 'runtime_auth_applied' | 'runtime_auth_partially_applied' | null;
  verificationByServiceId?: Readonly<Record<string, ConnectedServiceRuntimeSwitchAttemptVerification>>;
  guestSelectionRefusal?: DeferredGuestConnectedAccountRefusal;
}>;

type ConnectedServiceRuntimeStateSharingDegradedSessionEvent = Readonly<{
  type: 'provider_state_sharing_degraded';
  serviceId: string;
  requestedStateMode: string;
  effectiveStateMode: string;
  code: string;
  reason?: string;
}>;

type ConnectedServiceAccountSwitchMode = 'hot_apply' | 'restart_resume' | 'spawn_next_turn';

type TranscriptSwitchReason =
  | 'usage_limit'
  | 'soft_threshold'
  | 'auth_expired'
  | 'account_changed'
  | 'refresh_failure'
  | 'manual';

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseSwitchMode(value: unknown): ConnectedServiceAccountSwitchMode {
  switch (value) {
    case 'hot_apply':
    case 'restart_resume':
    case 'spawn_next_turn':
      return value;
    default:
      return 'restart_resume';
  }
}

function parseRuntimeSwitchEvent(value: unknown): ConnectedServiceRuntimeSwitchSessionEvent | null {
  const record = asRecord(value);
  if (
    !record
    || (
      record.type !== 'connected_service_account_switch'
      && record.type !== 'connected_service_auth_group_switch'
    )
  ) return null;
  const serviceId = typeof record.serviceId === 'string' ? record.serviceId.trim() : '';
  const rawGroupId = typeof record.groupId === 'string' ? record.groupId.trim() : '';
  const fromGroupId = typeof record.fromGroupId === 'string' ? record.fromGroupId.trim() : '';
  const rawFromProfileId = typeof record.fromProfileId === 'string' ? record.fromProfileId.trim() : '';
  const rawToProfileId = typeof record.toProfileId === 'string' ? record.toProfileId.trim() : '';
  const reason = typeof record.reason === 'string' ? record.reason.trim() : '';
  if (!serviceId || (!fromGroupId && !rawFromProfileId && !rawToProfileId) || !reason) return null;
  const rawGeneration = record.type === 'connected_service_auth_group_switch'
    ? record.toGeneration
    : record.generation;
  const generation = typeof rawGeneration === 'number' && Number.isFinite(rawGeneration)
    ? Math.max(0, Math.trunc(rawGeneration))
    : undefined;
  return {
    type: record.type,
    serviceId,
    groupId: rawGroupId || null,
    ...(fromGroupId ? { fromGroupId } : {}),
    fromProfileId: rawFromProfileId || null,
    toProfileId: rawToProfileId || null,
    reason,
    mode: parseSwitchMode(record.mode),
    ...(generation === undefined ? {} : { generation }),
  };
}

function isSameProfileRuntimeSwitchEvent(event: ConnectedServiceRuntimeSwitchSessionEvent): boolean {
  return Boolean(
    event.fromProfileId
    && event.toProfileId
    && event.fromProfileId === event.toProfileId,
  );
}

function parseDeferralPolicy(value: unknown): 'defer_until_turn_boundary' | 'defer_until_idle' | null {
  return value === 'defer_until_turn_boundary' || value === 'defer_until_idle' ? value : null;
}

/** Only a person's own choice names the account that waits. */
function readAnnouncedSwitch(record: Partial<Record<string, unknown>>): Partial<AnnouncedConnectedServiceSwitch> {
  const { serviceId, groupId, toProfileId } = record;
  return typeof serviceId === 'string' && serviceId ? {
    serviceId,
    groupId: typeof groupId === 'string' ? groupId : null,
    toProfileId: typeof toProfileId === 'string' ? toProfileId : null,
  } : {};
}

function parseRuntimeSwitchDeferralEvent(value: unknown): ConnectedServiceRuntimeSwitchDeferralSessionEvent | null {
  const record = asRecord(value);
  if (!record || record.type !== 'connected_service_account_switch_deferred' || typeof record.occurrenceId !== 'string') return null;
  const policy = parseDeferralPolicy(record.policy);
  if (!policy || typeof record.awaitingBoundary !== 'boolean') return null;
  const timeoutMs = typeof record.timeoutMs === 'number' && Number.isFinite(record.timeoutMs)
    ? Math.max(0, Math.trunc(record.timeoutMs))
    : 0;
  return {
    type: 'connected_service_account_switch_deferred',
    occurrenceId: record.occurrenceId,
    policy,
    awaitingBoundary: record.awaitingBoundary,
    timeoutMs,
    ...readAnnouncedSwitch(record),
  };
}

function parseRuntimeSwitchDeferralCompletionEvent(value: unknown): ConnectedServiceRuntimeSwitchDeferralCompletionSessionEvent | null {
  const record = asRecord(value);
  if (!record || record.type !== 'connected_service_account_switch_deferral_completed' || typeof record.occurrenceId !== 'string') return null;
  const policy = parseDeferralPolicy(record.policy);
  const reason =
    record.reason === 'completed_at_boundary'
    || record.reason === 'aborted_after_timeout'
    || record.reason === 'switch_cancelled'
    || record.reason === 'session_terminated'
    || record.reason === 'daemon_shutdown'
      ? record.reason
      : null;
  if (!policy || !reason) return null;
  return {
    type: 'connected_service_account_switch_deferral_completed',
    occurrenceId: record.occurrenceId,
    policy,
    reason,
  };
}

function parseRuntimeSwitchDeferralSupersededEvent(value: unknown): ConnectedServiceRuntimeSwitchDeferralSupersededSessionEvent | null {
  const record = asRecord(value);
  if (!record || record.type !== 'connected_service_account_switch_deferral_superseded' || typeof record.occurrenceId !== 'string') return null;
  const policy = parseDeferralPolicy(record.policy);
  return {
    type: 'connected_service_account_switch_deferral_superseded',
    occurrenceId: record.occurrenceId,
    ...(policy ? { policy } : {}),
    ...readAnnouncedSwitch(record),
  };
}

function parseRuntimeSwitchAttemptVerificationByServiceId(
  value: unknown,
): Readonly<Record<string, ConnectedServiceRuntimeSwitchAttemptVerification>> | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const parsed: Record<string, ConnectedServiceRuntimeSwitchAttemptVerification> = {};
  for (const [serviceId, rawVerification] of Object.entries(record)) {
    const normalizedServiceId = serviceId.trim();
    const verification = asRecord(rawVerification);
    if (!normalizedServiceId || !verification) continue;
    const status = verification.status === 'verified' || verification.status === 'weakly_verified'
      ? verification.status
      : null;
    if (!status) continue;
    const reason = typeof verification.reason === 'string' && verification.reason.trim()
      ? verification.reason.trim()
      : undefined;
    parsed[normalizedServiceId] = {
      status,
      ...(reason ? { reason } : {}),
    };
  }
  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

function parseAttemptedContinuityMode(value: unknown): ConnectedServiceRuntimeSwitchAttemptSessionEvent['attemptedContinuityMode'] | undefined {
  return value === 'hot_apply'
    || value === 'restart'
    || value === 'metadata_only'
    || value === 'credential_refresh'
      ? value
      : undefined;
}

function parseSwitchAttemptOutcome(value: unknown): ConnectedServiceRuntimeSwitchAttemptSessionEvent['outcome'] | undefined {
  return value === 'succeeded'
    || value === 'failed'
    || value === 'observed'
    || value === 'scheduled_retry'
    || value === 'terminal'
      ? value
      : undefined;
}

function parseSwitchAttemptOutcomeAction(value: unknown): ConnectedServiceRuntimeSwitchAttemptSessionEvent['outcomeAction'] | undefined {
  return value === 'hot_applied'
    || value === 'restarted'
    || value === 'metadata_updated'
    || value === 'credential_refreshed'
    || value === 'none'
      ? value
      : undefined;
}

function parseSwitchAttemptSessionAdoption(value: unknown): ConnectedServiceRuntimeSwitchAttemptSessionEvent['sessionAdoption'] | undefined {
  return value === 'applied'
    || value === 'failed'
    || value === 'observed_only'
    || value === 'not_applicable'
      ? value
      : undefined;
}

function parseNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

function parseRuntimeSwitchAttemptEvent(value: unknown): ConnectedServiceRuntimeSwitchAttemptSessionEvent | null {
  const record = asRecord(value);
  if (!record || record.type !== 'connected_service_account_switch_attempt') return null;
  if (typeof record.ok !== 'boolean') return null;
  const action = record.action === 'restart_requested'
    || record.action === 'hot_applied'
    || record.action === 'metadata_updated'
      ? record.action
      : null;
  if (!action) return null;
  const errorCode = typeof record.errorCode === 'string' && record.errorCode.trim()
    ? record.errorCode.trim()
    : null;
  const partialState = record.partialState === 'metadata_may_reference_new_binding'
    || record.partialState === 'runtime_auth_applied'
    || record.partialState === 'runtime_auth_partially_applied'
      ? record.partialState
      : null;
  const verificationByServiceId = parseRuntimeSwitchAttemptVerificationByServiceId(record.verificationByServiceId);
  const guestSelectionRefusal = DeferredGuestConnectedAccountRefusalSchema.safeParse(record.guestSelectionRefusal);
  const attemptedContinuityMode = parseAttemptedContinuityMode(record.attemptedContinuityMode);
  const outcome = parseSwitchAttemptOutcome(record.outcome);
  const outcomeAction = parseSwitchAttemptOutcomeAction(record.outcomeAction);
  const diagnostic = normalizeConnectedServiceUxDiagnosticV1(record.diagnostic);
  const serviceId = typeof record.serviceId === 'string' ? record.serviceId.trim() : '';
  const groupId = typeof record.groupId === 'string' ? record.groupId.trim() : '';
  const groupGeneration = parseNonNegativeInteger(record.groupGeneration);
  const sessionAdoption = parseSwitchAttemptSessionAdoption(record.sessionAdoption);
  const sessionAdoptedGeneration = parseNonNegativeInteger(record.sessionAdoptedGeneration);
  const rawReason = typeof record.reason === 'string' ? record.reason.trim() : '';
  const reason = rawReason ? mapSwitchReason(rawReason) : null;
  return {
    type: 'connected_service_account_switch_attempt',
    ok: record.ok,
    action,
    ...(rawReason ? { rawReason } : {}),
    ...(reason ? { reason } : {}),
    ...(attemptedContinuityMode ? { attemptedContinuityMode } : {}),
    ...(outcome ? { outcome } : {}),
    ...(outcomeAction ? { outcomeAction } : {}),
    errorCode,
    ...(diagnostic ? { diagnostic } : {}),
    ...(serviceId ? { serviceId } : {}),
    ...(groupId ? { groupId } : {}),
    ...(groupGeneration === undefined ? {} : { groupGeneration }),
    ...(sessionAdoption ? { sessionAdoption } : {}),
    ...(sessionAdoptedGeneration === undefined ? {} : { sessionAdoptedGeneration }),
    partialState,
    ...(verificationByServiceId ? { verificationByServiceId } : {}),
    ...(guestSelectionRefusal.success ? { guestSelectionRefusal: guestSelectionRefusal.data } : {}),
  };
}

function parseRuntimeStateSharingDegradedEvent(value: unknown): ConnectedServiceRuntimeStateSharingDegradedSessionEvent | null {
  const record = asRecord(value);
  if (!record || record.type !== 'provider_state_sharing_degraded') return null;
  const serviceId = typeof record.serviceId === 'string' ? record.serviceId.trim() : '';
  const requestedStateMode = typeof record.requestedStateMode === 'string' ? record.requestedStateMode.trim() : '';
  const effectiveStateMode = typeof record.effectiveStateMode === 'string' ? record.effectiveStateMode.trim() : '';
  const code = typeof record.code === 'string' ? record.code.trim() : '';
  if (!serviceId || !requestedStateMode || !effectiveStateMode || !code) return null;
  const reason = typeof record.reason === 'string' && record.reason.trim() ? record.reason.trim() : undefined;
  return {
    type: 'provider_state_sharing_degraded',
    serviceId,
    requestedStateMode,
    effectiveStateMode,
    code,
    ...(reason ? { reason } : {}),
  };
}

function mapSwitchReason(reason: string): TranscriptSwitchReason | null {
  switch (reason) {
    case 'usage_limit':
    case 'rate_limit':
    case 'capacity':
    case 'same_provider_account_exhausted':
      return 'usage_limit';
    case 'soft_threshold':
      return 'soft_threshold';
    case 'auth_expired':
    case 'auth_invalid':
    case 'account_disabled':
    case 'permission_denied':
      return 'auth_expired';
    case 'account_changed':
      return 'account_changed';
    case 'refresh_failed':
    case 'refresh_failure':
      return 'refresh_failure';
    case 'manual':
      return 'manual';
    default:
      return null;
  }
}

function buildSwitchAttemptEventId(attempt: ConnectedServiceRuntimeSwitchAttemptSessionEvent): string {
  return buildAgentEventLocalId('connected-service-account-switch-attempt', [
    attempt.ok ? 'ok' : 'failed',
    attempt.action,
    attempt.reason ?? attempt.rawReason ?? 'unknown',
    attempt.attemptedContinuityMode ?? 'unknown',
    attempt.outcome ?? 'unknown',
    attempt.outcomeAction ?? 'unknown',
    attempt.errorCode ?? 'none',
    ...(attempt.guestSelectionRefusal ? [String(attempt.guestSelectionRefusal.selectionUpdatedAt)] : []),
  ]);
}

function buildProviderStateSharingDegradedEventId(
  degraded: ConnectedServiceRuntimeStateSharingDegradedSessionEvent,
): string {
  return buildAgentEventLocalId('agent-state-sharing-degraded', [
    degraded.serviceId,
    degraded.requestedStateMode,
    degraded.effectiveStateMode,
    degraded.code,
    degraded.reason,
  ]);
}

function buildConnectedServiceAccountSwitchEventId(
  parsed: ConnectedServiceRuntimeSwitchSessionEvent,
  reason: TranscriptSwitchReason,
): string {
  const groupPart = parsed.groupId ?? 'direct';
  if (parsed.generation !== undefined) {
    return buildAgentEventLocalId('connected-service-account-switch', [
      parsed.serviceId,
      groupPart,
      parsed.generation,
    ]);
  }
  return buildAgentEventLocalId('connected-service-account-switch', [
    parsed.serviceId,
    groupPart,
    parsed.fromProfileId ?? 'none',
    parsed.toProfileId ?? 'none',
    reason,
    parsed.mode,
    ...(parsed.fromGroupId ? [parsed.fromGroupId] : []),
  ]);
}

async function commitConnectedServiceLifecycleEvent(params: Readonly<{
  mutationCustody: Pick<DaemonSessionMutationCustody, 'stageTranscriptEvent'>;
  sessionId: string;
  eventId: string;
  data: Record<string, unknown>;
}>): Promise<void> {
  await params.mutationCustody.stageTranscriptEvent({
    sessionId: params.sessionId,
    eventId: params.eventId,
    data: params.data,
  });
}

export async function commitConnectedServiceAccountSwitchSessionEvent(params: Readonly<{
  mutationCustody: Pick<DaemonSessionMutationCustody, 'stageTranscriptEvent'>;
  sessionId: string;
  event: unknown;
  onAccountSwitchPublished?: () => void;
}>): Promise<void> {
  const deferral = parseRuntimeSwitchDeferralEvent(params.event);
  if (deferral) {
    const eventId = buildAgentEventLocalId('connected-service-account-switch-deferral', [deferral.occurrenceId]);
    await commitConnectedServiceLifecycleEvent({
      mutationCustody: params.mutationCustody,
      sessionId: params.sessionId,
      eventId,
      data: {
        type: 'connected-service-account-switch-deferral',
        policy: deferral.policy,
        awaitingBoundary: deferral.awaitingBoundary,
        timeoutMs: deferral.timeoutMs,
        ...readAnnouncedSwitch(deferral),
      },
    });
    return;
  }

  const deferralCompletion = parseRuntimeSwitchDeferralCompletionEvent(params.event);
  if (deferralCompletion) {
    const eventId = buildAgentEventLocalId('connected-service-account-switch-deferral-completed', [
      deferralCompletion.occurrenceId,
      deferralCompletion.reason,
    ]);
    await commitConnectedServiceLifecycleEvent({
      mutationCustody: params.mutationCustody,
      sessionId: params.sessionId,
      eventId,
      data: {
        type: 'connected-service-account-switch-deferral-completed',
        policy: deferralCompletion.policy,
        reason: deferralCompletion.reason,
      },
    });
    return;
  }

  const superseded = parseRuntimeSwitchDeferralSupersededEvent(params.event);
  if (superseded) {
    const eventId = buildAgentEventLocalId('connected-service-account-switch-deferral-superseded', [superseded.occurrenceId]);
    await commitConnectedServiceLifecycleEvent({
      mutationCustody: params.mutationCustody,
      sessionId: params.sessionId,
      eventId,
      data: {
        type: 'connected-service-account-switch-deferral-superseded',
        ...(superseded.policy ? { policy: superseded.policy } : {}),
        ...readAnnouncedSwitch(superseded),
      },
    });
    return;
  }

  const attempt = parseRuntimeSwitchAttemptEvent(params.event);
  if (attempt) {
    if (isBackgroundConnectedServiceSwitchReason(attempt.rawReason ?? attempt.reason)) return;
    // The failed runner switch and the following pool reconciliation can report the same move.
    const terminalPoolSwitch = attempt.errorCode === 'restart_disallowed_by_execution_policy'
      && attempt.serviceId && attempt.groupId && attempt.groupGeneration !== undefined;
    const eventId = terminalPoolSwitch
      ? buildAgentEventLocalId('connected-service-account-switch-attempt', [
        attempt.errorCode,
        Buffer.from(JSON.stringify([attempt.serviceId, attempt.groupId, attempt.groupGeneration])).toString('base64url'),
      ])
      : buildSwitchAttemptEventId(attempt);
    await commitConnectedServiceLifecycleEvent({
      mutationCustody: params.mutationCustody,
      sessionId: params.sessionId,
      eventId,
      data: {
        type: 'connected-service-account-switch-attempt',
        ok: attempt.ok,
        action: attempt.action,
        ...(!terminalPoolSwitch && attempt.reason ? { reason: attempt.reason } : {}),
        ...(attempt.attemptedContinuityMode ? { attemptedContinuityMode: attempt.attemptedContinuityMode } : {}),
        ...(attempt.outcome ? { outcome: attempt.outcome } : {}),
        ...(attempt.outcomeAction ? { outcomeAction: attempt.outcomeAction } : {}),
        ...(attempt.errorCode ? { errorCode: attempt.errorCode } : {}),
        ...(attempt.diagnostic ? { diagnostic: attempt.diagnostic } : {}),
        ...(attempt.groupGeneration === undefined ? {} : { groupGeneration: attempt.groupGeneration }),
        ...(attempt.sessionAdoption ? { sessionAdoption: attempt.sessionAdoption } : {}),
        ...(attempt.sessionAdoptedGeneration === undefined ? {} : { sessionAdoptedGeneration: attempt.sessionAdoptedGeneration }),
        ...(attempt.partialState ? { partialState: attempt.partialState } : {}),
        ...(attempt.verificationByServiceId ? { verificationByServiceId: attempt.verificationByServiceId } : {}),
        ...(attempt.guestSelectionRefusal ? { guestSelectionRefusal: attempt.guestSelectionRefusal } : {}),
      },
    });
    return;
  }

  const degraded = parseRuntimeStateSharingDegradedEvent(params.event);
  if (degraded) {
    const eventId = buildProviderStateSharingDegradedEventId(degraded);
    await commitConnectedServiceLifecycleEvent({
      mutationCustody: params.mutationCustody,
      sessionId: params.sessionId,
      eventId,
      data: {
        type: 'agent-state-sharing-degraded',
        serviceId: degraded.serviceId,
        requestedStateMode: degraded.requestedStateMode,
        effectiveStateMode: degraded.effectiveStateMode,
        code: degraded.code,
        ...(degraded.reason ? { reason: degraded.reason } : {}),
      },
    });
    return;
  }

  const parsed = parseRuntimeSwitchEvent(params.event);
  if (parsed && isBackgroundConnectedServiceSwitchReason(parsed.reason)) return;
  const reason = parsed ? mapSwitchReason(parsed.reason) : null;
  if (!parsed || !reason) return;
  if (isSameProfileRuntimeSwitchEvent(parsed)) return;

  // Ids only: everyone the Session is shared with reads this, and the owner's App names its own accounts.
  await commitConnectedServiceLifecycleEvent({
    mutationCustody: params.mutationCustody,
    sessionId: params.sessionId,
    eventId: buildConnectedServiceAccountSwitchEventId(parsed, reason),
    data: {
      type: 'connected-service-account-switch',
      serviceId: parsed.serviceId,
      groupId: parsed.groupId,
      ...(parsed.fromGroupId ? { fromGroupId: parsed.fromGroupId } : {}),
      fromProfileId: parsed.fromProfileId,
      toProfileId: parsed.toProfileId,
      reason,
      mode: parsed.mode,
    },
  });
  params.onAccountSwitchPublished?.();
}
