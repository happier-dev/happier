import { readPersonalConnectedAccountMachineRefusal } from '../connectedAccountMachinePlacement';
import { readUnavailableBindingTarget } from '../purposeBindings/ConnectedAccountPurposeBindingOwner';
import { groupHasEnabledMember } from './groupHasEnabledMember';
import { readActiveConnectedAccountPoolMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { TEAM_CREDENTIAL_ACCESS_REMOVED_CODE_V1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES, ConnectedServiceUxDiagnosticCodeV1Schema } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import type {
  SessionConnectedServiceAuthSwitchContinuationV1,
  SessionConnectedServiceAuthSwitchErrorCode,
} from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { ConnectedAccountServiceKeySchema, ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { ConnectedServiceCredentialRevisionV1Schema, isConnectedServiceCredentialHealthStatusReconnectRequired, isConnectedServiceCredentialHealthStatusUsable, normalizeConnectedServiceCredentialHealthStatus } from '@happier-dev/protocol/connect/connected-service-schemas';
import { ConnectedServiceMaterializationIdentityV1Schema } from '@happier-dev/protocol/sessions/metadata/connectedServiceMaterializationIdentityV1';
import type { ConnectedServiceUxDiagnosticV1, ConnectedServiceBindingsV2, ConnectedAccountServiceKey, ConnectedServiceMaterializationIdentityV1, QualifiedConnectedAccountGroupV4, QualifiedConnectedAccountProfileV4, SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';

import type { CatalogAgentId, ConnectedServiceResumeContinuityDiagnostics } from '@/agent/catalog/types';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { resolveExclusiveSessionAccountSwitch } from './resolveExclusiveSessionAccountSwitch';
import { resolveTrackedSessionCatalogAgentId } from '@/daemon/sessions/resolveTrackedSessionCatalogAgentId';
import type { TrackedSession } from '@/daemon/types';
import { usesBrokeredTeamModel } from '@/daemon/processSupervision/sparedHeldAgents';
import type { PlannedRunnerRestartNotSignaledReason } from '@/daemon/plannedRunnerRestart/types';
import {
  SessionRunnerRestartAdmissionBusyError,
  SessionRunnerRestartAdmissionUnsupportedError,
  type SessionRunnerRestartAdmissionRelease,
} from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import { SessionTranscriptRuntimeUnavailableError } from '@/session/transport/rpc/localSessionRpcChannel';
import type { ConnectedServiceContinuationOutcome } from '../continuation/createConnectedServiceContinuationMessageDispatcher';
import type { ConnectedServiceAccountTransitionVerificationResult } from '../runtimeAuth/types';
import { buildConnectedServiceUxDiagnostic } from '@/daemon/connectedServices/diagnostics/connectedServiceUxDiagnostics';
import {
  HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
  readConnectedServiceChildSelectionsFromEnv,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { resolveTrackedConnectedServiceBindingsRaw } from '@/daemon/connectedServices/trackedSessionConnectedServiceBindings';
import {
  generateConnectedServiceMaterializationIdentityV1,
  readConnectedServiceMaterializationIdentityFromSpawnOptions,
} from '@/daemon/connectedServices/materialization/identity';
import {
  collectBlockingConnectedServicesMaterializationDiagnostics,
  type ConnectedServicesMaterializationDiagnostic,
} from '@/daemon/connectedServices/materialization/materializer';

import {
  resolveConnectedServiceSessionAuthSwitchActor,
  type ConnectedServiceSessionAuthSwitchActor,
  type ConnectedServiceSessionAuthSwitchCore,
  type ConnectedServiceSessionAuthSwitchReason,
} from '../runtimeAuth/connectedServiceSessionAuthSwitchCore';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@happier-dev/protocol/rpcErrors';
import { shouldCommitAutomaticGroupApplySessionEvent } from '../runtimeAuth/automaticGroupApplySessionEvents';
import { sanitizeConnectedServiceDiagnosticString } from '../runtimeAuth/sanitizeConnectedServiceDiagnosticString';
import { isRetryableConnectedServiceCredentialApplyFailure, readConnectedServiceAuthGenerationApplyFailure } from '../runtimeAuth/connectedServiceAuthGenerationApplyFailure';
import type { SessionConnectedServiceAuthSwitchServiceResult } from './sessionConnectedServiceAuthHotApply';
import type { ConnectedServiceRuntimeTarget } from '../runtimeRegistry/target';
import type { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import type { ConnectedServiceTransitionLockMode } from './locking/connectedServiceTransitionLockMode';
import { runSerializedConnectedServiceTransition } from './locking/runSerializedConnectedServiceTransition';
import { buildConnectedServiceSwitchContinuationAttemptId } from './buildConnectedServiceSwitchContinuationAttemptId';
import { resolveTrackedConnectedServiceVendorResumeId } from './resolveTrackedConnectedServiceSwitchContinuityContext';
import {
  ConnectedServiceSwitchDeferralConflictError,
  withConnectedServiceRunnerHold,
  type ConnectedServiceSwitchDeferralQueue,
} from './connectedServiceSwitchDeferralQueue';
import { readConnectedServiceAccountSwitchTiming } from '../catalogHooks';
import { normalizeSwitchTarget } from './targets';
import { isConnectedServiceRestartSignalStaleProcessError } from './requestConnectedServiceSessionRestartSignal';
import { resolveSwitchUxDiagnosticSource } from './resolveSwitchUxDiagnosticSource';
import {
  resolveFailedSwitchAttemptEventProjection,
  resolveFailedSwitchAttemptPartialState,
} from './events/resolveFailedSwitchAttemptEventProjection';
import {
  type AcceptedConnectedServiceAccountVerification,
  type AcceptedConnectedServiceAccountVerificationByServiceId,
} from '../accountTransitions/acceptedConnectedServiceAccountVerification';
import {
  runPostSwitchVerification,
  type RuntimeAuthSelectionsByServiceId,
} from './verification/runPostSwitchVerification';
import type { ConnectedServiceQualifiedAuthGroupApi } from '../resolveConnectedServiceAuthForSpawn';
import { resolveCatalogAgentConnectedAccountServiceIds } from '@/agent/catalog/registry';
import { readMaterializedApplicationTargets } from './materializedApplicationTargets';
import type { ConnectedServiceMaterializedTargetsByServiceId } from './connectedServiceAuthSwitchOutcome';

type ConnectedServiceId = ConnectedAccountServiceKey;

type ConnectedServiceBinding = ConnectedServiceBindingsV2['bindingsByServiceId'][string];
type SessionConnectedServiceAuthSwitchFailure = Extract<
  SessionConnectedServiceAuthSwitchResult,
  Readonly<{ ok: false }>
>;
type SessionConnectedServiceAuthSwitchPostSwitchOutcome = Readonly<{
  failure: SessionConnectedServiceAuthSwitchFailure | null;
  verificationByServiceId?: AcceptedConnectedServiceAccountVerificationByServiceId;
}>;

function spreadPostSwitchVerification(
  outcome: Pick<SessionConnectedServiceAuthSwitchPostSwitchOutcome, 'verificationByServiceId'>,
): Readonly<{ verificationByServiceId?: AcceptedConnectedServiceAccountVerificationByServiceId }> {
  return outcome.verificationByServiceId && Object.keys(outcome.verificationByServiceId).length > 0
    ? { verificationByServiceId: outcome.verificationByServiceId }
    : {};
}

function mergePostSwitchVerification(
  target: AcceptedConnectedServiceAccountVerificationByServiceId,
  outcome: Pick<SessionConnectedServiceAuthSwitchPostSwitchOutcome, 'verificationByServiceId'>,
): void {
  if (!outcome.verificationByServiceId) return;
  Object.assign(target, outcome.verificationByServiceId);
}
type PublicConnectedServiceResumeContinuityDiagnostics = Pick<
  ConnectedServiceResumeContinuityDiagnostics,
  'requestedStateMode' | 'effectiveStateMode' | 'reachabilityMissReason'
>;
type PreviousConnectedServiceChildSelection =
  NonNullable<ReturnType<typeof readConnectedServiceChildSelectionsFromEnv>> extends ReadonlyMap<string, infer V>
    ? V
    : never;
type NextConnectedServiceChildSelection =
  | Readonly<{
      kind: 'profile';
      serviceId: ConnectedServiceId;
      profileId: string;
      credentialRevision?: string;
    }>
  | Readonly<{
      kind: 'group';
      serviceId: ConnectedServiceId;
      groupId: string;
      activeProfileId: string;
      fallbackProfileId: string;
      generation: number;
      credentialRevision?: string;
    }>;

type ConnectedServiceAccountSwitchMode = 'hot_apply' | 'restart_resume' | 'spawn_next_turn';
export type SessionConnectedServiceRuntimeAuthSelectionMaterializerMode = 'apply' | 'preflight';
export type ConnectedServiceRuntimeAuthApplyReason =
  | ConnectedServiceSessionAuthSwitchReason
  | 'usage_limit'
  | 'soft_threshold'
  | 'same_provider_account_exhausted'
  | 'auth_expired'
  | 'account_changed'
  | 'refresh_failed'
  | 'diagnostic';
type ConnectedServiceSwitchAttemptAction = 'restart_requested' | 'hot_applied' | 'metadata_updated';
type ConnectedServiceSwitchAttemptPublicReason = Exclude<ConnectedServiceRuntimeAuthApplyReason, 'diagnostic'>;

export type { SessionConnectedServiceAuthSwitchErrorCode } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';

export type SessionConnectedServiceAuthSwitchDiagnostics = Readonly<{
  failurePhase?:
    | 'session_lookup'
    | 'agent_validation'
    | 'normalization'
    | 'continuity'
    | 'materialization'
    | 'metadata'
    | 'restart'
    | 'hot_apply'
    | 'post_switch_verification'
    | 'recover'
    | 'reconciliation';
  retryable?: boolean;
  restartRefusalReason?: PlannedRunnerRestartNotSignaledReason;
  verification?: Readonly<{
    expectedProviderAccountId?: string | null;
    actualProviderAccountId?: string | null;
    reason?: string;
    errorClassification?: unknown;
  }>;
  continuity?: PublicConnectedServiceResumeContinuityDiagnostics;
  uxDiagnostic?: ConnectedServiceUxDiagnosticV1;
  attemptedAction?: ConnectedServiceSwitchAttemptAction;
  application?: SessionConnectedServiceAuthSwitchApplicationState;
  rollback?: SessionConnectedServiceAuthSwitchRollbackDiagnostic;
  accountSettingsFreshness?: Readonly<{
    requestedVersion: number | null;
    status: 'succeeded' | 'failed';
    error?: string;
  }>;
  underlyingError?: string;
  serviceResultsByServiceId?: Readonly<Record<string, SessionConnectedServiceAuthSwitchServiceResult>>;
  actionRequired?: Readonly<{
    kind: 'reconnect_profile';
    profileId: string;
    healthStatus: 'needs_reauth';
  }>;
}>;

export type SessionConnectedServiceAuthSwitchApplicationState = Readonly<{
  status:
    | 'hot_apply_failed'
    | 'restart_failed'
    | 'recover_failed'
    | 'hot_apply_succeeded_but_recovery_failed'
    | 'partial_applied_pending_reconciliation';
  phase: 'hot_apply' | 'restart' | 'recover';
  actor: ConnectedServiceSessionAuthSwitchActor;
  reason: ConnectedServiceSessionAuthSwitchReason;
}>;

export type SessionConnectedServiceAuthSwitchRollbackDiagnostic = Readonly<{
  status: 'bindings_rollback_failed' | 'post_apply_commit_failed';
  pendingReconciliation: true;
}>;

export type SessionConnectedServiceSwitchContinuity =
  | Readonly<{ mode: 'restart_rematerialize'; warnings?: readonly string[] }>
  | Readonly<{ mode: 'hot_apply'; warnings?: readonly string[] }>
  | Readonly<{
      mode: 'unsupported';
      errorCode: Extract<
        SessionConnectedServiceAuthSwitchErrorCode,
        | 'provider_state_sharing_required'
        | 'provider_state_sharing_unavailable'
        | 'provider_state_sharing_settings_unavailable'
        | 'provider_session_state_unavailable_for_resume'
        | 'continuity_unsupported'
        | 'unsupported_service'
      >;
      warnings?: readonly string[];
      diagnostics?: ConnectedServiceResumeContinuityDiagnostics;
    }>;

export type SessionConnectedServiceAuthSwitchResult =
  | Readonly<{
      ok: true;
      action: 'unchanged' | 'restart_requested' | 'hot_applied' | 'metadata_updated';
      normalizedBindings: ConnectedServiceBindingsV2;
      continuityByServiceId: Readonly<Record<string, SessionConnectedServiceSwitchContinuity['mode']>>;
      warnings: readonly string[];
      verificationByServiceId?: AcceptedConnectedServiceAccountVerificationByServiceId;
      materializedTargetByServiceId?: ConnectedServiceMaterializedTargetsByServiceId;
      publishedAccountSwitchServiceIds?: readonly ConnectedServiceId[];
      continuationV1?: SessionConnectedServiceAuthSwitchContinuationV1;
    }>
  | Readonly<{
      ok: false;
      errorCode: SessionConnectedServiceAuthSwitchErrorCode;
      serviceId?: string;
      diagnostics?: SessionConnectedServiceAuthSwitchDiagnostics;
    }>;

function failureResult(
  errorCode: SessionConnectedServiceAuthSwitchErrorCode,
  options: Readonly<{
	    serviceId?: string;
	    failurePhase?: NonNullable<SessionConnectedServiceAuthSwitchDiagnostics['failurePhase']>;
	    application?: SessionConnectedServiceAuthSwitchApplicationState;
	    rollback?: SessionConnectedServiceAuthSwitchRollbackDiagnostic;
	    serviceResultsByServiceId?: Readonly<Record<string, SessionConnectedServiceAuthSwitchServiceResult>>;
	    actionRequired?: NonNullable<SessionConnectedServiceAuthSwitchDiagnostics['actionRequired']>;
	    underlyingError?: string;
	    retryable?: boolean;
      restartRefusalReason?: PlannedRunnerRestartNotSignaledReason;
	    verification?: NonNullable<SessionConnectedServiceAuthSwitchDiagnostics['verification']>;
	    continuity?: ConnectedServiceResumeContinuityDiagnostics;
	    diagnosticSource?: ConnectedServiceUxDiagnosticV1['source'];
	    attemptedAction?: ConnectedServiceSwitchAttemptAction;
	  }> = {},
		): SessionConnectedServiceAuthSwitchFailure {
  const uxDiagnosticCode = resolveSwitchUxDiagnosticCode(errorCode);
  const sanitizedUnderlyingError = options.underlyingError
    ? sanitizeConnectedServiceSwitchUnderlyingError(options.underlyingError)
    : undefined;
  const sanitizedVerification = options.verification
    ? {
        ...options.verification,
        ...(options.verification.reason
          ? { reason: sanitizeConnectedServiceDiagnosticString(options.verification.reason) }
          : {}),
      }
    : undefined;
  const safeContinuity = options.continuity
    ? {
        requestedStateMode: options.continuity.requestedStateMode,
        effectiveStateMode: options.continuity.effectiveStateMode,
        reachabilityMissReason: sanitizeConnectedServiceDiagnosticString(options.continuity.reachabilityMissReason),
      }
    : undefined;
  const uxDiagnosticSafeDetails = {
    ...(sanitizedVerification?.reason ? { reason: sanitizedVerification.reason } : {}),
    ...(options.actionRequired?.kind ? { actionRequired: options.actionRequired.kind } : {}),
    ...(safeContinuity?.reachabilityMissReason ? { reason: safeContinuity.reachabilityMissReason } : {}),
  };
  const uxDiagnosticFailurePhase = options.failurePhase
    ? resolveConnectedServiceUxDiagnosticFailurePhase(options.failurePhase)
    : null;
		  const diagnostics = options.failurePhase || options.application || options.rollback || options.serviceResultsByServiceId || options.actionRequired || sanitizedUnderlyingError || options.retryable !== undefined || sanitizedVerification || options.continuity || uxDiagnosticCode || options.attemptedAction
	    ? {
	      ...(options.failurePhase ? { failurePhase: options.failurePhase } : {}),
	      ...(options.retryable !== undefined ? { retryable: options.retryable } : {}),
        ...(options.restartRefusalReason ? { restartRefusalReason: options.restartRefusalReason } : {}),
	      ...(sanitizedVerification ? { verification: sanitizedVerification } : {}),
		      ...(safeContinuity ? { continuity: safeContinuity } : {}),
	      ...(options.attemptedAction ? { attemptedAction: options.attemptedAction } : {}),
	      ...(options.application ? { application: options.application } : {}),
	      ...(options.rollback ? { rollback: options.rollback } : {}),
	      ...(options.serviceResultsByServiceId ? { serviceResultsByServiceId: options.serviceResultsByServiceId } : {}),
	      ...(options.actionRequired ? { actionRequired: options.actionRequired } : {}),
	      ...(sanitizedUnderlyingError ? { underlyingError: sanitizedUnderlyingError } : {}),
        ...(uxDiagnosticCode && uxDiagnosticFailurePhase
          ? {
              uxDiagnostic: buildConnectedServiceUxDiagnostic({
                code: uxDiagnosticCode,
                failurePhase: uxDiagnosticFailurePhase,
                source: options.diagnosticSource ?? resolveSwitchUxDiagnosticSource(undefined),
                ...(options.serviceId ? { serviceId: options.serviceId } : {}),
                retryable: options.retryable === true,
                ...(Object.keys(uxDiagnosticSafeDetails).length > 0
                  ? { diagnostics: uxDiagnosticSafeDetails }
                  : {}),
              }),
            }
          : {}),
	    }
	    : undefined;
  return {
    ok: false,
    errorCode,
    ...(options.serviceId ? { serviceId: options.serviceId } : {}),
    ...(diagnostics ? { diagnostics } : {}),
  };
}

function resolveConnectedServiceUxDiagnosticFailurePhase(
  failurePhase: NonNullable<SessionConnectedServiceAuthSwitchDiagnostics['failurePhase']>,
): ConnectedServiceUxDiagnosticV1['failurePhase'] | null {
  switch (failurePhase) {
    case 'session_lookup':
    case 'agent_validation':
    case 'normalization':
    case 'continuity':
    case 'materialization':
    case 'metadata':
    case 'restart':
    case 'hot_apply':
    case 'post_switch_verification':
      return failurePhase;
    case 'recover':
    case 'reconciliation':
      return null;
  }
}

function resolveSwitchUxDiagnosticCode(
  errorCode: SessionConnectedServiceAuthSwitchErrorCode,
): ConnectedServiceUxDiagnosticV1['code'] | null {
  switch (errorCode) {
    case 'continuity_unsupported':
      return CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.continuityUnsupported;
    case 'provider_session_state_unavailable_for_resume':
      return CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.providerSessionStateUnavailableForResume;
    case 'metadata_update_failed':
      return CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.metadataUpdateFailed;
    case 'provider_account_adoption_mismatch':
      return CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.providerAccountAdoptionMismatch;
    case 'post_switch_verification_failed':
      return CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.postSwitchVerificationFailed;
    default:
      return null;
  }
}

function applicationFailure(
  reason: ConnectedServiceSessionAuthSwitchReason,
  phase: SessionConnectedServiceAuthSwitchApplicationState['phase'],
  status?: SessionConnectedServiceAuthSwitchApplicationState['status'],
): SessionConnectedServiceAuthSwitchApplicationState {
  return {
    status: status ?? (phase === 'hot_apply'
      ? 'hot_apply_failed'
      : phase === 'restart'
      ? 'restart_failed'
      : 'recover_failed'),
    phase,
    actor: resolveConnectedServiceSessionAuthSwitchActor(reason),
    reason,
  };
}

class ConnectedServiceRestartNotCompletedError extends Error {
  constructor(
    readonly notSignaledReason?: PlannedRunnerRestartNotSignaledReason,
    readonly refusal?: typeof TEAM_CREDENTIAL_ACCESS_REMOVED_CODE_V1,
  ) {
    super(notSignaledReason ?? refusal ?? 'restart_not_completed');
    this.name = 'ConnectedServiceRestartNotCompletedError';
  }
}

/** Keep admission refusals intact until the existing switch failure owner presents them. */
export function assertConnectedServiceRestartCompleted(
  restart: Awaited<ReturnType<SwitchSessionConnectedServiceAuthInput['restartSession']>>,
): void {
  if (!restart) return;
  if (!restart.signaled) throw new ConnectedServiceRestartNotCompletedError(restart.notSignaledReason);
  if (restart.completion?.ok === false) {
    const diagnostics = restart.completion.diagnostics;
    throw new ConnectedServiceRestartNotCompletedError(
      diagnostics?.respawnTerminalReason === 'daemon_shutdown' ? 'shutting_down' : undefined,
      diagnostics?.errorCode === TEAM_CREDENTIAL_ACCESS_REMOVED_CODE_V1 ? diagnostics.errorCode : undefined,
    );
  }
}

export function buildConnectedServiceRestartFailureDiagnostics(
  error: unknown,
): Pick<SessionConnectedServiceAuthSwitchDiagnostics, 'restartRefusalReason' | 'retryable'> {
  const reason = error instanceof ConnectedServiceRestartNotCompletedError ? error.notSignaledReason
    : error instanceof ConnectedServiceSwitchDeferralConflictError && error.code === 'daemon_shutdown' ? 'shutting_down'
    : undefined;
  if (reason === 'shutting_down') return { restartRefusalReason: reason, retryable: true };
  // This attempt's captured executable is obsolete; replaying it cannot become safe.
  if (reason === 'runner_identity_changed') return { restartRefusalReason: reason, retryable: false };
  if (reason) return { restartRefusalReason: reason };
  return isConnectedServiceRestartSignalStaleProcessError(error) ? { retryable: true } : {};
}

function restartFailure(
  reason: ConnectedServiceSessionAuthSwitchReason,
  error: unknown,
): NonNullable<Parameters<typeof failureResult>[1]> {
  return {
    failurePhase: 'restart',
    application: applicationFailure(reason, 'restart'),
    underlyingError: summarizeConnectedServiceSwitchApplyError(error),
    ...buildConnectedServiceRestartFailureDiagnostics(error),
  };
}

function hotApplySucceededButRecoveryFailed(
  reason: ConnectedServiceSessionAuthSwitchReason,
): SessionConnectedServiceAuthSwitchFailure {
  return failureResult('hot_apply_succeeded_but_recovery_failed', {
    failurePhase: 'recover',
    application: applicationFailure(reason, 'recover', 'hot_apply_succeeded_but_recovery_failed'),
  });
}

function partialAppliedPendingReconciliation(input: Readonly<{
  reason: ConnectedServiceSessionAuthSwitchReason;
  phase: Extract<SessionConnectedServiceAuthSwitchApplicationState['phase'], 'hot_apply' | 'restart'>;
  // Present only when a rollback was ATTEMPTED and failed. A partial apply that is deliberately
  // left un-rolled-back carries no rollback diagnostic, because none was tried.
  rollback?: SessionConnectedServiceAuthSwitchRollbackDiagnostic;
  serviceId?: string;
  serviceResultsByServiceId?: Readonly<Record<string, SessionConnectedServiceAuthSwitchServiceResult>>;
  restartError?: unknown;
}>): SessionConnectedServiceAuthSwitchFailure {
  const restartDiagnostics = buildConnectedServiceRestartFailureDiagnostics(input.restartError);
  const refusal = input.restartError instanceof ConnectedServiceRestartNotCompletedError ? input.restartError.refusal : undefined;
  return failureResult(refusal ?? 'partial_applied_pending_reconciliation', {
    failurePhase: 'reconciliation',
    application: applicationFailure(input.reason, input.phase, 'partial_applied_pending_reconciliation'),
    ...(restartDiagnostics.restartRefusalReason ? restartDiagnostics : {}),
    ...(input.rollback ? { rollback: input.rollback } : {}),
    ...(input.serviceId ? { serviceId: input.serviceId } : {}),
    ...(input.serviceResultsByServiceId
      ? { serviceResultsByServiceId: input.serviceResultsByServiceId }
      : {}),
  });
}

/**
 * A hot apply walks the changed services in order and stops at the first failure, so a failed
 * result can still carry services whose Provider credential ALREADY changed. There is no rollback
 * API for those, which makes the operation post-effect: restoring the previous persisted bindings
 * and spawn options would leave the canonical record claiming the applied service still holds its
 * old account while its runtime holds the new one. The service reporting the failure can itself
 * have adopted the live credential before its native auth store was verified.
 */
function hotApplyAlreadyAppliedAnyService(input: Readonly<{
  liveApplied?: true;
  serviceResultsByServiceId?: Readonly<Record<string, SessionConnectedServiceAuthSwitchServiceResult>>;
}>): boolean {
  return input.liveApplied === true || Object.values(input.serviceResultsByServiceId ?? {})
    .some((result) => result.status === 'applied');
}

/**
 * ONE settlement owner for a restart attempt that never signalled.
 *
 * Restoring the previous persisted bindings and spawn options is only honest while the operation is
 * still PRE-EFFECT. Once any service has taken its new credential there is no rollback API for it,
 * so the same restore would write a canonical record claiming that service still holds its old
 * account while its runtime already holds the new one. In that case the staged target stays
 * persisted and the attempt settles as the partial state the session-scope Retry/Revert surface
 * reconciles, exactly as the non-restart hot-apply branch already does.
 */
async function settleFailedRestartAttempt(input: Readonly<{
  persistSessionBindings: SwitchSessionConnectedServiceAuthInput['persistSessionBindings'];
  sessionId: string;
  previousBindings: ConnectedServiceBindingsV2;
  previousSpawnOptions: TrackedSession['spawnOptions'];
  endedWait: SessionUsageLimitRecoveryV1 | null;
  tracked: TrackedSession;
  reason: ConnectedServiceSessionAuthSwitchReason;
  diagnosticSource: ConnectedServiceUxDiagnosticV1['source'];
  error: unknown;
  appliedHotApplyResult?: Readonly<{
    serviceId?: string;
    serviceResultsByServiceId?: Readonly<Record<string, SessionConnectedServiceAuthSwitchServiceResult>>;
  }>;
}>): Promise<SessionConnectedServiceAuthSwitchFailure> {
  if (input.appliedHotApplyResult && hotApplyAlreadyAppliedAnyService(input.appliedHotApplyResult)) {
    return partialAppliedPendingReconciliation({
      reason: input.reason,
      phase: 'restart',
      restartError: input.error,
      ...(input.appliedHotApplyResult.serviceId ? { serviceId: input.appliedHotApplyResult.serviceId } : {}),
      ...(input.appliedHotApplyResult.serviceResultsByServiceId
        ? { serviceResultsByServiceId: input.appliedHotApplyResult.serviceResultsByServiceId }
        : {}),
    });
  }
  const rollback = await rollbackPersistedSessionBindings({
    persistSessionBindings: input.persistSessionBindings,
    sessionId: input.sessionId,
    previousBindings: input.previousBindings,
    endedWait: input.endedWait,
    connectedServiceMaterializationIdentityV1:
      readConnectedServiceMaterializationIdentityFromSpawnOptions(input.previousSpawnOptions),
  });
  input.tracked.spawnOptions = input.previousSpawnOptions;
  if (!rollback.ok) {
    return partialAppliedPendingReconciliation({
      reason: input.reason,
      phase: 'restart',
      rollback: rollback.diagnostic,
      restartError: input.error,
    });
  }
  const failure = restartFailure(input.reason, input.error);
  const refusal = input.error instanceof ConnectedServiceRestartNotCompletedError ? input.error.refusal : undefined;
  const code = failure.restartRefusalReason === 'not_daemon_started' ? 'restart_disallowed_by_execution_policy' : 'restart_failed';
  return failureResult(refusal ?? code, { ...failure, diagnosticSource: input.diagnosticSource });
}

/**
 * A person or hard recovery can use the restart path when the Agent requires it.
 */
function mayRestartOntoCredential(input: Readonly<{
  hotApplyFailure: Readonly<{ errorCode?: string }>;
  switchReason: ConnectedServiceSessionAuthSwitchReason;
  diagnosticSource: ConnectedServiceUxDiagnosticV1['source'];
  applyReason: ConnectedServiceRuntimeAuthApplyReason | undefined;
}>): boolean {
  return input.hotApplyFailure.errorCode === 'hot_apply_restart_required'
    && (input.switchReason === 'manual' || (
      input.diagnosticSource === 'runtime_auth_recovery'
      && input.applyReason !== 'soft_threshold'
      && input.applyReason !== 'same_provider_account_exhausted'
    ));
}

function isPostSwitchRecoveryFailure(result: Readonly<{ ok: false; errorCode?: string }>): boolean {
  return result.errorCode === 'post_switch_recovery_failed';
}

export type SessionConnectedServiceAuthSwitchRequest = Readonly<{
  sessionId: string;
  agentId: string;
  bindings: ConnectedServiceBindingsV2;
  rematerializeServiceId?: ConnectedServiceId;
  expectedGroupGenerationByServiceId?: Readonly<Record<string, number>>;
  accountSettingsVersionHint?: number;
  teamCredentialBindings?: import('@happier-dev/protocol/teams').SessionTeamCredentialBindingIntentListV1;
  previousTeamCredentialBindings?: import('@happier-dev/protocol/teams').SessionTeamCredentialBindingIntentListV1;
  teamVisibilityGrantConsent?: Readonly<{ teamId: string }>;
}>;

type ConnectedServiceProfilesApi = Readonly<{
  listConnectedServiceProfiles(input: Readonly<{ serviceId: ConnectedServiceId }>): Promise<Readonly<{
    serviceId: ConnectedServiceId;
    profiles: ReadonlyArray<Readonly<{
      profileId: string;
      status: 'connected' | 'refreshing' | 'needs_reauth' | 'refresh_failed_retryable';
    }>>;
  }>>;
}>;

type EffectiveBinding = Readonly<{
  source: 'native' | 'connected' | 'team_resource';
  selection: 'native' | 'profile' | 'group' | 'team_resource';
  serviceId: ConnectedServiceId;
  profileId: string | null;
  groupId: string | null;
  resourceId?: string;
  deliveryMode?: Extract<ConnectedServiceBinding, Readonly<{ source: 'team_resource' }>>['deliveryMode'];
  disclosedMember?: Extract<ConnectedServiceBinding, Readonly<{ source: 'team_resource'; deliveryMode: 'direct' }>>['disclosedMember'];
}>;
type ConnectedServiceGroupRuntimeMetadata = Readonly<{
  groupId: string;
  activeProfileId: string;
  fallbackProfileId: string;
  generation: number;
}>;

export type SessionConnectedServiceRuntimeAuthSelectionMaterializerInput = Readonly<{
  mode: SessionConnectedServiceRuntimeAuthSelectionMaterializerMode;
  runtimeAuthApplyReason?: ConnectedServiceRuntimeAuthApplyReason;
  tracked: TrackedSession | null;
  cwd?: string | null;
  persistedSessionMetadata?: Record<string, unknown> | null;
  sessionId: string;
  agentId: CatalogAgentId;
  serviceId: ConnectedServiceId;
  previous: EffectiveBinding | null;
  next: EffectiveBinding;
  previousBindings: ConnectedServiceBindingsV2;
  normalizedBindings: ConnectedServiceBindingsV2;
  groupMetadata?: ConnectedServiceGroupRuntimeMetadata;
}>;

export type SwitchContinuationRecoveryInput = Readonly<{
  /** Null for a stopped Session. */
  tracked: TrackedSession | null;
  /** The usage-limit wait for the old account that this switch ended. */
  endedWait?: SessionUsageLimitRecoveryV1;
  /** What the Session used until this change. */
  previousBindings?: ConnectedServiceBindingsV2;
  sessionId: string;
  attemptId: string;
  normalizedBindings: ConnectedServiceBindingsV2;
  serviceIds: ReadonlySet<ConnectedServiceId>;
  action: 'hot_applied' | 'restart_requested';
  switchReason?: ConnectedServiceSessionAuthSwitchReason;
  runtimeAuthSelectionsByServiceId?: RuntimeAuthSelectionsByServiceId;
}>;
export type SwitchPostAuthRecoveryInput = Readonly<Omit<SwitchContinuationRecoveryInput, 'attemptId' | 'tracked' | 'endedWait'>
  & { tracked: TrackedSession }>;
type SwitchPostAuthRecoveryResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; errorCode?: string }>;

type NativeModelPool = Readonly<{ serviceId: string; groupId: string }>;

export type SwitchSessionConnectedServiceAuthInput = Readonly<{
  core: ConnectedServiceSessionAuthSwitchCore;
  terminalPoolAccountChanged?: true;
  ownMachine?: boolean;
  resolveNativeModelPool?(tracked: TrackedSession, bindings: ConnectedServiceBindingsV2):
    Promise<NativeModelPool | null>;
  transitionLockMode?: ConnectedServiceTransitionLockMode;
  confirmSavedChoice?: () => Promise<boolean>;
  onSavedChoiceRefused?: () => void;
  turnDeferral?: Readonly<{
    queue: ConnectedServiceSwitchDeferralQueue;
    signal?: AbortSignal;
    prepareRunnerHold?(signal: AbortSignal, acknowledge: () => void,
      tracked: TrackedSession): Promise<SessionRunnerRestartAdmissionRelease | null>;
    onRunnerHoldReleaseFailure?: () => void;
  }>;
  getChildren: () => ReadonlyArray<TrackedSession>;
  /**
   * Waits for resume spawns of this Session that were in flight when the inactive switch persisted
   * its binding. Such a spawn may have read the previous binding; once it has registered its runner,
   * the switch re-runs on that tracked runner so it adopts the accepted binding.
   */
  sessionLaunchActivity?: Pick<
    ReturnType<typeof import('@/daemon/spawn/spawnRequestCoalescer').createSpawnRequestCoalescer>,
    'settleExistingSessionLaunch'
  >;
  resolveInactiveSession?(input: Readonly<{ sessionId: string }>): Promise<Readonly<{
    /** Absent when the Session declares no Agent this daemon has installed. */
    agentId: CatalogAgentId | null;
    connectedServices: ConnectedServiceBindingsV2;
    brokeredModelPool?: NativeModelPool | null;
    resolveNativeModelPool?: (bindings: ConnectedServiceBindingsV2) => Promise<NativeModelPool | null>;
    connectedServiceMaterializationIdentityV1?: ConnectedServiceMaterializationIdentityV1 | null;
    vendorResumeId?: string | null;
    /** Session working directory — drives the source-aware resume-reachability probe at continuity. */
    cwd?: string | null;
    /** Persisted vendor session-file hint (provider-derived by the caller) — reachability fast path. */
    candidatePersistedSessionFile?: string | null;
    failedFirstLaunch?: 'retry_original_transition';
    metadata?: Record<string, unknown> | null;
  }> | null>;
  api: ConnectedServiceProfilesApi;
  qualifiedConnectedAccountApi: ConnectedServiceQualifiedAuthGroupApi;
  resolveContinuity(input: Readonly<{
    tracked: TrackedSession | null;
    sessionId: string;
    agentId: CatalogAgentId;
    serviceId: ConnectedServiceId;
    previous: EffectiveBinding | null;
    next: EffectiveBinding;
    previousBindings: ConnectedServiceBindingsV2;
    normalizedBindings: ConnectedServiceBindingsV2;
    connectedServiceMaterializationIdentityV1?: ConnectedServiceMaterializationIdentityV1 | null;
    vendorResumeId?: string | null;
    replacesExclusiveAccount?: true;
    runtimeAuthSelection?: unknown;
    /**
     * For an INACTIVE switch (tracked=null) the daemon adapter cannot read cwd/target root from a
     * tracked session, so the switch forwards the inactive session's working directory and persisted
     * session-file hint here. The adapter uses the prepared target and authoritative source metadata
     * to prove shared-state resume reachability instead of fail-closing a resumable session.
     */
    cwd?: string | null;
    candidatePersistedSessionFile?: string | null;
    failedFirstLaunch?: 'retry_original_transition';
    persistedSessionMetadata?: Record<string, unknown> | null;
  }>): Promise<SessionConnectedServiceSwitchContinuity>;
  materializeRuntimeAuthSelection?(
    input: SessionConnectedServiceRuntimeAuthSelectionMaterializerInput,
  ): Promise<unknown | null>;
  /** Void means the restart completed; planned restarts retain admission/completion outcomes. */
  restartSession(
    tracked: TrackedSession,
    acknowledgeBoundary?: () => void,
    switchSignal?: AbortSignal,
    heldAdmission?: SessionRunnerRestartAdmissionRelease,
  ): Promise<void | Readonly<{
    signaled: boolean;
    notSignaledReason?: PlannedRunnerRestartNotSignaledReason;
    completion?: Readonly<{ ok: boolean; diagnostics?: Record<string, unknown> }>;
  }>>;
	  hotApply(input: Readonly<{
	    tracked: TrackedSession;
	    normalizedBindings: ConnectedServiceBindingsV2;
	    serviceIds?: ReadonlySet<ConnectedServiceId>;
	    runtimeAuthSelectionsByServiceId?: RuntimeAuthSelectionsByServiceId;
	  }>): Promise<
	    | Readonly<{
	        ok: true;
	        groupApplicationTarget?: ConnectedServiceRuntimeTarget;
	        verificationByServiceId?: AcceptedConnectedServiceAccountVerificationByServiceId;
	      }>
	    | Readonly<{
	        ok: false;
	        errorCode?: string;
	        serviceId?: ConnectedServiceId;
	        liveApplied?: true;
	        serviceResultsByServiceId?: Readonly<Record<string, SessionConnectedServiceAuthSwitchServiceResult>>;
	        underlyingError?: string;
	        retryable?: true;
	      }>
	  >;
  persistSessionBindings?(input: Readonly<{
    sessionId: string;
    normalizedBindings: ConnectedServiceBindingsV2;
    rollback?: true;
    connectedServiceMaterializationIdentityV1?: ConnectedServiceMaterializationIdentityV1 | null;
    /** Only when a failed switch is undone: the wait it had ended. */
    restoredUsageLimitWait?: SessionUsageLimitRecoveryV1;
  }>): Promise<void | Readonly<{ endedUsageLimitWait: SessionUsageLimitRecoveryV1 | null }>>;
  releaseReplacedUsageLimitWait?(input: Readonly<{
    sessionId: string;
    wait: SessionUsageLimitRecoveryV1;
  }>): Promise<void>;
  recoverAfterRuntimeAuthSwitch?(input: SwitchPostAuthRecoveryInput): Promise<SwitchPostAuthRecoveryResult>;
  continueAfterRuntimeAuthSwitch?(input: SwitchContinuationRecoveryInput): Promise<ConnectedServiceContinuationOutcome | void>;
  verifyProviderAccountAdoption?(input: Readonly<{
    tracked: TrackedSession;
    sessionId: string;
    agentId: CatalogAgentId;
    serviceId: ConnectedServiceId;
    target: Readonly<{
      serviceId: ConnectedServiceId;
      profileId: string | null;
      groupId?: string | null;
    }>;
    normalizedBindings: ConnectedServiceBindingsV2;
    action: 'hot_applied' | 'restart_requested';
    runtimeAuthSelection?: unknown;
  }>): Promise<ConnectedServiceAccountTransitionVerificationResult>;
  postSwitchVerificationMode?: Readonly<{
    kind: 'disabled_for_test_only';
    reason: string;
  }>;
  registerHotApplyTargets(input: Readonly<{
    tracked: TrackedSession;
    groupApplicationTarget?: ConnectedServiceRuntimeTarget;
    runtimeAuthSelectionsByServiceId: RuntimeAuthSelectionsByServiceId;
    acceptedConnectedServicesBindingsRaw: ConnectedServiceBindingsV2;
    acceptedConnectedServiceSelectionsEnv: Readonly<Record<string, string>>;
  }>): void | Promise<void>;
  emitSessionEvent(sessionId: string, event: unknown, onAccountSwitchPublished?: () => void): void | Promise<void>;
  dryRun?: boolean;
  reason?: ConnectedServiceSessionAuthSwitchReason;
  runtimeAuthApplyReason?: ConnectedServiceRuntimeAuthApplyReason;
  request: SessionConnectedServiceAuthSwitchRequest;
}>;

type RollbackPersistedSessionBindingsResult =
  | Readonly<{ ok: true }>
  | Readonly<{
      ok: false;
      diagnostic: SessionConnectedServiceAuthSwitchRollbackDiagnostic;
    }>;

async function rollbackPersistedSessionBindings(input: Readonly<{
  persistSessionBindings: SwitchSessionConnectedServiceAuthInput['persistSessionBindings'];
  sessionId: string;
  previousBindings: ConnectedServiceBindingsV2;
  endedWait: SessionUsageLimitRecoveryV1 | null;
  connectedServiceMaterializationIdentityV1?: ConnectedServiceMaterializationIdentityV1 | null;
}>): Promise<RollbackPersistedSessionBindingsResult> {
  if (!input.persistSessionBindings) return { ok: true };
  try {
    await input.persistSessionBindings({
      sessionId: input.sessionId,
      normalizedBindings: input.previousBindings,
      rollback: true,
      ...(input.endedWait ? { restoredUsageLimitWait: input.endedWait } : {}),
      ...(input.connectedServiceMaterializationIdentityV1 !== undefined
        ? { connectedServiceMaterializationIdentityV1: input.connectedServiceMaterializationIdentityV1 }
        : {}),
    });
    return { ok: true };
  } catch {
    return {
      ok: false,
      diagnostic: {
        status: 'bindings_rollback_failed',
        pendingReconciliation: true,
      },
    };
  }
}

function normalizeSessionId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readMaterializationDiagnostics(value: unknown): readonly ConnectedServicesMaterializationDiagnostic[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): readonly ConnectedServicesMaterializationDiagnostic[] => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    const code = readNonEmptyString(record.code);
    if (!code) return [];
    const providerId = readNonEmptyString(record.providerId) || undefined;
    const serviceIdParsed = record.serviceId === undefined
      ? null
      : ConnectedAccountServiceKeySchema.safeParse(record.serviceId);
    const serviceId = serviceIdParsed?.success ? serviceIdParsed.data : undefined;
    const entryName = readNonEmptyString(record.entryName) || undefined;
    const reason = readNonEmptyString(record.reason) || undefined;
    const severity = record.severity === 'info' || record.severity === 'warning' || record.severity === 'blocking'
      ? record.severity
      : undefined;
    return [{
      code,
      ...(providerId ? { providerId } : {}),
      ...(serviceId ? { serviceId } : {}),
      ...(severity ? { severity } : {}),
      ...(entryName ? { entryName } : {}),
      ...(reason ? { reason } : {}),
    }];
  });
}

function readRuntimeAuthSelectionBlockingMaterializationDiagnostics(
  runtimeAuthSelection: unknown,
): readonly ConnectedServicesMaterializationDiagnostic[] {
  const selection = readRecord(runtimeAuthSelection);
  return collectBlockingConnectedServicesMaterializationDiagnostics(
    readMaterializationDiagnostics(selection?.materializationDiagnostics),
  );
}

function buildRuntimeAuthMaterializationFailureResult(input: Readonly<{
  agentId: CatalogAgentId;
  serviceId: ConnectedServiceId;
  next: EffectiveBinding;
  diagnostics: readonly ConnectedServicesMaterializationDiagnostic[];
  diagnosticSource: ConnectedServiceUxDiagnosticV1['source'];
}>): SessionConnectedServiceAuthSwitchFailure {
  const primary = input.diagnostics[0] ?? null;
  const parsedCode = ConnectedServiceUxDiagnosticCodeV1Schema.safeParse(primary?.code);
  const code = parsedCode.success
    ? parsedCode.data
    : CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.postSwitchVerificationFailed;
  const reason = primary?.reason
    ? sanitizeConnectedServiceDiagnosticString(primary.reason)
    : null;
  return {
    ok: false,
    errorCode: 'post_switch_verification_failed',
    serviceId: input.serviceId,
    diagnostics: {
      failurePhase: 'materialization',
      retryable: false,
      attemptedAction: 'restart_requested',
      uxDiagnostic: buildConnectedServiceUxDiagnostic({
        code,
        failurePhase: 'materialization',
        source: input.diagnosticSource,
        agentId: input.agentId,
        serviceId: primary?.serviceId ?? input.serviceId,
        ...(input.next.profileId ? { profileId: input.next.profileId } : {}),
        ...(input.next.groupId ? { groupId: input.next.groupId } : {}),
        retryable: false,
        diagnostics: {
          ...(reason ? { reason } : {}),
          materializationCode: primary?.code ?? null,
          entryName: primary?.entryName ?? null,
        },
      }),
    },
  };
}

function summarizeConnectedServiceSwitchApplyError(error: unknown): string {
  if (!(error instanceof Error)) {
    return sanitizeConnectedServiceDiagnosticString(String(error)).slice(0, 300);
  }
  const code = (error as { code?: unknown }).code;
  const codePart = typeof code === 'number' || typeof code === 'string'
    ? ` (code=${String(code)})`
    : '';
  return sanitizeConnectedServiceDiagnosticString(`${error.name}${codePart}: ${error.message}`).slice(0, 400);
}

function sanitizeConnectedServiceSwitchUnderlyingError(value: string): string {
  return sanitizeConnectedServiceDiagnosticString(value).slice(0, 400);
}

function resolveTrackedVendorResumeId(input: Readonly<{
  agentId: CatalogAgentId;
  tracked: TrackedSession;
}>): string | null {
  return resolveTrackedConnectedServiceVendorResumeId({
    agentId: input.agentId,
    tracked: input.tracked,
  });
}

function readNonNegativeInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.trunc(value);
}

function readGroupGeneration(value: unknown): number {
  return readNonNegativeInteger(value) ?? 0;
}

function resolveGroupFallbackProfileId(input: Readonly<{
  group: QualifiedConnectedAccountGroupV4;
  requestedFallbackProfileId?: string | null;
  activeProfileId: string;
}>): string {
  const requestedFallbackProfileId = readNonEmptyString(input.requestedFallbackProfileId);
  if (requestedFallbackProfileId && groupHasEnabledMember({ group: input.group, profileId: requestedFallbackProfileId })) {
    return requestedFallbackProfileId;
  }
  return input.activeProfileId;
}

function findTrackedSession(children: ReadonlyArray<TrackedSession>, sessionId: string): TrackedSession | null {
  const normalized = normalizeSessionId(sessionId);
  if (!normalized) return null;
  return children.find((child) => normalizeSessionId(child.happySessionId) === normalized) ?? null;
}

function matchesSessionAgentId(requestedId: string, sessionAgentId: CatalogAgentId | null): sessionAgentId is CatalogAgentId {
  if (!sessionAgentId) return false;
  const agent = readAgentCatalogSnapshot().agentDefinitionsById.get(sessionAgentId);
  return resolveAgentRoutingId(requestedId.trim(), [agent ?? { id: sessionAgentId }]) !== null;
}

function readExpectedGeneration(
  expectedByServiceId: Readonly<Record<string, number>> | undefined,
  serviceId: string,
): number | null {
  const value = expectedByServiceId?.[serviceId];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  return value;
}

function normalizeSwitchAttemptEventReason(
  reason: ConnectedServiceRuntimeAuthApplyReason | undefined,
): ConnectedServiceSwitchAttemptPublicReason {
  return reason === 'diagnostic' || reason === undefined ? 'manual' : reason;
}

function toEffectiveBinding(
  serviceId: ConnectedServiceId,
  binding: ConnectedServiceBinding | undefined,
): EffectiveBinding | null {
  if (!binding) return null;
  if (binding.source === 'native') {
    return {
      source: 'native',
      selection: 'native',
      serviceId,
      profileId: null,
      groupId: null,
    };
  }
  if (binding.source === 'team_resource') {
    return {
      source: 'team_resource',
      selection: 'team_resource',
      serviceId,
      profileId: null,
      groupId: null,
      resourceId: binding.resourceId,
      deliveryMode: binding.deliveryMode,
      ...(binding.deliveryMode === 'direct' ? { disclosedMember: binding.disclosedMember } : {}),
    };
  }
  if (binding.selection === 'group') {
    return {
      source: 'connected',
      selection: 'group',
      serviceId,
      profileId: binding.profileId ?? null,
      groupId: binding.groupId,
    };
  }
  return {
    source: 'connected',
    selection: 'profile',
    serviceId,
    profileId: binding.profileId,
    groupId: null,
  };
}

function effectiveBindingChanged(previous: EffectiveBinding | null, next: EffectiveBinding): boolean {
  if (!previous) return next.source !== 'native';
  return previous.source !== next.source
    || previous.selection !== next.selection
    || previous.profileId !== next.profileId
    || previous.groupId !== next.groupId
    || previous.resourceId !== next.resourceId
    || previous.deliveryMode !== next.deliveryMode
    || !isDeepStrictEqual(previous.disclosedMember, next.disclosedMember);
}

function buildConnectedServiceChildSelection(input: Readonly<{
  serviceId: ConnectedServiceId;
  binding: Extract<ConnectedServiceBinding, Readonly<{ source: 'connected' }>>;
  runtimeAuthSelection?: unknown;
  previousSelection?: PreviousConnectedServiceChildSelection;
  groupMetadata?: ConnectedServiceGroupRuntimeMetadata;
}>): NextConnectedServiceChildSelection | null {
  const runtimeAuthSelection = readRecord(input.runtimeAuthSelection);
  const materializedSelection = readConnectedServiceChildSelectionsFromEnv(
    (readRecord(runtimeAuthSelection?.targetMaterializedEnv) ?? {}) as Record<string, string | undefined>,
  )?.get(input.serviceId);
  const credentialRevision = ConnectedServiceCredentialRevisionV1Schema.safeParse(
    runtimeAuthSelection?.credentialRevision ?? materializedSelection?.credentialRevision,
  );
  if (input.binding.selection === 'profile') {
    return {
      kind: 'profile',
      serviceId: input.serviceId,
      profileId: input.binding.profileId,
      ...(credentialRevision.success ? { credentialRevision: credentialRevision.data } : {}),
    };
  }

  const previousGroupSelection = input.previousSelection?.kind === 'group'
    ? input.previousSelection
    : null;
  const groupMetadata = input.groupMetadata?.groupId === input.binding.groupId ? input.groupMetadata : null;
  const groupId = readNonEmptyString(runtimeAuthSelection?.groupId)
    || groupMetadata?.groupId
    || input.binding.groupId;
  const activeProfileId = readNonEmptyString(
    runtimeAuthSelection?.activeProfileId ?? runtimeAuthSelection?.profileId,
  ) || groupMetadata?.activeProfileId || input.binding.profileId;
  if (!groupId || !activeProfileId) return null;

  return {
    kind: 'group',
    serviceId: input.serviceId,
    groupId,
    activeProfileId,
    fallbackProfileId: readNonEmptyString(runtimeAuthSelection?.fallbackProfileId)
      || groupMetadata?.fallbackProfileId
      || previousGroupSelection?.fallbackProfileId
      || activeProfileId,
    generation: readNonNegativeInteger(runtimeAuthSelection?.generation)
      ?? groupMetadata?.generation
      ?? previousGroupSelection?.generation
      ?? 0,
    ...(credentialRevision.success ? { credentialRevision: credentialRevision.data } : {}),
  };
}

function buildTrackedSessionEnvironmentVariables(input: Readonly<{
  existingEnvironmentVariables?: Record<string, string>;
  normalizedBindings: ConnectedServiceBindingsV2;
  runtimeAuthSelectionsByServiceId?: RuntimeAuthSelectionsByServiceId;
  groupMetadataByServiceId?: ReadonlyMap<ConnectedServiceId, ConnectedServiceGroupRuntimeMetadata>;
}>): Record<string, string> | undefined {
  const environmentVariables = input.existingEnvironmentVariables
    ? { ...input.existingEnvironmentVariables }
    : {};
  const previousSelectionsByServiceId = new Map<ConnectedServiceId, PreviousConnectedServiceChildSelection>(
    [...(readConnectedServiceChildSelectionsFromEnv(environmentVariables)?.values() ?? [])].map((selection) => [
      selection.serviceId,
      selection,
    ]),
  );
  const nextSelections: NextConnectedServiceChildSelection[] = [];

  for (const [serviceIdRaw, binding] of Object.entries(input.normalizedBindings.bindingsByServiceId)) {
    if (binding.source !== 'connected') continue;
    const serviceIdParsed = ConnectedAccountServiceKeySchema.safeParse(serviceIdRaw);
    if (!serviceIdParsed.success) continue;
    const serviceId = serviceIdParsed.data;
    const runtimeAuthSelection = input.runtimeAuthSelectionsByServiceId?.get(serviceId);
    const previousSelection = previousSelectionsByServiceId.get(serviceId);
    const groupMetadata = input.groupMetadataByServiceId?.get(serviceId);
    const nextSelection = !runtimeAuthSelection && !groupMetadata && binding.selection === 'group'
      && previousSelection?.kind === 'group' && previousSelection.groupId === binding.groupId
      ? previousSelection
      : buildConnectedServiceChildSelection({ serviceId, binding, runtimeAuthSelection, previousSelection, groupMetadata });
    if (nextSelection) {
      nextSelections.push(nextSelection);
    }
  }

  if (nextSelections.length > 0) {
    environmentVariables[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY] = JSON.stringify(nextSelections);
  } else {
    delete environmentVariables[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
  }

  return Object.keys(environmentVariables).length > 0 ? environmentVariables : undefined;
}

function continuationRecoveryFailed(input: Readonly<{
  action: 'hot_applied' | 'restart_requested';
  reason: ConnectedServiceSessionAuthSwitchReason;
}>): SessionConnectedServiceAuthSwitchFailure {
  return failureResult(input.action === 'hot_applied'
    ? 'hot_apply_succeeded_but_recovery_failed'
    : 'restart_failed', {
    failurePhase: 'recover',
    application: applicationFailure(input.reason, 'recover', input.action === 'hot_applied'
      ? 'hot_apply_succeeded_but_recovery_failed'
      : 'recover_failed'),
  });
}

/** The account did change by now: a continuation that could not be sent is a warning beside that, not a failed switch. */
async function runContinuationRecovery(input: SwitchContinuationRecoveryInput & Readonly<{
  continueAfterRuntimeAuthSwitch: SwitchSessionConnectedServiceAuthInput['continueAfterRuntimeAuthSwitch'];
  reason: ConnectedServiceSessionAuthSwitchReason;
  warnings: string[];
}>): Promise<SessionConnectedServiceAuthSwitchContinuationV1 | undefined> {
  // Runtime-auth recovery continues only after coordinator settlement, with its
  // persisted identity and current-work admission. The primitive serves manual callers.
  if (input.reason !== 'manual' || !input.continueAfterRuntimeAuthSwitch) return undefined;
  try {
    const continuation = await input.continueAfterRuntimeAuthSwitch({
      tracked: input.tracked,
      sessionId: input.sessionId,
      attemptId: input.attemptId,
      ...(input.endedWait ? { endedWait: input.endedWait } : {}),
      ...(input.previousBindings ? { previousBindings: input.previousBindings } : {}),
      normalizedBindings: input.normalizedBindings,
      serviceIds: input.serviceIds,
      action: input.action,
      switchReason: input.reason,
      ...(input.runtimeAuthSelectionsByServiceId ? { runtimeAuthSelectionsByServiceId: input.runtimeAuthSelectionsByServiceId } : {}),
    });
    if (!continuation) return undefined;
    return continuation.status === 'enqueued' && continuation.admittedLocalId
      ? { status: 'admitted', localId: continuation.admittedLocalId }
      : { status: 'not_admitted' };
  } catch {
    input.warnings.push(CONNECTED_SERVICE_SWITCH_CONTINUATION_NOT_SENT_WARNING);
    return undefined;
  }
}

async function runPostSwitchRecovery(input: SwitchPostAuthRecoveryInput & Readonly<{
  recoverAfterRuntimeAuthSwitch: SwitchSessionConnectedServiceAuthInput['recoverAfterRuntimeAuthSwitch'];
  reason: ConnectedServiceSessionAuthSwitchReason;
}>): Promise<SessionConnectedServiceAuthSwitchFailure | null> {
  if (!input.recoverAfterRuntimeAuthSwitch) return null;
  try {
    const result = await input.recoverAfterRuntimeAuthSwitch({
      tracked: input.tracked,
      sessionId: input.sessionId,
      normalizedBindings: input.normalizedBindings,
      serviceIds: input.serviceIds,
      action: input.action,
      ...(input.runtimeAuthSelectionsByServiceId ? { runtimeAuthSelectionsByServiceId: input.runtimeAuthSelectionsByServiceId } : {}),
    });
    return result.ok ? null : continuationRecoveryFailed({ action: input.action, reason: input.reason });
  } catch {
    return continuationRecoveryFailed({ action: input.action, reason: input.reason });
  }
}

function verificationFailureResult(input: Readonly<{
  serviceId: ConnectedServiceId;
  result: Exclude<ConnectedServiceAccountTransitionVerificationResult, Readonly<{ status: 'verified' | 'weakly_verified' }>>;
  diagnosticSource: ConnectedServiceUxDiagnosticV1['source'];
  attemptedAction: ConnectedServiceSwitchAttemptAction;
}>): SessionConnectedServiceAuthSwitchFailure {
  if (input.result.status === 'mismatch') {
    return failureResult('provider_account_adoption_mismatch', {
      serviceId: input.serviceId,
      failurePhase: 'post_switch_verification',
      retryable: input.result.retryable,
      diagnosticSource: input.diagnosticSource,
      attemptedAction: input.attemptedAction,
      verification: {
        expectedProviderAccountId: input.result.expectedProviderAccountId ?? null,
        actualProviderAccountId: input.result.actualProviderAccountId ?? null,
        ...(input.result.reason ? { reason: sanitizeConnectedServiceDiagnosticString(input.result.reason) } : {}),
      },
    });
  }
  return failureResult('post_switch_verification_failed', {
    serviceId: input.serviceId,
    failurePhase: 'post_switch_verification',
    retryable: input.result.retryable,
    diagnosticSource: input.diagnosticSource,
    attemptedAction: input.attemptedAction,
    verification: {
      reason: sanitizeConnectedServiceDiagnosticString(input.result.reason),
      ...(input.result.errorClassification === undefined
        ? {}
        : { errorClassification: input.result.errorClassification }),
    },
  });
}

async function runPostSwitchVerificationAndRecovery(
  input: SwitchPostAuthRecoveryInput & Readonly<{
    recoverAfterRuntimeAuthSwitch: SwitchSessionConnectedServiceAuthInput['recoverAfterRuntimeAuthSwitch'];
    verifyProviderAccountAdoption: SwitchSessionConnectedServiceAuthInput['verifyProviderAccountAdoption'];
    postSwitchVerificationMode: SwitchSessionConnectedServiceAuthInput['postSwitchVerificationMode'];
    diagnosticSource: ConnectedServiceUxDiagnosticV1['source'];
    reason: ConnectedServiceSessionAuthSwitchReason;
    agentId: CatalogAgentId;
    nextByServiceId: ReadonlyMap<ConnectedServiceId, EffectiveBinding>;
    acceptedVerificationByServiceId?: AcceptedConnectedServiceAccountVerificationByServiceId;
  }>,
): Promise<SessionConnectedServiceAuthSwitchPostSwitchOutcome> {
  const verificationOutcome = await runPostSwitchVerification({
    verifyProviderAccountAdoption: input.verifyProviderAccountAdoption,
    postSwitchVerificationMode: input.postSwitchVerificationMode,
    diagnosticSource: input.diagnosticSource,
    tracked: input.tracked,
    sessionId: input.sessionId,
    agentId: input.agentId,
    normalizedBindings: input.normalizedBindings,
    nextByServiceId: input.nextByServiceId,
    serviceIds: input.serviceIds,
    action: input.action,
    ...(input.acceptedVerificationByServiceId
      ? { acceptedVerificationByServiceId: input.acceptedVerificationByServiceId }
      : {}),
    buildVerificationFailure: verificationFailureResult,
    ...(input.runtimeAuthSelectionsByServiceId ? { runtimeAuthSelectionsByServiceId: input.runtimeAuthSelectionsByServiceId } : {}),
  });
  if (verificationOutcome.failure) return verificationOutcome;
  const recoveryFailure = await runPostSwitchRecovery({
    recoverAfterRuntimeAuthSwitch: input.recoverAfterRuntimeAuthSwitch,
    reason: input.reason,
    tracked: input.tracked,
    sessionId: input.sessionId,
    normalizedBindings: input.normalizedBindings,
    serviceIds: input.serviceIds,
    action: input.action,
    ...(input.runtimeAuthSelectionsByServiceId ? { runtimeAuthSelectionsByServiceId: input.runtimeAuthSelectionsByServiceId } : {}),
  });
  if (recoveryFailure) {
    return {
      failure: recoveryFailure,
      ...spreadPostSwitchVerification(verificationOutcome),
    };
  }
  return verificationOutcome;
}

async function validateConnectedProfile(input: Readonly<{
  api: ConnectedServiceProfilesApi;
  serviceId: ConnectedServiceId;
  profileId: string;
}>): Promise<SessionConnectedServiceAuthSwitchFailure | null> {
  const profiles = await input.api.listConnectedServiceProfiles({ serviceId: input.serviceId });
  const profile = profiles.profiles.find((candidate) => candidate.profileId === input.profileId) ?? null;
  if (!profile) {
    return { ok: false, errorCode: 'profile_missing', serviceId: input.serviceId };
  }
  const healthStatus = normalizeConnectedServiceCredentialHealthStatus(profile.status);
  if (isConnectedServiceCredentialHealthStatusReconnectRequired(healthStatus)) {
    return failureResult('profile_action_required', {
      serviceId: input.serviceId,
      failurePhase: 'normalization',
      actionRequired: {
        kind: 'reconnect_profile',
        profileId: input.profileId,
        healthStatus: 'needs_reauth',
      },
    });
  }
  if (!isConnectedServiceCredentialHealthStatusUsable(healthStatus)) {
    return { ok: false, errorCode: 'profile_disconnected', serviceId: input.serviceId };
  }
  return null;
}

function validateQualifiedConnectedProfile(input: Readonly<{
  serviceId: ConnectedServiceId;
  profileId: string;
  profiles: readonly QualifiedConnectedAccountProfileV4[];
  ownMachine: boolean;
}>): SessionConnectedServiceAuthSwitchFailure | null {
  const profile = input.profiles.find((candidate) => (
    candidate.ref.accountId === input.profileId
  )) ?? null;
  if (!profile) {
    return { ok: false, errorCode: 'profile_missing', serviceId: input.serviceId };
  }
  const placementRefusal = readPersonalConnectedAccountMachineRefusal(profile.ref, profile.authenticationModeId, input.ownMachine);
  if (placementRefusal) return { ok: false, errorCode: placementRefusal, serviceId: input.serviceId };
  const healthStatus = normalizeConnectedServiceCredentialHealthStatus(profile.status);
  if (isConnectedServiceCredentialHealthStatusReconnectRequired(healthStatus)) {
    return failureResult('profile_action_required', {
      serviceId: input.serviceId,
      failurePhase: 'normalization',
      actionRequired: {
        kind: 'reconnect_profile',
        profileId: input.profileId,
        healthStatus: 'needs_reauth',
      },
    });
  }
  if (!isConnectedServiceCredentialHealthStatusUsable(healthStatus)) {
    return { ok: false, errorCode: 'profile_disconnected', serviceId: input.serviceId };
  }
  return null;
}

async function normalizeRequestedBindings(input: Readonly<{
  api: ConnectedServiceProfilesApi;
  qualifiedConnectedAccountApi: ConnectedServiceQualifiedAuthGroupApi;
  agentId: CatalogAgentId;
  request: SessionConnectedServiceAuthSwitchRequest;
  previousBindings: ConnectedServiceBindingsV2;
  previousByServiceId: ReadonlyMap<ConnectedServiceId, EffectiveBinding>;
  retainedBindings?: ConnectedServiceBindingsV2;
  ownMachine: boolean;
  resolveNativeModelPool?: (bindings: ConnectedServiceBindingsV2) =>
    Promise<NativeModelPool | null>;
  dryRun?: boolean;
}>): Promise<
  | Readonly<{
    ok: true;
    normalized: ConnectedServiceBindingsV2;
    replacing: ReadonlySet<ConnectedServiceId>;
    retired: ReadonlySet<ConnectedServiceId>;
    effectiveByServiceId: ReadonlyMap<ConnectedServiceId, EffectiveBinding>;
    groupMetadataByServiceId: ReadonlyMap<ConnectedServiceId, ConnectedServiceGroupRuntimeMetadata>;
  }>
  | SessionConnectedServiceAuthSwitchFailure
> {
  const parsed = ConnectedServiceBindingsV2IngressSchema.safeParse(input.request.bindings);
  if (!parsed.success) {
    return { ok: false, errorCode: 'unsupported_service' };
  }

  const selection = resolveExclusiveSessionAccountSwitch({
    agentId: input.agentId, previous: input.previousBindings, requested: parsed.data,
  });
  if (!selection) return { ok: false, errorCode: 'continuity_unsupported' };

  const effectiveByServiceId = new Map<ConnectedServiceId, EffectiveBinding>();
  const groupMetadataByServiceId = new Map<ConnectedServiceId, ConnectedServiceGroupRuntimeMetadata>();
  const normalizedBindingsByServiceId: ConnectedServiceBindingsV2['bindingsByServiceId'] = {};
  const supportedServiceIds = resolveCatalogAgentConnectedAccountServiceIds(input.agentId);

  type BindingStep =
    | Readonly<{ kind: 'error'; failure: SessionConnectedServiceAuthSwitchFailure }>
    | Readonly<{
      kind: 'immediate';
      serviceId: ConnectedServiceId;
      normalized: ConnectedServiceBindingsV2['bindingsByServiceId'][string];
      effective: EffectiveBinding;
    }>
    | Readonly<{
      kind: 'group';
      serviceId: ConnectedServiceId;
      binding: Extract<ConnectedServiceBindingsV2['bindingsByServiceId'][string], { source: 'connected'; selection: 'group' }>;
      qualifiedService: NonNullable<ReturnType<typeof parseQualifiedPluginContributionKey>>;
    }>
    | Readonly<{
      kind: 'profile';
      serviceId: ConnectedServiceId;
      binding: Extract<ConnectedServiceBindingsV2['bindingsByServiceId'][string], { source: 'connected'; selection: 'profile' }>;
      qualifiedService: NonNullable<ReturnType<typeof parseQualifiedPluginContributionKey>>;
    }>;

  const steps: BindingStep[] = [];
  for (const [serviceIdRaw, binding] of Object.entries(selection.bindings.bindingsByServiceId)) {
    const serviceIdParsed = ConnectedAccountServiceKeySchema.safeParse(serviceIdRaw);
    if (!serviceIdParsed.success) {
      steps.push({ kind: 'error', failure: { ok: false, errorCode: 'unsupported_service', serviceId: serviceIdRaw } });
      break;
    }
    const serviceId = serviceIdParsed.data;
    if (!supportedServiceIds.includes(serviceId)) {
      if (binding.source === 'native') continue;
      steps.push({ kind: 'error', failure: { ok: false, errorCode: 'unsupported_service', serviceId } });
      break;
    }
    if (binding.source === 'native') {
      steps.push({
        kind: 'immediate',
        serviceId,
        normalized: { source: 'native' },
        effective: {
          source: 'native',
          selection: 'native',
          serviceId,
          profileId: null,
          groupId: null,
        },
      });
      continue;
    }
    if (binding.source === 'team_resource') {
      steps.push({
        kind: 'immediate',
        serviceId,
        normalized: binding,
        effective: {
          source: 'team_resource',
          selection: 'team_resource',
          serviceId,
          profileId: null,
          groupId: null,
          resourceId: binding.resourceId,
          deliveryMode: binding.deliveryMode,
          ...(binding.deliveryMode === 'direct' ? { disclosedMember: binding.disclosedMember } : {}),
        },
      });
      continue;
    }
    if (binding.selection === 'group') {
      const qualifiedService = parseQualifiedPluginContributionKey(serviceId);
      if (!qualifiedService) {
        steps.push({ kind: 'error', failure: { ok: false, errorCode: 'group_missing', serviceId } });
        break;
      }
      steps.push({ kind: 'group', serviceId, binding, qualifiedService });
      continue;
    }
    steps.push({
      kind: 'profile',
      serviceId,
      binding,
      qualifiedService: parseQualifiedPluginContributionKey(serviceId)!,
    });
  }

  type ResolvedStep =
    | Readonly<{ kind: 'error'; failure: SessionConnectedServiceAuthSwitchFailure }>
    | Readonly<{ kind: 'throw'; error: unknown }>
    | Readonly<{
      kind: 'ok';
      serviceId: ConnectedServiceId;
      normalized: ConnectedServiceBindingsV2['bindingsByServiceId'][string];
      effective: EffectiveBinding;
      groupMetadata?: ConnectedServiceGroupRuntimeMetadata;
    }>;

  const resolvedSteps: ResolvedStep[] = await Promise.all(steps.map(async (step): Promise<ResolvedStep> => {
    if (step.kind === 'error') return step;
    if (step.kind === 'immediate') {
      return {
        kind: 'ok',
        serviceId: step.serviceId,
        normalized: step.normalized,
        effective: step.effective,
      };
    }
    try {
      const previous = input.previousByServiceId.get(step.serviceId);
      if (step.kind === 'group') {
        const { serviceId, binding, qualifiedService } = step;
        const listedAccountsPromise = (() => {
          try {
            return Promise.resolve(input.qualifiedConnectedAccountApi.listAccounts({
              service: qualifiedService,
            }));
          } catch (error) {
            return Promise.reject(error);
          }
        })();
        listedAccountsPromise.catch(() => undefined);
        const group = await input.qualifiedConnectedAccountApi.readGroup({
          service: qualifiedService,
          groupId: binding.groupId,
        });
        if (!group) {
          // A scoped recovery carries the other saved choices through unchanged.
          // Their own pool reconciliation remains responsible for input holds.
          const retained = input.retainedBindings?.bindingsByServiceId[serviceId];
          if (previous?.selection === 'group' && previous.groupId === binding.groupId
            && retained && isDeepStrictEqual(retained, binding)
            && input.request.rematerializeServiceId !== serviceId
            && readExpectedGeneration(input.request.expectedGroupGenerationByServiceId, serviceId) === null) {
            return { kind: 'ok', serviceId, normalized: retained, effective: previous };
          }
          return { kind: 'error', failure: { ok: false, errorCode: 'group_missing', serviceId } };
        }
        const listedAccounts = await listedAccountsPromise;
        if (
          listedAccounts.service.pluginId !== qualifiedService.pluginId
          || listedAccounts.service.localId !== qualifiedService.localId
          || listedAccounts.accounts.some((profile) => (
            profile.ref.service.pluginId !== qualifiedService.pluginId
            || profile.ref.service.localId !== qualifiedService.localId
          ))
        ) {
          return { kind: 'error', failure: { ok: false, errorCode: 'group_missing', serviceId } };
        }
        const expectedGeneration = readExpectedGeneration(input.request.expectedGroupGenerationByServiceId, serviceId);
        const currentGeneration = readGroupGeneration(group.generation);
        const prospectiveProfileId = readNonEmptyString(binding.profileId);
        const isProspectiveDryRunGeneration = input.dryRun === true
          && expectedGeneration !== null
          && expectedGeneration === currentGeneration + 1
          && prospectiveProfileId.length > 0
          && groupHasEnabledMember({ group, profileId: prospectiveProfileId });
        if (
          input.dryRun === true
          && expectedGeneration !== null
          && expectedGeneration !== currentGeneration
          && !isProspectiveDryRunGeneration
        ) {
          return { kind: 'error', failure: { ok: false, errorCode: 'group_generation_conflict', serviceId } };
        }
        const activeProfileId = isProspectiveDryRunGeneration
          ? prospectiveProfileId
          : typeof group.activeConnectedAccountId === 'string' ? group.activeConnectedAccountId.trim() : '';
        if (!activeProfileId && input.ownMachine &&
          readActiveConnectedAccountPoolMemberV4(group)?.kind === 'shared') {
          const nativePool = await input.resolveNativeModelPool?.(selection.bindings);
          if (nativePool?.serviceId === serviceId && nativePool.groupId === binding.groupId) {
            // The replacement launch borrows the active account through the broker.
            return {
              kind: 'ok', serviceId,
              normalized: { source: 'connected', selection: 'group', groupId: binding.groupId },
              effective: { source: 'connected', selection: 'group', serviceId, groupId: binding.groupId, profileId: null },
            };
          }
        }
        if (!activeProfileId || !groupHasEnabledMember({ group, profileId: activeProfileId })) {
          return { kind: 'error', failure: { ok: false, errorCode: 'profile_missing', serviceId } };
        }
        const profileError = validateQualifiedConnectedProfile({
          serviceId,
          profileId: activeProfileId,
          profiles: listedAccounts.accounts,
          ownMachine: input.ownMachine || (previous?.selection === 'group'
            && previous.groupId === binding.groupId && previous.profileId === activeProfileId),
        });
        if (profileError) return { kind: 'error', failure: profileError };
        const fallbackProfileId = resolveGroupFallbackProfileId({
          group,
          requestedFallbackProfileId: binding.profileId,
          activeProfileId,
        });
        return {
          kind: 'ok',
          serviceId,
          normalized: {
            source: 'connected',
            selection: 'group',
            groupId: binding.groupId,
          },
          effective: {
            source: 'connected',
            selection: 'group',
            serviceId,
            profileId: activeProfileId,
            groupId: binding.groupId,
          },
          groupMetadata: {
            groupId: binding.groupId,
            activeProfileId,
            fallbackProfileId,
            generation: isProspectiveDryRunGeneration && expectedGeneration !== null
              ? expectedGeneration
              : currentGeneration,
          },
        };
      }
      const { serviceId, binding, qualifiedService } = step;
      const listedAccounts = await input.qualifiedConnectedAccountApi.listAccounts({
        service: qualifiedService,
      });
      const profileError = validateQualifiedConnectedProfile({
        serviceId,
        profileId: binding.profileId,
        profiles: listedAccounts.accounts,
        ownMachine: input.ownMachine || (previous?.selection === 'profile' && previous.profileId === binding.profileId),
      });
      if (profileError) return { kind: 'error', failure: profileError };
      return {
        kind: 'ok',
        serviceId,
        normalized: {
          source: 'connected',
          selection: 'profile',
          profileId: binding.profileId,
        },
        effective: {
          source: 'connected',
          selection: 'profile',
          serviceId,
          profileId: binding.profileId,
          groupId: null,
        },
      };
    } catch (error) {
      return { kind: 'throw', error };
    }
  }));

  for (const resolved of resolvedSteps) {
    if (resolved.kind === 'error') return resolved.failure;
    if (resolved.kind === 'throw') throw resolved.error;
    normalizedBindingsByServiceId[resolved.serviceId] = resolved.normalized;
    effectiveByServiceId.set(resolved.serviceId, resolved.effective);
    if (resolved.groupMetadata) {
      groupMetadataByServiceId.set(resolved.serviceId, resolved.groupMetadata);
    }
  }

  return {
    ok: true,
    normalized: {
      v: 2,
      bindingsByServiceId: normalizedBindingsByServiceId,
    },
    replacing: selection.replacing,
    retired: selection.retired,
    effectiveByServiceId,
    groupMetadataByServiceId,
  };
}

function readConnectedServiceBindingsOrEmpty(raw: unknown): ConnectedServiceBindingsV2 {
  const parsed = createStoredReadSchema(ConnectedServiceBindingsV2IngressSchema).safeParse(raw);
  return parsed.success ? parsed.data : { v: 2, bindingsByServiceId: {} };
}

function readConnectedServiceMaterializationIdentity(value: unknown): ConnectedServiceMaterializationIdentityV1 | null {
  const parsed = ConnectedServiceMaterializationIdentityV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function bindingsRequireMaterializationIdentity(bindings: ConnectedServiceBindingsV2): boolean {
  return Object.values(bindings.bindingsByServiceId)
    .some((binding) => binding.source === 'connected' || binding.source === 'team_resource');
}

function resolveMaterializationIdentityForAcceptedBindings(input: Readonly<{
  existingIdentity: unknown;
  normalizedBindings: ConnectedServiceBindingsV2;
}>): ConnectedServiceMaterializationIdentityV1 | null {
  const existing = readConnectedServiceMaterializationIdentity(input.existingIdentity);
  if (existing) return existing;
  return bindingsRequireMaterializationIdentity(input.normalizedBindings)
    ? generateConnectedServiceMaterializationIdentityV1()
    : null;
}

function previousEffectiveBindings(
  raw: unknown,
  environmentVariables?: Record<string, string>,
  preferRunnerSelections = false,
): ReadonlyMap<ConnectedServiceId, EffectiveBinding> {
  const parsed = readConnectedServiceBindingsOrEmpty(raw);
  const selections = readConnectedServiceChildSelectionsFromEnv(environmentVariables ?? {});
  const out = new Map<ConnectedServiceId, EffectiveBinding>();
  for (const [serviceIdRaw, binding] of Object.entries(parsed.bindingsByServiceId)) {
    const serviceId = serviceIdRaw as ConnectedServiceId;
    const effective = toEffectiveBinding(serviceId, binding);
    if (!effective) continue;
    const selection = selections?.get(serviceId);
    // Durable group bindings retain the group intent, not its selected member.
    // The runner selection supplies the prior member for change comparison;
    // it still does not prove live provider adoption for group convergence.
    out.set(serviceId, effective.selection === 'group' && selection?.kind === 'group'
      && effective.groupId === selection.groupId
      ? { ...effective, profileId: selection.activeProfileId }
      : effective);
  }
  if (preferRunnerSelections) {
    // A runtime snapshot can refresh the saved binding while the retained process
    // still has its original credentials. Use the runner's materialized selections.
    for (const [serviceId, selection] of selections ?? []) {
      out.set(serviceId, {
        serviceId,
        source: 'connected',
        selection: selection.kind,
        profileId: selection.kind === 'group' ? selection.activeProfileId : selection.profileId,
        groupId: selection.kind === 'group' ? selection.groupId : null,
      });
    }
  }
  return out;
}

function readTrackedEffectiveBindings(tracked: TrackedSession, raw = resolveTrackedConnectedServiceBindingsRaw(tracked)) {
  return previousEffectiveBindings(raw, tracked.spawnOptions?.environmentVariables, tracked.reattachedFromDiskMarker === true);
}

export function hasSavedSessionConnectedServiceChoiceChange(
  tracked: TrackedSession,
  bindings: ConnectedServiceBindingsV2,
): boolean {
  const environment = tracked.spawnOptions?.environmentVariables;
  const previousByServiceId = readTrackedEffectiveBindings(tracked);
  const nextByServiceId = resolveNextEffectiveBindings({
    previousByServiceId,
    requestedByServiceId: previousEffectiveBindings(bindings, environment),
  });
  return [...nextByServiceId].some(([serviceId, next]) =>
    effectiveBindingChanged(previousByServiceId.get(serviceId) ?? null, next));
}

function resolveNextEffectiveBindings(input: Readonly<{
  previousByServiceId: ReadonlyMap<ConnectedServiceId, EffectiveBinding>;
  requestedByServiceId: ReadonlyMap<ConnectedServiceId, EffectiveBinding>;
}>): ReadonlyMap<ConnectedServiceId, EffectiveBinding> {
  const out = new Map(input.requestedByServiceId);
  for (const [serviceId] of input.previousByServiceId.entries()) {
    if (out.has(serviceId)) continue;
    out.set(serviceId, {
      source: 'native',
      selection: 'native',
      serviceId,
      profileId: null,
      groupId: null,
    });
  }
  return out;
}

/**
 * Warning appended to an otherwise successful switch when the outcome could not be admitted to the
 * transcript. The Provider effect and every canonical projection already completed, so the switch is
 * APPLIED — only its evidence is incomplete.
 */
const CONNECTED_SERVICE_SWITCH_EVENT_ADMISSION_FAILED_WARNING =
  'connected_service_switch_event_admission_failed';
const CONNECTED_SERVICE_SWITCH_CONTINUATION_NOT_SENT_WARNING =
  'connected_service_switch_continuation_not_sent';

/**
 * POST-EFFECT EVIDENCE: the switch outcome is already settled when these events are admitted, so an
 * admission failure must never rewrite that outcome into an untyped throw. It is reported through
 * the existing `warnings` channel instead; the caller-visible action stays what actually happened.
 */
async function admitSettledSwitchEvidence(admit: () => Promise<void>): Promise<boolean> {
  try {
    await admit();
    return true;
  } catch {
    return false;
  }
}

async function emitSwitchEvents(input: Readonly<{
  emitSessionEvent: SwitchSessionConnectedServiceAuthInput['emitSessionEvent'];
  publishedAccountSwitchServiceIds: ConnectedServiceId[];
  sessionId: string;
  reason: ConnectedServiceSessionAuthSwitchReason;
  runtimeAuthApplyReason?: ConnectedServiceRuntimeAuthApplyReason;
  mode: ConnectedServiceAccountSwitchMode;
  groupMetadataByServiceId: ReadonlyMap<ConnectedServiceId, ConnectedServiceGroupRuntimeMetadata>;
  previousByServiceId: ReadonlyMap<ConnectedServiceId, EffectiveBinding>;
  nextByServiceId: ReadonlyMap<ConnectedServiceId, EffectiveBinding>;
}>): Promise<void> {
  const commitAccountSwitchEvents = input.reason !== 'pre_turn_group_policy';
  for (const [serviceId, next] of input.nextByServiceId.entries()) {
    const previous = input.previousByServiceId.get(serviceId) ?? null;
    if (!effectiveBindingChanged(previous, next)) continue;
    const groupId = next.groupId ?? previous?.groupId ?? null;
    const fromGroupId = previous?.groupId !== next.groupId ? previous?.groupId : null;
    const generation = previous?.groupId === next.groupId
      ? input.groupMetadataByServiceId.get(serviceId)?.generation
      : undefined;
    const event = {
      type: 'connected_service_account_switch',
      serviceId,
      groupId,
      ...(fromGroupId ? { fromGroupId } : {}),
      fromProfileId: previous?.profileId ?? null,
      toProfileId: next.profileId,
      reason: input.runtimeAuthApplyReason ?? input.reason,
      ...(generation === undefined ? {} : { generation }),
      mode: input.mode,
    };
    if (!shouldCommitAutomaticGroupApplySessionEvent(event, { commitAccountSwitchEvents })) continue;
    await input.emitSessionEvent(input.sessionId, event, () => {
      input.publishedAccountSwitchServiceIds.push(serviceId);
    });
  }
}

async function emitFailedSwitchAttemptEvent(input: Readonly<{
  emitSessionEvent: (sessionId: string, event: unknown) => void | Promise<void>;
  sessionId: string;
  result: SessionConnectedServiceAuthSwitchResult;
  reason?: ConnectedServiceRuntimeAuthApplyReason;
  groupTarget?: Readonly<{ serviceId: ConnectedServiceId; groupId: string; groupGeneration: number }>;
  unappliedSavedChoice?: boolean;
}>): Promise<void> {
  if (input.result.ok) return;
  // A predictive soft-threshold switch is a background optimization with a fail-safe design: it
  // hot-applies, or for a restart-only Agent restarts deferred to the turn boundary, and declines
  // BEFORE side effects when no safe apply window exists (e.g. a hot-apply Agent mid-turn). The session keeps working on its current
  // account, the next poll/in-band tick retries, and hard-limit recovery remains the backstop — so a
  // declined hot-apply must not surface as a user-facing "Authentication could not be switched" error
  // (observed live 2026-07-10 19:10: idle siblings applied instantly, the one mid-turn session alarmed
  // the user). Only the benign hot_apply_failed decline is suppressed; side-effectful failure codes
  // stay loud, and the returned result/diagnostics are unchanged so coordinator retry bookkeeping still
  // works. Symmetric with predictive soft-threshold switches staying silent on the success path.
  if (input.reason === 'soft_threshold' && input.result.errorCode === 'hot_apply_failed') return;
  const projection = resolveFailedSwitchAttemptEventProjection({
    errorCode: input.result.errorCode,
    attemptedAction: input.result.diagnostics?.attemptedAction,
    applicationPhase: input.result.diagnostics?.application?.phase,
    unappliedSavedChoice: input.unappliedSavedChoice,
  });
  if (!projection) return;
  await input.emitSessionEvent(input.sessionId, {
    type: 'connected_service_account_switch_attempt',
    ok: false,
    action: projection.action,
    reason: normalizeSwitchAttemptEventReason(input.reason),
    attemptedContinuityMode: projection.attemptedContinuityMode,
    outcome: projection.outcome,
    outcomeAction: projection.outcomeAction,
    errorCode: input.result.errorCode,
    ...input.groupTarget,
    // The transcript entry must agree with the settled outcome: a post-effect partial already
    // changed real authority, so reporting `partialState: null` there would tell the user the
    // attempt left nothing behind while the session badge says otherwise.
    partialState: resolveFailedSwitchAttemptPartialState({
      errorCode: input.result.errorCode,
      applicationStatus: input.result.diagnostics?.application?.status,
    }),
    ...(input.result.diagnostics?.uxDiagnostic
      ? { diagnostic: input.result.diagnostics.uxDiagnostic }
      : {}),
  });
}

function isBrokeredPoolBinding(binding: EffectiveBinding): boolean {
  return binding.source === 'connected' && binding.selection === 'group' && binding.profileId === null;
}

async function maybeMaterializeRuntimeAuthSelection(input: Readonly<{
  materializeRuntimeAuthSelection: SwitchSessionConnectedServiceAuthInput['materializeRuntimeAuthSelection'];
  tracked: TrackedSession | null;
  cwd?: string | null;
  persistedSessionMetadata?: Record<string, unknown> | null;
  sessionId: string;
  agentId: CatalogAgentId;
  serviceId: ConnectedServiceId;
  previous: EffectiveBinding | null;
  next: EffectiveBinding;
  previousBindings: ConnectedServiceBindingsV2;
  normalizedBindings: ConnectedServiceBindingsV2;
  groupMetadataByServiceId: ReadonlyMap<ConnectedServiceId, ConnectedServiceGroupRuntimeMetadata>;
  mode: SessionConnectedServiceRuntimeAuthSelectionMaterializerMode;
  runtimeAuthApplyReason?: ConnectedServiceRuntimeAuthApplyReason;
}>): Promise<unknown | null> {
  if (!input.materializeRuntimeAuthSelection || input.next.source === 'native' || isBrokeredPoolBinding(input.next)) return null;
  return await input.materializeRuntimeAuthSelection({
    mode: input.mode,
    ...(input.runtimeAuthApplyReason ? { runtimeAuthApplyReason: input.runtimeAuthApplyReason } : {}),
    tracked: input.tracked,
    cwd: input.cwd,
    persistedSessionMetadata: input.persistedSessionMetadata,
    sessionId: input.sessionId,
    agentId: input.agentId,
    serviceId: input.serviceId,
    previous: input.previous,
    next: input.next,
    previousBindings: input.previousBindings,
    normalizedBindings: {
      v: 2,
      // Only groups resolved for local materialization can supply credential
      // purposes here. Retained missing groups keep their saved binding and
      // generation, and brokered groups are opened by the launch owner.
      bindingsByServiceId: Object.fromEntries(Object.entries(input.normalizedBindings.bindingsByServiceId)
        .filter(([serviceId, binding]) => binding.source !== 'connected' || binding.selection !== 'group'
          || input.groupMetadataByServiceId.has(ConnectedAccountServiceKeySchema.parse(serviceId)))),
    },
    groupMetadata: input.groupMetadataByServiceId.get(input.serviceId),
  });
}


type SwitchContinuityInput = Parameters<SwitchSessionConnectedServiceAuthInput['resolveContinuity']>[0];

function trackedSwitchContinuityInput(input: Readonly<{
  tracked: TrackedSession;
  sessionId: string;
  agentId: CatalogAgentId;
  previousBindings: ConnectedServiceBindingsV2;
  normalizedBindings: ConnectedServiceBindingsV2;
}>): Omit<SwitchContinuityInput, 'serviceId' | 'previous' | 'next'> {
  const connectedServiceMaterializationIdentityV1 = resolveMaterializationIdentityForAcceptedBindings({
    existingIdentity: input.tracked.spawnOptions?.connectedServiceMaterializationIdentityV1,
    normalizedBindings: input.normalizedBindings,
  });
  const vendorResumeId = resolveTrackedVendorResumeId({ agentId: input.agentId, tracked: input.tracked });
  return {
    ...input,
    ...(connectedServiceMaterializationIdentityV1 ? { connectedServiceMaterializationIdentityV1 } : {}),
    ...(vendorResumeId ? { vendorResumeId } : {}),
  };
}

function projectSwitchContinuity(
  input: SwitchContinuityInput,
  brokeredModelPool: NativeModelPool | null | undefined,
  ownMachine: boolean,
): SwitchContinuityInput {
  const { previous, next, serviceId } = input;
  // The accepted Team credential can replace the active model's account
  // without changing the authored group binding.
  const brokeredPrevious = previous?.selection === 'group'
    && (next.source !== 'native' || ownMachine)
    && brokeredModelPool?.serviceId === serviceId && brokeredModelPool.groupId === previous.groupId;
  const brokeredNext = isBrokeredPoolBinding(next);
  if (!brokeredPrevious && !brokeredNext) return input;
  return {
    ...input,
    previous: brokeredPrevious
      ? { ...previous, source: 'team_resource', selection: 'team_resource', profileId: null, deliveryMode: 'brokered' }
      : previous,
    next: brokeredNext
      ? { ...next, source: 'team_resource', selection: 'team_resource', deliveryMode: 'brokered' }
      : next,
  };
}

function continuityFailure(
  serviceId: ConnectedServiceId,
  continuity: Extract<SessionConnectedServiceSwitchContinuity, { mode: 'unsupported' }>,
  reason: ConnectedServiceSessionAuthSwitchReason,
): SessionConnectedServiceAuthSwitchFailure {
  return failureResult(continuity.errorCode, {
    serviceId,
    failurePhase: 'continuity',
    diagnosticSource: resolveSwitchUxDiagnosticSource(reason),
    ...(continuity.diagnostics ? { continuity: continuity.diagnostics } : {}),
  });
}

export type ApplyConnectedServiceAuthGenerationToTrackedSessionInput =
  Omit<SwitchSessionConnectedServiceAuthInput, 'core'>;

export async function applyConnectedServiceAuthGenerationToTrackedSession(
  input: ApplyConnectedServiceAuthGenerationToTrackedSessionInput,
  runtimeRegistry?: Pick<ConnectedServiceRuntimeRegistry, 'getBySessionId'>,
): Promise<SessionConnectedServiceAuthSwitchResult> {
  const switchReason = input.reason ?? 'manual';
  const diagnosticSource = resolveSwitchUxDiagnosticSource(switchReason);
  const tracked = findTrackedSession(input.getChildren(), input.request.sessionId);
  if (!tracked) {
    const inactive = await input.resolveInactiveSession?.({ sessionId: input.request.sessionId }) ?? null;
    if (!inactive) return failureResult('session_not_found', { failurePhase: 'session_lookup' });
    // A Session whose Agent identity is unreadable cannot match the requested
    // Agent, so this fails closed exactly like a genuine mismatch.
    const inactiveAgentId = inactive.agentId;
    if (!matchesSessionAgentId(input.request.agentId, inactiveAgentId)) {
      return failureResult('agent_mismatch', { failurePhase: 'agent_validation' });
    }

    const previousBindings = readConnectedServiceBindingsOrEmpty(inactive.connectedServices);
    const previousByServiceId = previousEffectiveBindings(inactive.connectedServices);
    const normalized = await normalizeRequestedBindings({
      api: input.api,
      qualifiedConnectedAccountApi: input.qualifiedConnectedAccountApi,
      agentId: inactiveAgentId,
      previousBindings, previousByServiceId, ownMachine: input.ownMachine ?? true,
      resolveNativeModelPool: inactive.resolveNativeModelPool,
      request: input.request,
      dryRun: input.dryRun === true,
    });
    if (!normalized.ok) return normalized;

    const nextByServiceId = resolveNextEffectiveBindings({
      previousByServiceId,
      requestedByServiceId: normalized.effectiveByServiceId,
    });
    // An account that was signed in again keeps its name; the request says that it is to be applied anew.
    const changedServiceIds = Array.from(nextByServiceId.entries())
      .filter(([serviceId, next]) => normalized.replacing.has(serviceId)
        || effectiveBindingChanged(previousByServiceId.get(serviceId) ?? null, next)
        || (next.source === 'connected' && input.request.rematerializeServiceId === serviceId))
      .map(([serviceId]) => serviceId);

    if (changedServiceIds.length === 0) {
      return {
        ok: true,
        action: 'unchanged',
        normalizedBindings: normalized.normalized,
        continuityByServiceId: {},
        warnings: [],
      };
    }

    const continuityByServiceId: Record<string, SessionConnectedServiceSwitchContinuity['mode']> = {};
    const warnings: string[] = [];
    const connectedServiceMaterializationIdentityV1 = resolveMaterializationIdentityForAcceptedBindings({
      existingIdentity: inactive.connectedServiceMaterializationIdentityV1,
      normalizedBindings: normalized.normalized,
    });
    for (const serviceId of changedServiceIds) {
      const next = nextByServiceId.get(serviceId);
      if (!next) continue;
      let runtimeAuthSelection: unknown;
      try {
        runtimeAuthSelection = await maybeMaterializeRuntimeAuthSelection({
          materializeRuntimeAuthSelection: input.materializeRuntimeAuthSelection,
          tracked: null,
          cwd: inactive.cwd,
          persistedSessionMetadata: inactive.metadata,
          sessionId: input.request.sessionId,
          agentId: inactiveAgentId,
          serviceId,
          previous: previousByServiceId.get(serviceId) ?? null,
          next,
          previousBindings,
          normalizedBindings: normalized.normalized,
          groupMetadataByServiceId: normalized.groupMetadataByServiceId,
          mode: input.dryRun ? 'preflight' : 'apply',
          runtimeAuthApplyReason: input.runtimeAuthApplyReason ?? switchReason,
        });
      } catch (error) {
        const target = readUnavailableBindingTarget(error);
        if (!target) throw error;
        return failureResult(target.kind === 'group' ? 'group_missing' : 'profile_missing', {
          serviceId: buildQualifiedPluginContributionKey(target.service),
          failurePhase: 'materialization',
          diagnosticSource,
        });
      }
      const blockingMaterializationDiagnostics = readRuntimeAuthSelectionBlockingMaterializationDiagnostics(runtimeAuthSelection);
      if (blockingMaterializationDiagnostics.length > 0) {
        return buildRuntimeAuthMaterializationFailureResult({
          agentId: inactiveAgentId, serviceId, next,
          diagnostics: blockingMaterializationDiagnostics, diagnosticSource,
        });
      }
      const continuity = normalized.retired.has(serviceId) ? { mode: 'restart_rematerialize' } as const
      : await input.resolveContinuity(projectSwitchContinuity({
        tracked: null,
        failedFirstLaunch: inactive.failedFirstLaunch,
        sessionId: input.request.sessionId,
        agentId: inactiveAgentId,
        serviceId,
        previous: previousByServiceId.get(serviceId) ?? null,
        next,
        previousBindings,
        normalizedBindings: normalized.normalized,
        ...(normalized.replacing.has(serviceId) ? { replacesExclusiveAccount: true } : {}),
        ...(runtimeAuthSelection === null || runtimeAuthSelection === undefined ? {} : { runtimeAuthSelection }),
        ...(inactive.metadata ? { persistedSessionMetadata: inactive.metadata } : {}),
        ...(connectedServiceMaterializationIdentityV1
          ? { connectedServiceMaterializationIdentityV1 }
          : {}),
        ...(readNonBlankOpaqueIdentifier(inactive.vendorResumeId)
          ? { vendorResumeId: inactive.vendorResumeId as string }
          : {}),
        // Inactive switches use the same prepared target as tracked switches, with source context
        // from the authoritative inactive-session metadata read.
        ...(typeof inactive.cwd === 'string' && inactive.cwd.trim()
          ? { cwd: inactive.cwd.trim() }
          : {}),
        ...(typeof inactive.candidatePersistedSessionFile === 'string' && inactive.candidatePersistedSessionFile.trim()
          ? { candidatePersistedSessionFile: inactive.candidatePersistedSessionFile.trim() }
          : {}),
      }, inactive.brokeredModelPool, input.ownMachine ?? true));
      continuityByServiceId[serviceId] = continuity.mode;
      warnings.push(...(continuity.warnings ?? []));
      if (continuity.mode === 'unsupported') {
        return failureResult(continuity.errorCode, {
          serviceId,
          failurePhase: 'continuity',
          diagnosticSource,
          ...(continuity.diagnostics ? { continuity: continuity.diagnostics } : {}),
        });
      }
    }

    if (input.dryRun) {
      return { ok: true, action: 'metadata_updated', normalizedBindings: normalized.normalized,
        continuityByServiceId, warnings };
    }
    let endedWait: SessionUsageLimitRecoveryV1 | null = null;
    try {
      const persisted = await input.persistSessionBindings?.({
        sessionId: input.request.sessionId,
        normalizedBindings: normalized.normalized,
        ...(connectedServiceMaterializationIdentityV1
          ? { connectedServiceMaterializationIdentityV1 }
          : {}),
      });
      endedWait = persisted ? persisted.endedUsageLimitWait : null;
    } catch {
      return failureResult('metadata_update_failed', { failurePhase: 'metadata', diagnosticSource });
    }

    await input.sessionLaunchActivity?.settleExistingSessionLaunch(input.request.sessionId);
    if (findTrackedSession(input.getChildren(), input.request.sessionId)) {
      return await applyConnectedServiceAuthGenerationToTrackedSession(input);
    }

    const publishedAccountSwitchServiceIds: ConnectedServiceId[] = [];
    const metadataEvidenceAdmitted = await admitSettledSwitchEvidence(async () => await emitSwitchEvents({
      emitSessionEvent: input.emitSessionEvent,
      publishedAccountSwitchServiceIds,
      sessionId: input.request.sessionId,
      reason: switchReason,
      runtimeAuthApplyReason: input.runtimeAuthApplyReason,
      mode: 'spawn_next_turn',
      groupMetadataByServiceId: normalized.groupMetadataByServiceId,
      previousByServiceId,
      nextByServiceId,
    }));

    // Nothing is left to wait for once the account can work: what a limit or the account's missing
    // sign-in stopped goes on now, or the message that is already queued starts the Session instead.
    const serviceIds = new Set(changedServiceIds);
    const continuationV1 = await runContinuationRecovery({
      continueAfterRuntimeAuthSwitch: input.continueAfterRuntimeAuthSwitch, reason: switchReason, warnings,
      tracked: null, ...(endedWait ? { endedWait } : {}), sessionId: input.request.sessionId,
      attemptId: buildConnectedServiceSwitchContinuationAttemptId({ action: 'restart_requested', serviceIds,
        normalizedBindings: normalized.normalized }),
      previousBindings, normalizedBindings: normalized.normalized, serviceIds, action: 'restart_requested',
    });

    return {
      ok: true,
      action: 'metadata_updated',
      ...(continuationV1 ? { continuationV1 } : {}),
      normalizedBindings: normalized.normalized,
      continuityByServiceId,
      ...(publishedAccountSwitchServiceIds.length > 0 ? { publishedAccountSwitchServiceIds } : {}),
      warnings: metadataEvidenceAdmitted
        ? warnings
        : [...warnings, CONNECTED_SERVICE_SWITCH_EVENT_ADMISSION_FAILED_WARNING],
    };
  }

  const trackedAgentId = resolveTrackedSessionCatalogAgentId(tracked);
  if (!matchesSessionAgentId(input.request.agentId, trackedAgentId)) {
    return failureResult('agent_mismatch', { failurePhase: 'agent_validation' });
  }

  const previousBindings = readConnectedServiceBindingsOrEmpty(
    resolveTrackedConnectedServiceBindingsRaw(tracked),
  );
  const previousByServiceId = readTrackedEffectiveBindings(tracked, previousBindings);
  const normalized = await normalizeRequestedBindings({
    api: input.api,
    qualifiedConnectedAccountApi: input.qualifiedConnectedAccountApi,
    agentId: trackedAgentId,
    previousBindings, previousByServiceId, ownMachine: input.ownMachine ?? true,
    ...(switchReason === 'automatic_runtime_failure'
      && (input.request.rematerializeServiceId || Object.keys(input.request.expectedGroupGenerationByServiceId ?? {}).length)
      ? { retainedBindings: previousBindings } : {}),
    resolveNativeModelPool: input.resolveNativeModelPool?.bind(null, tracked),
    request: input.request,
    dryRun: input.dryRun === true,
  });
  if (!normalized.ok) return normalized;

  const nextByServiceId = resolveNextEffectiveBindings({
    previousByServiceId,
    requestedByServiceId: normalized.effectiveByServiceId,
  });
  const serviceIdsToPrepare = Array.from(nextByServiceId.entries())
    .filter(([serviceId, next]) => normalized.replacing.has(serviceId)
        || effectiveBindingChanged(previousByServiceId.get(serviceId) ?? null, next)
      || (next.source === 'connected' && (input.request.rematerializeServiceId === serviceId
        || (next.selection === 'group' && Number.isFinite(input.request.expectedGroupGenerationByServiceId?.[serviceId])))))
    .map(([serviceId]) => serviceId);
  const changedServiceIds: ConnectedServiceId[] = [];
  const continuityByServiceId: Record<string, SessionConnectedServiceSwitchContinuity['mode']> = {};
  const warnings: string[] = [];
  let allChangedServicesHotApply = true;
  const runtimeAuthSelectionsByServiceId = new Map<ConnectedServiceId, unknown>();
  const previousSpawnOptions = tracked.spawnOptions;
  const continuityInput = trackedSwitchContinuityInput({
    tracked, sessionId: input.request.sessionId, agentId: trackedAgentId,
    previousBindings, normalizedBindings: normalized.normalized,
  });
  const { connectedServiceMaterializationIdentityV1 } = continuityInput;
  const brokeredModelPool = usesBrokeredTeamModel(tracked)
    ? await input.resolveNativeModelPool?.(tracked, previousBindings)
    : null;
  for (const serviceId of serviceIdsToPrepare) {
    const next = nextByServiceId.get(serviceId);
    if (!next) continue;
    const previous = previousByServiceId.get(serviceId) ?? null;
    const materializerInput = {
      materializeRuntimeAuthSelection: input.materializeRuntimeAuthSelection,
      tracked,
      sessionId: input.request.sessionId,
      agentId: trackedAgentId,
      serviceId,
      previous,
      next,
      previousBindings,
      normalizedBindings: normalized.normalized,
      groupMetadataByServiceId: normalized.groupMetadataByServiceId,
      runtimeAuthApplyReason: input.runtimeAuthApplyReason ?? switchReason,
    };
    let transcriptUnavailable: SessionTranscriptRuntimeUnavailableError | undefined;
    const runtimeAuthSelection = await maybeMaterializeRuntimeAuthSelection({
      ...materializerInput,
      mode: input.dryRun ? 'preflight' : 'apply',
    }).catch(async (error: unknown) => {
      if (!(error instanceof SessionTranscriptRuntimeUnavailableError)
        || tracked.reattachedFromDiskMarker !== true
        || diagnosticSource !== 'runtime_auth_recovery'
        || input.runtimeAuthApplyReason !== 'manual'
        || next.source !== 'connected' || next.selection !== 'group'
        || previous?.source !== 'connected' || previous.profileId === next.profileId) throw error;
      // The incumbent cannot enroll the new secret. Resolve continuity without
      // writing anything into its home. A planned replacement enrolls its own secrets.
      transcriptUnavailable = error;
      return await maybeMaterializeRuntimeAuthSelection({ ...materializerInput, mode: 'preflight' });
    });
    const blockingMaterializationDiagnostics = readRuntimeAuthSelectionBlockingMaterializationDiagnostics(
      runtimeAuthSelection,
    );
    if (blockingMaterializationDiagnostics.length > 0) {
      return buildRuntimeAuthMaterializationFailureResult({
        agentId: trackedAgentId,
        serviceId,
        next,
        diagnostics: blockingMaterializationDiagnostics,
        diagnosticSource,
      });
    }
    // Account notifications carry new credential truth, not permission to
    // restart an unchanged target. Explicit Group application still needs its
    // live adoption proof even when the authored binding is the same.
    if (input.runtimeAuthApplyReason === 'account_changed' && !effectiveBindingChanged(previous, next)) {
      const previousSelection = readConnectedServiceChildSelectionsFromEnv(
        previousSpawnOptions?.environmentVariables ?? {},
      )?.get(serviceId);
      const binding = normalized.normalized.bindingsByServiceId[serviceId];
      const nextSelection = binding?.source === 'connected'
        ? buildConnectedServiceChildSelection({ serviceId, binding, runtimeAuthSelection,
            previousSelection, groupMetadata: normalized.groupMetadataByServiceId.get(serviceId) })
        : null;
      if (!nextSelection?.credentialRevision) {
        return failureResult('profile_missing', { serviceId, failurePhase: 'materialization', diagnosticSource });
      }
      const sameSelection = previousSelection?.kind === 'profile' && nextSelection.kind === 'profile'
        ? previousSelection.profileId === nextSelection.profileId
        : previousSelection?.kind === 'group' && nextSelection.kind === 'group'
          && previousSelection.groupId === nextSelection.groupId
          && previousSelection.activeProfileId === nextSelection.activeProfileId
          && previousSelection.generation === nextSelection.generation;
      if (sameSelection && previousSelection?.credentialRevision === nextSelection.credentialRevision) continue;
    }
    changedServiceIds.push(serviceId);
    if (runtimeAuthSelection !== null && runtimeAuthSelection !== undefined) {
      runtimeAuthSelectionsByServiceId.set(serviceId, runtimeAuthSelection);
    }
    const continuity = normalized.retired.has(serviceId) ? { mode: 'restart_rematerialize' } as const
      : await input.resolveContinuity(projectSwitchContinuity({
      ...continuityInput, serviceId, previous, next,
      ...(normalized.replacing.has(serviceId) ? { replacesExclusiveAccount: true } : {}),
      ...(runtimeAuthSelection === null || runtimeAuthSelection === undefined ? {} : { runtimeAuthSelection }),
    }, brokeredModelPool, input.ownMachine ?? true));
    continuityByServiceId[serviceId] = continuity.mode;
    warnings.push(...(continuity.warnings ?? []));
    if (continuity.mode === 'unsupported') return continuityFailure(serviceId, continuity, switchReason);
    if (continuity.mode !== 'hot_apply') {
      allChangedServicesHotApply = false;
    } else if (transcriptUnavailable) {
      throw transcriptUnavailable;
    }
  }

  if (changedServiceIds.length === 0) {
    return { ok: true, action: 'unchanged', normalizedBindings: normalized.normalized,
      continuityByServiceId: {}, warnings: [] };
  }

  let action: 'restart_requested' | 'hot_applied' = allChangedServicesHotApply
    ? 'hot_applied'
    : 'restart_requested';
  const changedServiceIdSet = new Set<ConnectedServiceId>(changedServiceIds);
  if (input.dryRun) {
    return {
      ok: true,
      action,
      normalizedBindings: normalized.normalized,
      continuityByServiceId,
      warnings,
    };
  }
  const postSwitchVerificationByServiceId: AcceptedConnectedServiceAccountVerificationByServiceId = {};
  let endedWait: SessionUsageLimitRecoveryV1 | null = null;
  const nextEnvironmentVariables = buildTrackedSessionEnvironmentVariables({
    existingEnvironmentVariables: previousSpawnOptions?.environmentVariables,
    normalizedBindings: normalized.normalized,
    ...(runtimeAuthSelectionsByServiceId.size === 0 ? {} : { runtimeAuthSelectionsByServiceId }),
    groupMetadataByServiceId: normalized.groupMetadataByServiceId,
  });
  const readAlreadyAppliedRestart = (replaced?: TrackedSession): SessionConnectedServiceAuthSwitchResult | null => {
    const current = runtimeRegistry && findTrackedSession(input.getChildren(), input.request.sessionId);
    if (!current || current === replaced || current.reportMarkerCustody?.retiring === true) return null;
    const registered = runtimeRegistry?.getBySessionId(input.request.sessionId);
    if (registered?.pid !== current.pid || registered.spawnTrackingKey !== current.trackingKey
      || !registered.connectedServiceMaterializationIdentityV1) return null;
    const requested = readMaterializedApplicationTargets(nextEnvironmentVariables, changedServiceIdSet);
    if (Object.keys(requested.materializedTargetByServiceId ?? {}).length !== changedServiceIdSet.size
      || !isDeepStrictEqual(requested, readMaterializedApplicationTargets(registered.connectedServiceSelectionsEnv, changedServiceIdSet))) return null;
    return {
      ok: true, action: 'unchanged', normalizedBindings: normalized.normalized, continuityByServiceId, warnings, ...requested,
    };
  };
  if (action === 'restart_requested') {
    const alreadyApplied = readAlreadyAppliedRestart();
    if (alreadyApplied) return alreadyApplied;
  }
  tracked.spawnOptions = {
    ...(tracked.spawnOptions ?? { directory: '' }),
    connectedServices: normalized.normalized,
    ...(connectedServiceMaterializationIdentityV1
      ? { connectedServiceMaterializationIdentityV1 }
      : {}),
    environmentVariables: nextEnvironmentVariables,
  };

  try {
    if (action === 'hot_applied') {
      try {
        const persisted = await input.persistSessionBindings?.({
          sessionId: input.request.sessionId,
          normalizedBindings: normalized.normalized,
          ...(connectedServiceMaterializationIdentityV1
            ? { connectedServiceMaterializationIdentityV1 }
            : {}),
        });
        endedWait = persisted ? persisted.endedUsageLimitWait : null;
      } catch (error) {
        tracked.spawnOptions = previousSpawnOptions;
        return failureResult('metadata_update_failed', { failurePhase: 'metadata', diagnosticSource });
      }
      let hotApplyResult: Awaited<ReturnType<SwitchSessionConnectedServiceAuthInput['hotApply']>>;
      try {
        hotApplyResult = await input.hotApply({
          tracked,
          normalizedBindings: normalized.normalized,
          serviceIds: new Set(changedServiceIds),
          ...(runtimeAuthSelectionsByServiceId.size === 0 ? {} : { runtimeAuthSelectionsByServiceId }),
        });
      } catch (error) {
        hotApplyResult = {
          ok: false,
          errorCode: readConnectedServiceAuthGenerationApplyFailure(error)?.errorCode ?? 'hot_apply_failed',
          underlyingError: summarizeConnectedServiceSwitchApplyError(error),
          // Nobody answers for the Session while it starts or reconnects. That passes; a refusal doesn't.
          ...(isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error) ? { retryable: true as const } : {}),
        };
      }
      if (!hotApplyResult.ok) {
        if (switchReason === 'manual' && hotApplyResult.errorCode === 'runtime_ended_while_waiting_for_helpers') {
          const publishedAccountSwitchServiceIds: ConnectedServiceId[] = [];
          const evidenceAdmitted = await admitSettledSwitchEvidence(async () => await emitSwitchEvents({
            emitSessionEvent: input.emitSessionEvent, publishedAccountSwitchServiceIds,
            sessionId: input.request.sessionId, reason: switchReason,
            runtimeAuthApplyReason: input.runtimeAuthApplyReason, mode: 'spawn_next_turn',
            groupMetadataByServiceId: normalized.groupMetadataByServiceId, previousByServiceId, nextByServiceId,
          }));
          return {
            ok: true, action: 'metadata_updated', normalizedBindings: normalized.normalized, continuityByServiceId,
            ...(publishedAccountSwitchServiceIds.length > 0 ? { publishedAccountSwitchServiceIds } : {}),
            warnings: evidenceAdmitted ? warnings : [...warnings, CONNECTED_SERVICE_SWITCH_EVENT_ADMISSION_FAILED_WARNING],
          };
        }
        if (isPostSwitchRecoveryFailure(hotApplyResult)) {
          return hotApplySucceededButRecoveryFailed(switchReason);
        }
        if (hotApplyAlreadyAppliedAnyService(hotApplyResult)) {
          // POST-EFFECT PARTIAL: keep the staged target persisted and on the tracked session so a
          // later explicit reconciliation converges the still-unapplied services through the ONE
          // canonical apply path before considering any restart.
          return partialAppliedPendingReconciliation({
            reason: switchReason,
            phase: 'hot_apply',
            ...(hotApplyResult.serviceId ? { serviceId: hotApplyResult.serviceId } : {}),
            ...(hotApplyResult.serviceResultsByServiceId
              ? { serviceResultsByServiceId: hotApplyResult.serviceResultsByServiceId }
              : {}),
          });
        }
        if (mayRestartOntoCredential({ hotApplyFailure: hotApplyResult, switchReason, diagnosticSource,
          applyReason: input.runtimeAuthApplyReason })) {
          action = 'restart_requested';
        } else {
          const rollback = await rollbackPersistedSessionBindings({
            persistSessionBindings: input.persistSessionBindings,
            sessionId: input.request.sessionId,
            previousBindings,
            endedWait,
            connectedServiceMaterializationIdentityV1:
              readConnectedServiceMaterializationIdentityFromSpawnOptions(previousSpawnOptions),
          });
          tracked.spawnOptions = previousSpawnOptions;
          if (!rollback.ok) {
            return partialAppliedPendingReconciliation({
              reason: switchReason,
              phase: 'hot_apply',
              rollback: rollback.diagnostic,
            });
          }
          return failureResult(isRetryableConnectedServiceCredentialApplyFailure(hotApplyResult.errorCode)
            ? hotApplyResult.errorCode : 'hot_apply_failed', {
            serviceId: hotApplyResult.serviceId,
            failurePhase: 'hot_apply',
            diagnosticSource,
            application: applicationFailure(switchReason, 'hot_apply'),
            serviceResultsByServiceId: hotApplyResult.serviceResultsByServiceId,
            underlyingError: hotApplyResult.underlyingError,
            ...(hotApplyResult.retryable ? { retryable: true } : {}),
          });
        }
      } else {
        try {
          await input.registerHotApplyTargets({
            tracked,
            groupApplicationTarget: hotApplyResult.groupApplicationTarget,
            runtimeAuthSelectionsByServiceId,
            acceptedConnectedServicesBindingsRaw: normalized.normalized,
            acceptedConnectedServiceSelectionsEnv: nextEnvironmentVariables ?? {},
          });
        } catch {
          return partialAppliedPendingReconciliation({
            reason: switchReason,
            phase: 'hot_apply',
            rollback: {
              status: 'post_apply_commit_failed',
              pendingReconciliation: true,
            },
          });
        }
        const postSwitchOutcome = await runPostSwitchVerificationAndRecovery({
          recoverAfterRuntimeAuthSwitch: input.recoverAfterRuntimeAuthSwitch,
          verifyProviderAccountAdoption: input.verifyProviderAccountAdoption,
          postSwitchVerificationMode: input.postSwitchVerificationMode,
          diagnosticSource,
          reason: switchReason,
          tracked,
          sessionId: input.request.sessionId,
          normalizedBindings: normalized.normalized,
          agentId: trackedAgentId,
          nextByServiceId,
          serviceIds: changedServiceIdSet,
          action: 'hot_applied',
          ...(hotApplyResult.verificationByServiceId
            ? { acceptedVerificationByServiceId: hotApplyResult.verificationByServiceId }
            : {}),
          ...(runtimeAuthSelectionsByServiceId.size === 0 ? {} : { runtimeAuthSelectionsByServiceId }),
        });
        if (postSwitchOutcome.failure) return postSwitchOutcome.failure;
        mergePostSwitchVerification(postSwitchVerificationByServiceId, postSwitchOutcome);
      }
    } else {
      try {
        const persisted = await input.persistSessionBindings?.({
          sessionId: input.request.sessionId,
          normalizedBindings: normalized.normalized,
          ...(connectedServiceMaterializationIdentityV1
            ? { connectedServiceMaterializationIdentityV1 }
            : {}),
        });
        endedWait = persisted ? persisted.endedUsageLimitWait : null;
      } catch (error) {
        tracked.spawnOptions = previousSpawnOptions;
        return failureResult('metadata_update_failed', { failurePhase: 'metadata', diagnosticSource });
      }
    }
    if (action === 'restart_requested') {
      try {
        const restart = await input.restartSession(tracked);
        if (restart?.signaled === false && restart.notSignaledReason === 'stale_owner') {
          const alreadyApplied = readAlreadyAppliedRestart(tracked);
          if (alreadyApplied) return alreadyApplied;
        }
        assertConnectedServiceRestartCompleted(restart);
      } catch (error) {
        // A manual selection that requires replacement stays saved for the next launch.
        // The incumbent's spawn options still describe the credential it is using.
        const failure = await settleFailedRestartAttempt({
          persistSessionBindings: switchReason === 'manual' && allChangedServicesHotApply
            ? undefined
            : input.persistSessionBindings,
          sessionId: input.request.sessionId,
          previousBindings,
          previousSpawnOptions,
          endedWait,
          tracked,
          reason: switchReason,
          diagnosticSource,
          error,
        });
        if (failure.errorCode === 'restart_disallowed_by_execution_policy'
          && (input.terminalPoolAccountChanged ?? changedServiceIds.some(serviceId =>
            (previousByServiceId.get(serviceId)?.profileId ?? null) !== (nextByServiceId.get(serviceId)?.profileId ?? null)))) {
          const [serviceId] = changedServiceIds;
          const group = serviceId && changedServiceIds.length === 1
            ? normalized.groupMetadataByServiceId.get(serviceId)
            : undefined;
          await admitSettledSwitchEvidence(async () => await emitFailedSwitchAttemptEvent({
            emitSessionEvent: input.emitSessionEvent,
            sessionId: input.request.sessionId,
            result: failure,
            reason: input.runtimeAuthApplyReason,
            ...(serviceId && group ? { groupTarget: { serviceId, groupId: group.groupId, groupGeneration: group.generation } } : {}),
          }));
        }
        return failure;
      }
    }
  } catch (error) {
    tracked.spawnOptions = previousSpawnOptions;
    const phase = action === 'hot_applied' ? 'hot_apply' : 'restart';
    return failureResult(
      action === 'hot_applied' ? 'hot_apply_failed' : 'restart_failed',
      phase === 'hot_apply'
        ? {
            failurePhase: phase,
            diagnosticSource,
            application: applicationFailure(switchReason, phase),
            underlyingError: summarizeConnectedServiceSwitchApplyError(error),
          }
        : {
            ...restartFailure(switchReason, error),
            diagnosticSource,
          },
    );
  }

  const continuationV1 = await runContinuationRecovery({
    continueAfterRuntimeAuthSwitch: input.continueAfterRuntimeAuthSwitch, reason: switchReason, warnings,
    tracked, ...(endedWait ? { endedWait } : {}), sessionId: input.request.sessionId,
    attemptId: buildConnectedServiceSwitchContinuationAttemptId({ action, serviceIds: changedServiceIdSet,
      normalizedBindings: normalized.normalized,
      expectedGroupGenerationByServiceId: input.request.expectedGroupGenerationByServiceId }),
    previousBindings, normalizedBindings: normalized.normalized, serviceIds: changedServiceIdSet, action,
    ...(runtimeAuthSelectionsByServiceId.size === 0 ? {} : { runtimeAuthSelectionsByServiceId }),
  });

  const publishedAccountSwitchServiceIds: ConnectedServiceId[] = [];
  const switchEvidenceAdmitted = await admitSettledSwitchEvidence(async () => await emitSwitchEvents({
    emitSessionEvent: input.emitSessionEvent,
    publishedAccountSwitchServiceIds,
    sessionId: input.request.sessionId,
    reason: switchReason,
    runtimeAuthApplyReason: input.runtimeAuthApplyReason,
    mode: action === 'hot_applied' ? 'hot_apply' : 'restart_resume',
    groupMetadataByServiceId: normalized.groupMetadataByServiceId,
    previousByServiceId,
    nextByServiceId,
  }));

  return {
    ok: true,
    action,
    normalizedBindings: normalized.normalized,
    continuityByServiceId,
    ...(continuationV1 ? { continuationV1 } : {}),
    ...(publishedAccountSwitchServiceIds.length > 0 ? { publishedAccountSwitchServiceIds } : {}),
    warnings: switchEvidenceAdmitted
      ? warnings
      : [...warnings, CONNECTED_SERVICE_SWITCH_EVENT_ADMISSION_FAILED_WARNING],
    // Restart launch resolves/materializes again, and its completion carries only
    // process identity. Staging is not a receipt for the replacement's credential;
    // leave that target unproven for existing retry/registration settlement.
    ...(action === 'hot_applied'
      ? readMaterializedApplicationTargets(nextEnvironmentVariables, changedServiceIdSet)
      : {}),
    ...spreadPostSwitchVerification({ verificationByServiceId: postSwitchVerificationByServiceId }),
  };
}

export async function switchSessionConnectedServiceAuth(
  input: SwitchSessionConnectedServiceAuthInput,
): Promise<SessionConnectedServiceAuthSwitchResult> {
  const switchReason = input.reason ?? 'manual';
  const { core, transitionLockMode, turnDeferral, confirmSavedChoice, onSavedChoiceRefused,
    releaseReplacedUsageLimitWait, ...applyInput } = input;
  const { sessionId } = input.request;
  const apply = (signal?: AbortSignal, acknowledgeBoundary?: () => void,
    heldAdmission?: SessionRunnerRestartAdmissionRelease,
    resolveContinuity = input.resolveContinuity,
  ) => runSerializedConnectedServiceTransition({
    core,
    transitionLockMode,
    sessionId,
    reason: switchReason,
    execute: async () => {
      if (signal?.aborted) {
        throw new ConnectedServiceSwitchDeferralConflictError({
          code: 'switch_cancelled',
          message: 'Connected-service deferred switch was cancelled before application',
        });
      }
      if (confirmSavedChoice && !await confirmSavedChoice()) return failureResult('switch_cancelled');
      const { persistSessionBindings } = applyInput;
      let replacedWait = null as SessionUsageLimitRecoveryV1 | null;
      try {
        return await applyConnectedServiceAuthGenerationToTrackedSession({
          ...applyInput,
          reason: switchReason,
          resolveContinuity,
          ...(releaseReplacedUsageLimitWait && persistSessionBindings
            ? { persistSessionBindings: async (bindings) => {
                const persisted = await persistSessionBindings(bindings);
                if (bindings.rollback) return persisted;
                if (persisted) replacedWait ??= persisted.endedUsageLimitWait;
                return { endedUsageLimitWait: replacedWait };
              } }
            : {}),
          ...(signal || acknowledgeBoundary
            ? { restartSession: (tracked: TrackedSession) => input.restartSession(tracked, acknowledgeBoundary, signal, heldAdmission) }
            : {}),
        });
      } finally {
        if (replacedWait) await releaseReplacedUsageLimitWait?.({ sessionId, wait: replacedWait });
      }
    },
  });

  // The receiving runner owns the foreground boundary. Its turn can already be
  // running while the daemon still has no turn event to put in the queue.
  if (turnDeferral && switchReason === 'manual' && !input.dryRun
    && (turnDeferral.prepareRunnerHold || turnDeferral.queue.isTurnInFlight(sessionId)
      || turnDeferral.queue.hasRunnerHeldSwitch(sessionId))) {
    const tracked = findTrackedSession(input.getChildren(), sessionId);
    const agentId = tracked ? resolveTrackedSessionCatalogAgentId(tracked) : null;
    const parsed = ConnectedServiceBindingsV2IngressSchema.safeParse(input.request.bindings);
    if (tracked && agentId && matchesSessionAgentId(input.request.agentId, agentId) && parsed.success) {
      const prepareRunnerHold = turnDeferral.prepareRunnerHold;
      const selection = Object.entries(parsed.data.bindingsByServiceId).find(([serviceId]) =>
        prepareRunnerHold || readConnectedServiceAccountSwitchTiming(agentId, serviceId) === 'turn_end');
      if (selection) {
        const previousBindings = readConnectedServiceBindingsOrEmpty(resolveTrackedConnectedServiceBindingsRaw(tracked));
        const previousByServiceId = readTrackedEffectiveBindings(tracked, previousBindings);
        const admittedSelection = prepareRunnerHold ? await normalizeRequestedBindings({
          api: input.api,
          qualifiedConnectedAccountApi: input.qualifiedConnectedAccountApi,
          agentId,
          previousBindings, previousByServiceId,
          ownMachine: input.ownMachine ?? true,
          request: input.request,
          resolveNativeModelPool: input.resolveNativeModelPool?.bind(null, tracked),
        }) : undefined;
        if (admittedSelection && !admittedSelection.ok) {
          if (confirmSavedChoice && turnDeferral.queue.hasRunnerHeldSwitch(sessionId)) return failureResult('switch_cancelled');
          return await settleEvidence(admittedSelection);
        }
        const replacement = admittedSelection?.replacing.values().next().value;
        const [serviceId, binding] = replacement
          ? [replacement, admittedSelection.normalized.bindingsByServiceId[replacement]] as const
          : selection;

        // A native leg has no credential staging. Settle its continuity before
        // acknowledging the runner hold and carry the admitted result to apply.
        const admittedContinuity = new Map<ConnectedServiceId, Readonly<{
          basis: SwitchContinuityInput;
          result: SessionConnectedServiceSwitchContinuity;
        }>>();
        if (admittedSelection) {
          const nextByServiceId = resolveNextEffectiveBindings({
            previousByServiceId, requestedByServiceId: admittedSelection.effectiveByServiceId,
          });
          const continuityInput = trackedSwitchContinuityInput({
            tracked, sessionId, agentId, previousBindings, normalizedBindings: admittedSelection.normalized,
          });
          const brokeredModelPool = usesBrokeredTeamModel(tracked)
            ? await input.resolveNativeModelPool?.(tracked, previousBindings)
            : null;
          for (const [serviceId, next] of nextByServiceId) {
            const previous = previousByServiceId.get(serviceId) ?? null;
            if (next.source !== 'native' || admittedSelection.retired.has(serviceId)
              || !effectiveBindingChanged(previous, next)) continue;
            const basis = projectSwitchContinuity({ ...continuityInput, serviceId, previous, next }, brokeredModelPool, input.ownMachine ?? true);
            const result = await input.resolveContinuity(basis);
            if (result.mode === 'unsupported') {
              return await settleEvidence(continuityFailure(serviceId, result, switchReason));
            }
            admittedContinuity.set(serviceId, { basis, result });
          }
        }
        // A live choice may have taken the queue while the saved choice was being validated.
        if (confirmSavedChoice && turnDeferral.queue.hasRunnerHeldSwitch(sessionId)) return failureResult('switch_cancelled');
        const receipt = admittedSelection && {
          ok: true, action: 'restart_requested', normalizedBindings: admittedSelection.normalized,
          continuityByServiceId: {}, warnings: [],
        } satisfies SessionConnectedServiceAuthSwitchResult;
        const runnerHold = prepareRunnerHold && admittedSelection && receipt ? {
          receipt,
          credentialRevision: JSON.stringify(admittedSelection.normalized),
          ...(turnDeferral.queue.isTurnInFlight(sessionId) ? {} : { probe: {
            canStart: () => tracked.plannedRestartAdmission?.signal.aborted !== false,
            prepare: (signal: AbortSignal, acknowledge: () => void) => prepareRunnerHold(signal, acknowledge, tracked),
            onReleaseFailure: turnDeferral.onRunnerHoldReleaseFailure,
          } }),
          run: (hold: Parameters<typeof withConnectedServiceRunnerHold>[0]) => withConnectedServiceRunnerHold(
            hold, (signal, acknowledge) => prepareRunnerHold(signal, acknowledge, tracked), turnDeferral.onRunnerHoldReleaseFailure,
          ),
          keepOnShutdown: async (): Promise<SessionConnectedServiceAuthSwitchResult> => {
            if (confirmSavedChoice) return receipt;
            const { persistSessionBindings } = input;
            if (!persistSessionBindings) return failureResult('metadata_update_failed');
            try {
              const persisted = await persistSessionBindings({
                sessionId,
                normalizedBindings: admittedSelection.normalized,
                connectedServiceMaterializationIdentityV1: resolveMaterializationIdentityForAcceptedBindings({
                  existingIdentity: tracked.spawnOptions?.connectedServiceMaterializationIdentityV1,
                  normalizedBindings: admittedSelection.normalized,
                }),
              });
              if (persisted?.endedUsageLimitWait) {
                await releaseReplacedUsageLimitWait?.({ sessionId, wait: persisted.endedUsageLimitWait });
              }
              return { ok: true, action: 'restart_requested', normalizedBindings: admittedSelection.normalized,
                continuityByServiceId: {}, warnings: [] };
            } catch {
              return failureResult('metadata_update_failed');
            }
          },
          onSettledAfterAcknowledgement: async (result: unknown) => {
            await settleEvidence(result && typeof result === 'object' && 'ok' in result && typeof result.ok === 'boolean'
              ? result as SessionConnectedServiceAuthSwitchResult : failureResult('restart_failed'));
          },
        } : undefined;
        const result = await turnDeferral.queue.requestSwitch({
          sessionId,
          source: 'manual',
          policy: 'defer_until_turn_boundary',
          target: normalizeSwitchTarget({
            serviceId,
            profileId: binding.source === 'connected' ? binding.profileId : undefined,
            groupId: binding.source === 'connected' && binding.selection === 'group' ? binding.groupId : undefined,
            generation: input.request.expectedGroupGenerationByServiceId?.[serviceId],
          }),
          requestIdentity: randomUUID(),
          ...(binding.source === 'team_resource' ? {} : { announcedSwitch: {
            serviceId,
            groupId: binding.source === 'connected' && binding.selection === 'group' ? binding.groupId : null,
            toProfileId: binding.source === 'connected' ? binding.profileId ?? null : null,
          } }),
          signal: turnDeferral.signal,
          runnerHold,
          runSwitch: (signal, acknowledge, admission) => apply(signal, acknowledge, admission, (current) => {
            const admitted = admittedContinuity.get(current.serviceId);
            if (admitted && current.tracked === tracked && isDeepStrictEqual(admitted.basis, current)) {
              return Promise.resolve(admitted.result);
            }
            return input.resolveContinuity(current);
          }),
        }).catch((error: unknown): SessionConnectedServiceAuthSwitchResult => {
          if (error instanceof ConnectedServiceSwitchDeferralConflictError && error.code === 'switch_cancelled') {
            return { ok: false, errorCode: error.code, serviceId };
          }
          if (error instanceof SessionRunnerRestartAdmissionUnsupportedError) {
            return failureResult('restart_failed', { serviceId, ...restartFailure(switchReason,
              new ConnectedServiceRestartNotCompletedError('restart_admission_unsupported')) });
          }
          if (error instanceof SessionRunnerRestartAdmissionBusyError) {
            return failureResult('restart_failed', { serviceId, ...restartFailure(switchReason,
              new ConnectedServiceRestartNotCompletedError('turn_in_progress')) });
          }
          throw error;
        });
        if (result && typeof result === 'object' && 'ok' in result && typeof result.ok === 'boolean') {
          const switchResult = result as SessionConnectedServiceAuthSwitchResult;
          if (!switchResult.ok && switchResult.errorCode === 'switch_cancelled') return switchResult;
          return await settleEvidence(switchResult);
        }
        return { ok: false, errorCode: 'switch_cancelled', serviceId };
      }
    }
  }
  return await settleEvidence(await apply());

  async function settleEvidence(result: SessionConnectedServiceAuthSwitchResult): Promise<SessionConnectedServiceAuthSwitchResult> {
    const unappliedSavedChoice = !result.ok && onSavedChoiceRefused !== undefined;
    if (unappliedSavedChoice) {
      if (result.errorCode === 'switch_cancelled') return result;
      onSavedChoiceRefused?.();
    }
    if (!input.dryRun && (unappliedSavedChoice || result.ok || result.errorCode !== 'restart_disallowed_by_execution_policy')) {
      await admitSettledSwitchEvidence(async () => await emitFailedSwitchAttemptEvent({
        emitSessionEvent: input.emitSessionEvent,
        sessionId,
        result,
        reason: input.runtimeAuthApplyReason,
        unappliedSavedChoice,
      }));
    }
    return result;
  }
}
