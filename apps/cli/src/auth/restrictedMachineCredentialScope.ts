import { matchesRestrictedPressedWorkflowRunV1, readAuthTokenProvenance, RestrictedMachineCredentialScopeV1Schema, type RestrictedMachineCredentialScopeV1 } from '@happier-dev/protocol/auth/authToken';
import { REVIEW_START_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { isPlainRestrictedBackgroundStartBindingV1, isRestrictedWorkflowStartBindingV1, isScopedDetachedRunBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { startsWithoutRequesterAccountKeyV1 } from '@happier-dev/protocol/sessions/creation/enrolledWorkflowRunStepV1';

import { decodeJwtPayload, readAccountSignInIdFromToken } from '@/cloud/decodeJwtPayload';
import { readRestrictedSessionBirthCarrier, readRestrictedSessionWorkflowStep } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';

/** A routing hint only. The Home verifies the bearer and its installed binding. */
export function readRestrictedMachineCredentialScope(token: string) {
  const claims = decodeJwtPayload(token);
  if (readAuthTokenProvenance(claims, { allowLegacyHome: false })?.provenance.kind !== 'restricted_machine') {
    return undefined;
  }
  const extras = claims?.extras;
  const rawScope = claims?.restrictedMachine
    ?? (extras && typeof extras === 'object' && 'restrictedMachine' in extras ? extras.restrictedMachine : undefined);
  const scope = RestrictedMachineCredentialScopeV1Schema.safeParse(rawScope);
  if (!scope.success || !readAccountSignInIdFromToken(token) || scope.data.machineId === '.' || scope.data.machineId === '..') {
    return null;
  }
  return scope.data;
}

/** Match the installed birth contract. The Action owner verifies the signed root with Home. */
export function matchesInstalledRestrictedSpawnScope(
  scope: RestrictedMachineCredentialScopeV1 | null | undefined,
  authorization: ExternalActionExecutionAuthorizationV1,
): boolean {
  const { binding, requesterAccountContext } = authorization;
  const workflowStep = readRestrictedSessionWorkflowStep(authorization);
  return matchesInstalledRestrictedSpawnBinding(scope, binding)
    // A step of this computer's enrolled Run starts only from the step loop that holds that Run here.
    && (!binding.enrolledWorkflowRunStep || workflowStep?.runId === binding.enrolledWorkflowRunStep.runId)
    // A plain Restricted Review can carry launch choices to this installation without lending an Account sign-in.
    && (isPlainRestrictedBackgroundStartBindingV1(binding)
      ? !requesterAccountContext || requesterAccountContext.installationId === binding.installationId
      : Boolean(requesterAccountContext || readRestrictedSessionBirthCarrier(authorization)?.workflowStep)
        === (binding.accountEncryptionMode !== 'plain'))
    && !authorization.managedFiniteWake;
}

export function matchesInstalledRestrictedWorkflowStartScope(
  scope: RestrictedMachineCredentialScopeV1 | null | undefined,
  authorization: ExternalActionExecutionAuthorizationV1,
): boolean {
  const { binding, requesterAccountContext } = authorization;
  if (!isRestrictedWorkflowStartBindingV1(binding)) return false;
  const confirmation = binding.workflowRequesterConfirmation;
  const enrollment = scope?.managedEnrollment;
  // A Full installation can receive a guest's signed Restricted grant without a Restricted sign-in.
  const restrictedDestination = scope === undefined
    ? binding.restrictedTarget === true && binding.accountId !== binding.custodianAccountId
    : scope !== null && confirmation !== undefined && matchesRestrictedPressedWorkflowRunV1(scope, confirmation.runId)
      && isInstalledRestrictedDestination(scope, binding);
  return Boolean(restrictedDestination && confirmation
    && (enrollment ? confirmation.brokerRental?.managedId === enrollment.managedId : !confirmation.brokerRental)
    && !binding.sealsRequesterSignIn
    && (requesterAccountContext ? requesterAccountContext.installationId === binding.installationId
      : binding.accountEncryptionMode === 'plain'));
}

/**
 * A direct Run uses the signed scope of this installation. The Run owner resolves
 * every follow-up against the requester recorded at start.
 */
export function matchesInstalledScopedDetachedRun(
  scope: RestrictedMachineCredentialScopeV1 | null | undefined,
  authorization: ExternalActionExecutionAuthorizationV1,
): boolean {
  const { binding, requesterAccountContext } = authorization;
  const restrictedDestination = scope === undefined ? binding.restrictedTarget === true
    : scope !== null && isInstalledRestrictedDestination(scope, binding);
  return Boolean(restrictedDestination && isScopedDetachedRunBindingV1(binding)
    && (binding.accountEncryptionMode === 'e2ee' ? requesterAccountContext?.installationId === binding.installationId
      : !requesterAccountContext));
}

export function matchesInstalledRestrictedActionScope(
  scope: RestrictedMachineCredentialScopeV1 | null | undefined,
  authorization: ExternalActionExecutionAuthorizationV1,
): boolean {
  return matchesInstalledRestrictedSpawnScope(scope, authorization)
    || matchesInstalledScopedDetachedRun(scope, authorization)
    || matchesInstalledRestrictedWorkflowStartScope(scope, authorization)
    || authorization.binding.requesterOperationRead === true && Boolean(scope && isInstalledRestrictedDestination(scope, authorization.binding));
}

function isInstalledRestrictedDestination(scope: RestrictedMachineCredentialScopeV1, binding: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  return scope.homeId === binding.serverIdentityId && scope.machineId === binding.machineId && scope.installationId === binding.installationId;
}

/** The signed start itself, without the one-time input its first launch opened. A reopening has only this. */
export function matchesInstalledRestrictedSpawnBinding(
  scope: RestrictedMachineCredentialScopeV1 | null | undefined,
  binding: ExternalActionExecutionAuthorizationV1['binding'],
): boolean {
  const restrictedDestination = scope === undefined ? binding.restrictedTarget === true
    : scope !== null && isInstalledRestrictedDestination(scope, binding);
  return Boolean(restrictedDestination && (binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 || binding.actionId === REVIEW_START_ACTION_ID_V1)
    // From whichever of the person's sign-ins it was made: this start brings none of them here.
    && 'authentication' in binding
    && (binding.actionId === REVIEW_START_ACTION_ID_V1
      ? binding.accountId !== binding.custodianAccountId || binding.restrictedTarget === true
      : startsWithoutRequesterAccountKeyV1(binding))
    && (!binding.enrolledWorkflowRunStep || (binding.enrolledWorkflowRunStep.pressed
      ? scope === undefined || (scope !== null && matchesRestrictedPressedWorkflowRunV1(scope, binding.enrolledWorkflowRunStep.runId))
      : scope?.managedEnrollment?.requestId === binding.enrolledWorkflowRunStep.runId))
    && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
    && (binding.accountEncryptionMode === 'plain'
      || (binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
        ? binding.restrictedSessionSpawnCodec === true && binding.restrictedSpawnBeforeActionSelection !== undefined
        : binding.restrictedReviewStartCodec === true))
    && (binding.actionId === REVIEW_START_ACTION_ID_V1 || (!binding.sessionActionOrigin && !binding.sessionActionSource))
    && !binding.workflowActionOrigin
    && !binding.managedAdmission && !binding.managedContinuation && !binding.managedAccountExecutor
    && !binding.sessionPresetAcquisition && !binding.nativeCredentialSpawnChild
    && !binding.handoffAdmission && !binding.handoffContinuation && !binding.handoffPreflight);
}
