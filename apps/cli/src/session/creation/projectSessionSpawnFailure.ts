import { MachinePoolCapacityWaitV1Schema } from '@happier-dev/protocol/machines/pools/capacityWaitV1';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { isConnectedServiceResumeUnreachableSpawnErrorDetail, isConnectedServiceUxDiagnosticSpawnErrorDetail, normalizeSpawnSessionErrorDetail, SessionCreationTerminalSpawnErrorDetailSchema, SessionSpawnLaunchErrorV1Schema, SPAWN_SESSION_ERROR_CODES, SPAWN_SESSION_ERROR_DETAIL_KINDS } from '@happier-dev/protocol/spawnSession';
import type { SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readSessionPreparationFailureCode, readSessionRuntimeFailureCause, readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { resolveAgentDisplayTitle } from '@/agent/catalog/agentDisplayTitle';
import { sanitizeConnectedServiceDiagnosticString } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceDiagnosticString';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { ProviderErrorCodeV1Schema, createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { readTeamCredentialLaunchFailureCode } from '@/session/services/sessionTeamCredentialLaunchError';
import { describeCallerLimitRefusal } from '@/providers/lifecycle/presentProviderCliRefusal';
import { describeOwnUnreadableKey } from '@/providers/lifecycle/describeOwnUnreadableKey';
import { REASONING_EFFORT_NOT_ALLOWED } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { CallerInputConstraintsV1, SpawnFailureV1 } from '@happier-dev/protocol';
import { SessionIdSchema } from '@happier-dev/protocol/sessions/idsV1';

type SpawnFailureInput = Readonly<{
  errorCode: string;
  errorMessage: unknown;
  agentId?: unknown;
  errorDetail?: unknown;
  requestId?: string;
  sessionId?: unknown;
  effectAttempted?: unknown;
  /** The caller's own limits, so its refusal can name what they allow. */
  callerInputConstraints?: CallerInputConstraintsV1;
}>;

/** Retain the daemon's typed cause and the Session identity it committed. */
export function projectSessionSpawnFailure(input: SpawnFailureInput): Extract<SessionSpawnNewResultV1, { type: 'error' }> {
  const result = classifySessionSpawnFailure(input);
  // These strict refusals name no Session.
  if ('details' in result || result.code === 'session_team_credential_binding_rejected') return result;
  const sessionId = SessionIdSchema.safeParse(input.sessionId);
  if (sessionId.success) return { ...result, sessionId: sessionId.data };
  return result.code === 'spawn_failed' && input.sessionId === undefined && input.effectAttempted === false
    ? { ...result, effectAttempted: false } : result;
}

function classifySessionSpawnFailure(input: SpawnFailureInput): Extract<SessionSpawnNewResultV1, { type: 'error' }> {
  if (input.errorCode === SPAWN_SESSION_ERROR_CODES.CANCELLED) return { type: 'error', code: 'cancelled', retryable: true };
  const capacityWait = MachinePoolCapacityWaitV1Schema.safeParse(input.errorDetail);
  if (capacityWait.success) return { type: 'error', code: 'waiting_for_capacity', retryable: true, details: capacityWait.data, effectAttempted: false };
  const normalized = normalizeSpawnSessionNonceResolution({ status: 'error', ...input });
  const creationFailure = SessionCreationTerminalSpawnErrorDetailSchema.safeParse(input.errorDetail);
  if (creationFailure.success && creationFailure.data.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.LAUNCH_ERROR
    && creationFailure.data.code === 'discussion_participant_launch_unavailable') {
    return { type: 'error', code: creationFailure.data.code, retryable: false, effectAttempted: false };
  }
  if (creationFailure.success && creationFailure.data.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.SESSION_CREATION_ACCESS_REFUSED) {
    return { type: 'error', code: creationFailure.data.code, retryable: false };
  }
  if (creationFailure.success && creationFailure.data.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.SESSION_CREATION_MANAGER_REFUSED) {
    const { refusal } = creationFailure.data;
    return { type: 'error', code: refusal.error, details: refusal, retryable: false, effectAttempted: false };
  }
  if (creationFailure.success && creationFailure.data.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.SESSION_CREATION_TEAM_CREDENTIAL_REFUSED) {
    const { code, reason } = creationFailure.data;
    return { type: 'error', code, reason, retryable: false };
  }
  if (creationFailure.success && creationFailure.data.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.SESSION_CREATION_MANAGED_TARGET_BUSY) {
    return { type: 'error', code: 'spawn_failed', retryable: true,
      launchError: { kind: 'launch_error', code: creationFailure.data.code,
        message: 'The shared sandbox already has a Session. Retry to acquire an available sandbox.' } };
  }
  if (creationFailure.success && creationFailure.data.kind === 'session_creation_currentness_unavailable') {
    const { kind: _kind, code, ...currentnessFailure } = creationFailure.data;
    return { type: 'error', code: 'spawn_failed', retryable: currentnessFailure.retryable,
      launchError: { kind: 'launch_error', code,
        message: typeof input.errorMessage === 'string' && input.errorMessage.trim()
          ? sanitizeConnectedServiceDiagnosticString(input.errorMessage)
          : 'Account encryption currentness is unavailable', currentnessFailure } };
  }
  if (isConnectedServiceUxDiagnosticSpawnErrorDetail(input.errorDetail)
    || isConnectedServiceResumeUnreachableSpawnErrorDetail(input.errorDetail)) {
    const diagnostic = input.errorDetail.uxDiagnostic;
    const reason = diagnostic.diagnostics?.reason;
    const cause = typeof reason === 'string' && reason !== 'spawn_preflight' && reason !== 'profile_action_required'
      ? sanitizeConnectedServiceDiagnosticString(reason) : '';
    return { type: 'error', code: 'spawn_failed', retryable: diagnostic.retryable,
      launchError: { kind: 'launch_error', code: diagnostic.code,
        uxDiagnostic: diagnostic,
        message: diagnostic.code === 'connected_service_credential_reconnect_required'
          ? 'Reconnect the selected Connected Account profile, then retry.'
          : `The selected Connected Account could not be prepared.${cause ? ` Reason: ${cause}.` : ''} Review Connected Accounts, then retry.` } };
  }
  if (normalized.status === 'error' && normalized.agentId
    && (normalized.errorCode === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING
      || normalized.errorCode === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT)) {
    const detail = normalized.errorDetail?.kind === 'launch_error' && normalized.errorDetail.code === normalized.errorCode
      ? normalized.errorDetail : undefined;
    return { type: 'error', code: normalized.errorCode, agentId: normalized.agentId, retryable: false,
      ...(normalized.errorCode === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT ? { launchError: {
        ...(detail ?? { kind: 'launch_error' as const, code: normalized.errorCode,
          message: `Sign in to the Agent "${normalized.agentId}" on the target Machine. If using Connected Accounts, select a Connected Account profile for this Session or recipe, or configure an Account default profile before retrying.` }),
        failureCause: { phase: 'authentication' as const,
          failureReason: 'authentication_required' as const,
          ...(input.requestId ? { requestId: input.requestId } : {}),
          ...detail?.failureCause },
      } } : {}),
    };
  }
  const nativeFailure = normalizeSpawnSessionErrorDetail(input.errorDetail);
  if (nativeFailure?.kind === 'provider_error') {
    const { providerError } = nativeFailure;
    const failureCause = readSessionRuntimeFailureCause(providerError, 'client_start');
    return { type: 'error', code: 'spawn_failed', retryable: providerError.retryable,
      providerError,
      launchError: { kind: 'launch_error', code: providerError.code,
        message: describeCallerLimitRefusal(providerError.code, input.callerInputConstraints)
          ?? describeOwnUnreadableKey(providerError) ?? providerError.code,
        ...(failureCause ? { failureCause } : {}) } };
  }
  const detail = SessionSpawnLaunchErrorV1Schema.safeParse(input.errorDetail);
  if (detail.success && detail.data.policyPath && (detail.data.code === SPAWN_SESSION_ERROR_CODES.PERMISSION_EXCEEDS_CEILING
    || detail.data.code === SPAWN_SESSION_ERROR_CODES.POLICY_DENIED_FIELD)) {
    return { type: 'error', code: detail.data.code, retryable: false, launchError: detail.data };
  }
  const nativeCode = nativeFailure?.kind === 'spawn_failure' ? nativeFailure.errno : undefined;
  let spawnFailure: SpawnFailureV1 | undefined;
  if (nativeFailure?.kind === 'spawn_failure') {
    const { kind: _kind, cwd: _cwd, ...cause } = nativeFailure;
    spawnFailure = cause;
  }
  // executeSpawnSessionRequest and launch-witness admission carry closed
  // preflight codes in the validation message. Preserve that exact code;
  // arbitrary daemon prose cannot become a public failure classification.
  const preparationCode = input.errorCode === SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED
    ? readTeamCredentialLaunchFailureCode(input.errorMessage) ?? readSessionPreparationFailureCode(input.errorMessage)
      ?? (input.errorMessage === 'team_credential_provider_binding_unavailable' ? input.errorMessage : null)
    : null;
  const fallback = SessionSpawnLaunchErrorV1Schema.safeParse({ kind: 'launch_error',
    code: input.errorCode === SPAWN_SESSION_ERROR_CODES.SPAWN_NO_PID ? input.errorCode
      : nativeCode ?? preparationCode ?? (input.errorCode || SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED),
    ...(spawnFailure ? { spawnFailure } : {}),
    message: typeof input.errorMessage === 'string' && input.errorMessage.trim()
      ? input.errorMessage : 'Session launch failed' });
  const causeCode = detail.success ? detail.data.failureCause?.code : undefined;
  const modelSelectionRequired = detail.success && detail.data.failureCause?.failureReason === 'model_selection_required';
  const hasSpecificCredentialRefusal = causeCode === 'credential_unavailable' && detail.success
    && detail.data.code !== SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK
    && detail.data.code !== SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED;
  // A generic credential cause still accompanies the owner's more specific refusal.
  const typedCauseCode = hasSpecificCredentialRefusal ? undefined : readTeamCredentialLaunchFailureCode(causeCode)
    ?? (readSessionStartupFailurePreview(causeCode) ? causeCode : undefined)
    ?? (modelSelectionRequired ? 'agent_startup_model_reconciliation_failed' : undefined);
  const code = typedCauseCode ?? (detail.success ? detail.data.code : nativeCode ?? preparationCode ?? input.errorCode);
  const hasModelSelectionGuidance = modelSelectionRequired && code === 'agent_startup_model_reconciliation_failed';
  if (code === 'agent_cli_not_runnable') {
    const title = typeof input.agentId === 'string' ? resolveAgentDisplayTitle(input.agentId) : null;
    return { type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { kind: 'launch_error', code, message: readSessionStartupFailurePreview(code, title)!,
        ...(detail.success && detail.data.failureCause ? { failureCause: detail.data.failureCause } : {}) } };
  }
  const providerCode = ProviderErrorCodeV1Schema.safeParse(code);
  const effortRefusal = code === REASONING_EFFORT_NOT_ALLOWED;
  // An unread Machine isolation policy is a Machine still starting: a later start can pass.
  const machineNotReady = detail.success && detail.data.agentIsolationRefusal?.reason === 'metadata_unavailable';
  const retryable = (detail.success ? detail.data.failureCause?.retryable : undefined) ?? (effortRefusal || hasModelSelectionGuidance || code === 'profile_launch_unavailable' || code === 'update_required' || code === 'team_credential_model_selection_required'
    || code === 'agent_isolation_unavailable' && !machineNotReady || code === 'credential_scope_denied' || code === 'plugin_code_unreadable' || code === 'role_policy_unenforceable' || code === 'SOURCE_RUNTIME_RELOAD_REQUIRED'
    || code === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired ? false
    : providerCode.success ? createProviderErrorV1(providerCode.data).retryable : true);
  return { type: 'error', code: 'spawn_failed', retryable,
    launchError: detail.success ? { ...detail.data, code,
      ...(hasModelSelectionGuidance || effortRefusal ? {
        message: readSessionStartupFailurePreview(code, typeof input.agentId === 'string' ? resolveAgentDisplayTitle(input.agentId) : null,
          detail.data.failureCause)!,
      } : {}) } : fallback.success ? fallback.data
      : { kind: 'launch_error', code: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, message: 'Session launch failed' } };
}
