import { isRpcError } from '../../rpc/errors.js';
import { readFiniteCommandFailureDetailsV1 } from '../operations/finiteCommandFailureV1.js';
import { isPluginError } from '../../plugins/errors.js';
import { readPluginActionError, readPluginActionFailureAuthorPayload } from '../../plugins/actions/invocation.js';
import { ApprovalRequestConflict, ApprovalRequestInvalid } from '../../approvals/creationErrors.js';
import { RegistryFetchErrorV1, RegistrySourceStatusV1Schema } from '../../registries/registryListV1.js';
import { readRegistrySourceUrlErrorCodeV1 } from '../../registries/registryRpcV1.js';
import { MemoryDocFailureV1 } from '../../prompts/library/memoryDocFailureV1.js';
import { ArtifactOrganizationMutationFailureV1, ArtifactOrganizationMutationFailureDetailsV1Schema } from '../../prompts/library/promptFolderActionSchemasV1.js';
import { PromptStackPreparationError } from '../../prompts/library/promptStackArtifactHeaderV1.js';
import { PROFILE_SECRET_PROMOTION_REQUIRED_V1 } from '../../profiles/profileRequirements.js';
import { SessionOrganizationContentUnavailableError } from '../../sessions/organization/content.js';
import { AccountRecipientKeyUnavailableError } from '../../teams/resourceRecipientKeyPreparationV1.js';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '../../account/encryptionMode.js';
import { AccountScopedContentRootRequiredError } from '../../crypto/accountScopedCipher.js';
import { PairingContentRelinkRequiredError } from '../../crypto/pairingProvisioning.js';
import { ActionCatalogUnavailableError } from '../actionCatalogFailure.js';
import { readRecord, hasOwn } from '../../inputs/inputRecords.js';
import { readSshCommandFailure, readRemoteEnrollmentCommandFailure, readHomeAuthorityMismatchFailure } from '../../ssh/commandFailure.js';
import { ActionOperationFailureV1Schema, ManagedAgentStartFailureDetailsV1Schema, ManagedControllerRequestFailureDetailsV1Schema, ManagedNativeFailureDetailsV1Schema, ManagedGuestHomeFailureDetailsV1Schema } from '../operations/v1.js';
import { SessionListUnavailableQueryV1Schema } from '../../sessions/listing/query.js';
import { ConnectedServicesDefaultUnavailableDetailsV1Schema } from '../../connect/connectedServiceUxDiagnostics.js';
import { isActionOutcomeUnknownErrorCodeV1, parseActionExecuteFailure, readActionFailureCauseV1,
  projectActionFailureCauseV1, readActionErrorCodeV1, readUnexpectedActionErrorDiagnosticV1, type ActionFailureCauseV1, type ActionExecuteFailure } from '../actionExecutionResult.js';
import { redactBugReportSensitiveText } from '../../bugs/reports/redaction.js';
import { ExternalActionAuthorizationRefusalPhaseSchema, HOME_AUTHORIZATION_FAILURE_PHASE_PREFIX_V1 } from '../externalActionAuthorizationRefusalPhase.js';
import { carryActionFailureDiagnostic, withActionFailureCauseDiagnostic } from './actionFailureDiagnostic.js';

/** Read the existing typed carrier, including old daemons' actionException details. */
export function readCarriedActionFailureCause(error: unknown): ActionFailureCauseV1 | undefined {
  try {
    const record: Readonly<Record<string, unknown>> = isPluginError(error) ? error.data : readRecord(error);
    if (record.failureCause !== undefined) return projectActionFailureCauseV1(record);
    // Observed on the loaded 0.2 daemon: details carries the same closed cause
    // with an actionException discriminator. No exception text enters this projection.
    const { kind, ...legacyCause } = readRecord(record.details);
    if (kind === 'actionException') {
      return readActionFailureCauseV1(legacyCause);
    }
  } catch { /* A diagnostic carrier accessor cannot replace the original Action failure. */ }
  return undefined;
}

export function normalizeActionExecutorThrownError(error: unknown, phase?: string, fallbackErrorCode: ActionExecuteFailure['errorCode'] = 'action_failed'): Readonly<{ errorCode: string; error: string; requestId?: string; details?: unknown; failureCause: ActionFailureCauseV1; effectAttempted?: boolean }> {
  // An adapter may retain a child's public failure as its standard Error cause.
  // Raw exception causes never acquire the public Action contract implicitly.
  let carried = parseActionExecuteFailure(error);
  const codeWrapper = carried && Object.keys(carried).every(key => key === 'ok' || key === 'errorCode' || key === 'error');
  if (error instanceof Error && (!carried || codeWrapper)) {
    try {
      const child = parseActionExecuteFailure(error.cause);
      if (child && (!carried || carried.errorCode === child.errorCode)) carried = child;
    }
    catch { /* A private cause accessor cannot replace the original failure. */ }
  }
  const failure = carried ?? classifyActionExecutorThrownError(error, fallbackErrorCode, phase);
  const failureCause = readCarriedActionFailureCause(error) ?? failure.failureCause ?? projectActionFailureCauseV1(error, phase);
  const prefix = HOME_AUTHORIZATION_FAILURE_PHASE_PREFIX_V1;
  const closedPhase = failureCause.phase.startsWith(prefix)
    ? ExternalActionAuthorizationRefusalPhaseSchema.safeParse(failureCause.phase.slice(prefix.length))
    : undefined;
  // The Home phase is a closed diagnostic. An exact match excludes free-form text
  // under the authorization label, which still goes through secret redaction.
  const message = closedPhase?.success
    && failure.error === `action_forbidden (home_signed_authorization_rejected:${closedPhase.data})`
    ? failure.error : redactBugReportSensitiveText(failure.error);
  // Native Action adapters spread these fields into a failure; terminal projection removes the sidecar.
  const normalized = withActionFailureCauseDiagnostic({ ...failure, error: message, failureCause }, error, phase ?? 'dispatch');
  return carryActionFailureDiagnostic(normalized, normalized, { enumerable: true });
}

function classifyActionExecutorThrownError(
  error: unknown,
  fallbackErrorCode: ActionExecuteFailure['errorCode'],
  phase?: string,
): Pick<ActionExecuteFailure, 'errorCode' | 'error' | 'details' | 'effectAttempted' | 'failureCause'> {
  // The host classifier already decided this code is public. Fill an absent
  // diagnostic code from that decision without re-reading the raw exception code.
  const withClassifiedCause = (failure: Pick<ActionExecuteFailure, 'errorCode' | 'error' | 'details'>) => {
    const cause = projectActionFailureCauseV1(error, phase);
    return { ...failure, failureCause: cause.errorCode === null
      ? readActionFailureCauseV1({ ...cause, errorCode: failure.errorCode }) : cause };
  };
  if (error instanceof ActionCatalogUnavailableError) return { errorCode: error.code, error: error.code };
  if (error instanceof ApprovalRequestInvalid || error instanceof ApprovalRequestConflict)
    return withClassifiedCause({ errorCode: error.code, error: error.code, ...(error.details ? { details: error.details } : {}) });
  const registrySourceUrlErrorCode = readRegistrySourceUrlErrorCodeV1(error);
  if (registrySourceUrlErrorCode) return { errorCode: registrySourceUrlErrorCode, error: registrySourceUrlErrorCode };
  if (error instanceof RegistryFetchErrorV1) {
    const status = RegistrySourceStatusV1Schema.safeParse(error.status);
    if (status.success && status.data.state !== 'ok') {
      return { errorCode: status.data.state, error: status.data.state, details: { registryStatus: status.data } };
    }
  }
  if (error instanceof MemoryDocFailureV1) {
    return { errorCode: error.code, error: error.message,
      ...(error.details === undefined ? {} : { details: error.details }) };
  }
  if (error instanceof ArtifactOrganizationMutationFailureV1) {
    return { errorCode: error.code, error: error.message,
      details: ArtifactOrganizationMutationFailureDetailsV1Schema.parse(error.details) };
  }
  if (error instanceof PromptStackPreparationError) {
    return { errorCode: error.code, error: error.message };
  }
  if (error instanceof SessionOrganizationContentUnavailableError) {
    return { errorCode: error.code, error: error.message };
  }
  if (error instanceof AccountRecipientKeyUnavailableError) {
    return withClassifiedCause({ errorCode: error.code, error: error.code, details: { reason: error.reason } });
  }
  if (error instanceof AccountScopedContentRootRequiredError || error instanceof PairingContentRelinkRequiredError) {
    return withClassifiedCause({ errorCode: error.code, error: error.code });
  }
  const pluginFailure = readPluginActionError(error);
  if (pluginFailure) {
    const { diagnostics: _diagnostics, effectAttempted, ...authorPayload } = readPluginActionFailureAuthorPayload(pluginFailure.data);
    return { errorCode: pluginFailure.code, error: pluginFailure.message,
      ...(effectAttempted === undefined ? {} : { effectAttempted }),
      details: { name: 'PluginError', code: pluginFailure.code, message: pluginFailure.message,
        retryable: pluginFailure.retryable, ...authorPayload } };
  }
  const errorRecord = readRecord(error);
  if (errorRecord.code === PROFILE_SECRET_PROMOTION_REQUIRED_V1.code) {
    return withClassifiedCause({ errorCode: PROFILE_SECRET_PROMOTION_REQUIRED_V1.code, error: PROFILE_SECRET_PROMOTION_REQUIRED_V1.message });
  }
  if (errorRecord.code === 'action_account_scope_changed') {
    return { errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
  }
  if (errorRecord.code === ACCOUNT_MODE_DOWNGRADE_UNVERIFIED) {
    const resourceKind = readRecord(errorRecord.details).resourceKind;
    return withClassifiedCause({ errorCode: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED, error: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED,
      ...(resourceKind === 'session' ? { details: { resourceKind } } : {}) });
  }
  const authorityFailure = readHomeAuthorityMismatchFailure(errorRecord.code, errorRecord.message);
  if (authorityFailure) return withClassifiedCause({ errorCode: authorityFailure.code, error: authorityFailure.message,
    ...(authorityFailure.details ? { details: authorityFailure.details } : {}) });
  const sshFailure = readSshCommandFailure(errorRecord.code, errorRecord.message);
  if (sshFailure) return withClassifiedCause({ errorCode: sshFailure.code, error: sshFailure.message });
  const enrollmentFailure = readRemoteEnrollmentCommandFailure(errorRecord.code, errorRecord.message);
  if (enrollmentFailure) {
    const nativeDetails = !enrollmentFailure.details ? ManagedNativeFailureDetailsV1Schema.safeParse(errorRecord.details) : null;
    const enrollmentDetails = enrollmentFailure.details ?? (nativeDetails?.success ? nativeDetails.data : undefined);
    return withClassifiedCause({ errorCode: enrollmentFailure.code, error: enrollmentFailure.message,
      ...(enrollmentDetails ? { details: enrollmentDetails } : {}) });
  }
  const rawDetails = errorRecord.details;
  if (isRpcError(error)) {
    const finite = readFiniteCommandFailureDetailsV1(error.rpcErrorCode, rawDetails);
    if (finite) return { errorCode: error.rpcErrorCode, error: error.rpcErrorCode, details: finite };
  }
  const details = rawDetails && typeof rawDetails === 'object'
    && Object.hasOwn(rawDetails, 'spawnResponse')
    && typeof (rawDetails as { spawnNonce?: unknown }).spawnNonce === 'string'
    && (rawDetails as { spawnNonce: string }).spawnNonce.trim().length > 0
    ? { spawnNonce: (rawDetails as { spawnNonce: string }).spawnNonce.trim(), accepted: true as const }
    : undefined;
  const rawCodes = [errorRecord.code, errorRecord.errorCode]
    .map((value) => (typeof value === 'string' ? String(value).trim() : ''))
    .filter((value) => value.length > 0);
  if (rawCodes.includes('connected_services_default_unavailable')) {
    const defaultDetails = ConnectedServicesDefaultUnavailableDetailsV1Schema.safeParse(rawDetails);
    if (defaultDetails.success) return withClassifiedCause({ errorCode: 'connected_services_default_unavailable',
      error: defaultDetails.data.reason, details: defaultDetails.data });
    return withClassifiedCause({ errorCode: 'connected_services_default_unavailable', error: 'connected_services_default_unavailable' });
  }
  const managedRequest = ManagedControllerRequestFailureDetailsV1Schema.safeParse(rawDetails);
  if (managedRequest.success && (!managedRequest.data.code || rawCodes.includes(managedRequest.data.code))) {
    const code = managedRequest.data.code ?? rawCodes[0] ?? 'managed_controller_request_failed';
    return withClassifiedCause({ errorCode: code, error: code, details: managedRequest.data });
  }
  if (ManagedControllerRequestFailureDetailsV1Schema.shape.kind.safeParse(readRecord(rawDetails).kind).success) {
    const code = rawCodes[0] ?? 'managed_controller_request_failed';
    return { errorCode: code, error: code };
  }
  const managedNative = ManagedNativeFailureDetailsV1Schema.safeParse(rawDetails);
  if (managedNative.success && rawCodes[0]) {
    return withClassifiedCause({ errorCode: rawCodes[0], error: rawCodes[0], details: managedNative.data });
  }
  if (ManagedNativeFailureDetailsV1Schema.shape.kind.safeParse(readRecord(rawDetails).kind).success) {
    const code = rawCodes[0] ?? 'action_failed';
    return { errorCode: code, error: code };
  }
  if (rawCodes[0] && (readRecord(rawDetails).kind === 'managedBootstrap' || readRecord(rawDetails).kind === 'managedService' || readRecord(rawDetails).kind === 'managedAgentIsolation'
    || ManagedGuestHomeFailureDetailsV1Schema.shape.kind.safeParse(readRecord(rawDetails).kind).success
    || ManagedAgentStartFailureDetailsV1Schema.shape.kind.safeParse(readRecord(rawDetails).kind).success)) {
    const failure = ActionOperationFailureV1Schema.safeParse({ errorCode: rawCodes[0], error: rawCodes[0], details: rawDetails });
    if (failure.success) {
      const details = failure.data.details;
      if (details && 'kind' in details && details.kind === 'managedService' && 'stderrTail' in details) {
        return withClassifiedCause({ ...failure.data, details: { ...details, stderrTail: redactBugReportSensitiveText(details.stderrTail) } });
      }
      return withClassifiedCause(details && 'kind' in details && details.kind === 'managedAgentIsolation' && details.phase === 'machines.agentIsolation.set'
        ? { ...failure.data, error: `Agent isolation requires a fresh review (reviewed metadata version ${details.expectedMetadataVersion}, current ${details.metadataVersion}). Review the Machine's Agent isolation settings before applying.` }
        : failure.data);
    }
    if (rawCodes[0] === 'bootstrap_effect_unconfirmed' && readRecord(rawDetails).kind === 'managedBootstrap') {
      return withClassifiedCause({ errorCode: rawCodes[0], error: rawCodes[0] });
    }
    return { errorCode: rawCodes[0], error: rawCodes[0] };
  }
  // Closed native bootstrap reasons remain useful without a vendor error body.
  if (errorRecord.code === 'native_resource_unavailable' || errorRecord.code === 'native_action_failed'
    || errorRecord.code === 'native_ssh_host_key_unavailable' || errorRecord.code === 'host_key_evidence_mismatch'
    || errorRecord.code === 'invalid_trusted_host_key' || errorRecord.code === 'trusted_host_key_mismatch') {
    return withClassifiedCause({ errorCode: errorRecord.code, error: errorRecord.code });
  }
  const sessionListUnavailable = SessionListUnavailableQueryV1Schema.safeParse(rawDetails);
  if (sessionListUnavailable.success && rawCodes.includes(sessionListUnavailable.data.code)) {
    return {
      errorCode: sessionListUnavailable.data.code,
      error: sessionListUnavailable.data.code,
      details: sessionListUnavailable.data,
      failureCause: { ...projectActionFailureCauseV1(error, phase), errorCode: sessionListUnavailable.data.code },
    };
  }
  const protocolCode = readActionErrorCodeV1(error);
  const normalizedCode = isActionOutcomeUnknownErrorCodeV1(protocolCode) ? 'outcome_unknown'
    : protocolCode && ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT'].includes(protocolCode)
      ? 'server_unreachable'
      // Ordinary exceptions can carry vendor codes; only the closed native
      // classifier or a typed failure above can give them public authority.
      : error instanceof Error && !isRpcError(error) ? readUnexpectedActionErrorDiagnosticV1(error).errorCode : protocolCode;
  // A runtime carrier authors the public cause. Its raw exception prose stays private.
  const message = hasOwn(readRecord(errorRecord.failureCause), 'actionCause')
    ? ''
    : error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : typeof errorRecord.message === 'string'
          ? String(errorRecord.message)
          : typeof errorRecord.errorMessage === 'string'
            ? String(errorRecord.errorMessage)
            : typeof errorRecord.error === 'string'
              ? String(errorRecord.error)
              : '';

  if (normalizedCode) {
    return {
      errorCode: normalizedCode,
      error: message || normalizedCode,
      ...(details === undefined ? {} : { details }),
      ...(isRpcError(error) && typeof errorRecord.effectAttempted === 'boolean' ? { effectAttempted: errorRecord.effectAttempted } : {}),
    };
  }
  return {
    errorCode: fallbackErrorCode,
    error: message || fallbackErrorCode,
    ...(details ? { details } : {}),
  };
}
