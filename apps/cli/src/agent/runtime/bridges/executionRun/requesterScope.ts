import { isScopedDetachedRunBindingV1, isScopedReviewStartBindingV1, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';

import type { ExecutionRunProjectLaunchContext } from '@/agent/runtime/registry/engineRegistryTypes';
import type { ExecutionRunState } from './executionRunTypes';
import { readTurnSourceInput, type AgentInvocationTurnAdmissionWitness } from '@happier-dev/agent-session-host/runtimeTurnAdmissionWitness';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { StoredCredentials } from '@/persistence';

/** Explicit Run ownership wins; unattributed 0.2 Runs belong to the installed Account. */
export function resolveExecutionRunRequesterAccountId(
  run: Readonly<{ requesterWorkAttributionV1?: Pick<RequesterWorkAttributionV1, 'accountId'> }>,
  installedAccountId?: string,
): string | undefined {
  return run.requesterWorkAttributionV1?.accountId ?? installedAccountId;
}

/** In a protected Session only its requester's own Runs use that person's Account. An unrecorded requester counts as someone else. */
export function isProtectedSessionContributorRun(
  protectedRequesterAccountId: string,
  runRequesterAccountId: string | undefined,
): boolean {
  return runRequesterAccountId !== protectedRequesterAccountId;
}

export function isScopedDetachedRunAuthorization(authorization: ExternalActionExecutionAuthorizationV1 | undefined): boolean {
  const binding = authorization?.binding;
  return Boolean(binding && (isScopedDetachedRunBindingV1(binding) || isScopedReviewStartBindingV1(binding)));
}

export function isExecutionRunInRequesterAccountScope(
  run: Readonly<{ requesterWorkAttributionV1?: Pick<RequesterWorkAttributionV1, 'accountId'> }>,
  requesterAccountId: string | undefined,
  installedAccountId?: string,
): boolean {
  const ownerAccountId = resolveExecutionRunRequesterAccountId(run, installedAccountId);
  return Boolean(requesterAccountId && ownerAccountId === requesterAccountId);
}

/**
 * Whether this Run belongs to the installed Account. Its own record must name that Account and
 * no identity may differ. The launch can only disagree: resuming a Run does not make it one's own.
 */
export function isInstalledAccountExecutionRun(
  input: Readonly<{
    run?: Pick<ExecutionRunState, 'requesterWorkAttributionV1' | 'executionAuthorization' | 'nativeRequester'
      | 'admittedAccountId' | 'personStarterAccountId'>;
    launch?: Pick<ExecutionRunProjectLaunchContext, 'ingress' | 'requester'>;
    installedAccountId: string | undefined;
  }>,
): boolean {
  const { run, launch, installedAccountId } = input;
  if (!installedAccountId || run?.nativeRequester === null || run?.admittedAccountId === null
    || isScopedDetachedRunAuthorization(run?.executionAuthorization)
    || isScopedDetachedRunAuthorization(launch?.ingress?.callerInputAuthorization)) return false;
  const recorded = [
    run?.admittedAccountId,
    run?.requesterWorkAttributionV1?.accountId,
    run?.executionAuthorization?.binding.accountId,
    run?.nativeRequester?.requester.accountId,
  ];
  // Only legacy records with no custody stamp use the starter as the owner.
  if (!recorded.some(accountId => accountId !== undefined)) recorded.push(run?.personStarterAccountId);
  const launching = [
    launch?.ingress?.callerInputAuthorization?.binding.accountId,
    launch?.ingress?.machineAdmission?.actorAccountId,
    launch?.ingress?.requesterSessionBootstrap?.attribution.accountId,
    launch?.requester?.bootstrap.attribution.accountId,
  ];
  return recorded.includes(installedAccountId)
    && [...recorded, ...launching].every(accountId => accountId === undefined || accountId === installedAccountId);
}

/**
 * Whether the host of a Run can read the Sessions that Run starts, and so bring their result back to it. The daemon and the
 * host both ask this. An encrypted Account lends another computer its sign-in and public key only, never a key to its Sessions.
 */
export function canReadStartedSessions(signIn: Pick<StoredCredentials, 'encryption' | 'accountXWingPublicKey'>): boolean {
  return signIn.encryption !== null || signIn.accountXWingPublicKey === undefined;
}

/** Context carried with a started Session's return for an installed-Account Run. */
export function readOwnRunSessionStarter(
  run: Parameters<typeof isInstalledAccountExecutionRun>[0]['run'],
  installedAccountId: string | undefined,
  witness: AgentInvocationTurnAdmissionWitness,
) {
  if (!isInstalledAccountExecutionRun({ run, installedAccountId })) return undefined;
  const attribution = witness.actionRequestAttributionV1;
  if (attribution?.fromAnotherPerson || (attribution?.requester && attribution.requester.accountId !== installedAccountId)) return undefined;
  const source = readTurnSourceInput(witness);
  const requestLocalId = source.requestLocalId ?? source.sourceInputId;
  return {
    ...(requestLocalId ? { requestLocalId } : {}),
    ...(attribution ? { actionRequestAttributionV1: attribution } : {}),
    ...(witness.causalPermissionAuthority ? { causalPermissionAuthority: witness.causalPermissionAuthority } : {}),
  };
}

/**
 * Whether a Run that names no Account may use this Machine's own Agent sign-in. Only the owner can
 * have started one of these: a Run saved before the Account was recorded, and a Session start
 * through a Home whose receipt does not name the owner. Any other Run without an Account may not.
 */
export function isUnnamedOwnerExecutionRun(
  run: Pick<ExecutionRunState, 'requesterWorkAttributionV1' | 'executionAuthorization' | 'nativeRequester'
    | 'admittedAccountId' | 'admittedWithoutAccount' | 'personStarterAccountId'> | undefined,
): boolean {
  if (!run) return false;
  if (run.admittedAccountId === null) return run.admittedWithoutAccount === 'session_receipt';
  return [run.admittedAccountId, run.requesterWorkAttributionV1, run.executionAuthorization, run.nativeRequester,
    run.personStarterAccountId].every(identity => identity === undefined);
}

export type ExecutionRunLaunchAuthority = 'installed_account' | 'requester' | 'unattributed';

export function resolveExecutionRunLaunchAuthority(
  input: Parameters<typeof isInstalledAccountExecutionRun>[0] & Readonly<{
    run?: Parameters<typeof isUnnamedOwnerExecutionRun>[0];
  }>,
): ExecutionRunLaunchAuthority {
  if (isInstalledAccountExecutionRun(input)) return 'installed_account';
  return isUnnamedOwnerExecutionRun(input.run) ? 'unattributed' : 'requester';
}

/** A side question in a Session that belongs to another Account. */
export function isSideQuestionForAnotherAccount(
  run: Pick<ExecutionRunState, 'intent' | 'sessionId' | 'admittedAccountId' | 'requesterWorkAttributionV1' | 'executionAuthorization'>,
  sessionAccountId: string | undefined,
): boolean {
  return run.intent === 'side_question' && run.sessionId !== null && (run.admittedAccountId === null
    || [run.admittedAccountId, run.requesterWorkAttributionV1?.accountId, run.executionAuthorization?.binding.accountId]
      .some(accountId => accountId !== undefined && accountId !== sessionAccountId));
}
