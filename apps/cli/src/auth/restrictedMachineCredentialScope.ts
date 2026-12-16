import { readAuthTokenProvenance, RestrictedMachineCredentialScopeV1Schema, type RestrictedMachineCredentialScopeV1 } from '@happier-dev/protocol/auth/authToken';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';

import { decodeJwtPayload, readAccountSignInIdFromToken } from '@/cloud/decodeJwtPayload';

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
  const { binding } = authorization;
  const restrictedDestination = scope === undefined ? binding.restrictedTarget === true
    : scope !== null && scope.homeId === binding.serverIdentityId
      && scope.machineId === binding.machineId && scope.installationId === binding.installationId;
  return Boolean(restrictedDestination && binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
    && 'authentication' in binding && binding.authentication.kind === 'account'
    && binding.accountId !== binding.custodianAccountId
    && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
    // An encrypted Account's start travels sealed to this installation; a plain Account sends nothing private.
    && (binding.accountEncryptionMode === 'plain' ? !authorization.requesterAccountContext
      : binding.restrictedSessionSpawnCodec === true && binding.restrictedSpawnBeforeActionSelection !== undefined
        && authorization.requesterAccountContext)
    && !authorization.managedFiniteWake
    && !binding.sessionActionOrigin && !binding.sessionActionSource && !binding.workflowActionOrigin
    && !binding.managedAdmission && !binding.managedContinuation && !binding.managedAccountExecutor
    && !binding.sessionPresetAcquisition && !binding.nativeCredentialSpawnChild
    && !binding.handoffAdmission && !binding.handoffContinuation && !binding.handoffPreflight);
}
