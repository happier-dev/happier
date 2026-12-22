import type { ExecutionRunProjectLaunchContext } from '@/agent/runtime/registry/engineRegistryTypes';
import type { ExecutionRunState } from './executionRunTypes';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';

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

export function isExecutionRunInRequesterAccountScope(
  run: Readonly<{ requesterWorkAttributionV1?: Pick<RequesterWorkAttributionV1, 'accountId'> }>,
  requesterAccountId: string | undefined,
  installedAccountId?: string,
): boolean {
  const ownerAccountId = resolveExecutionRunRequesterAccountId(run, installedAccountId);
  return Boolean(requesterAccountId && ownerAccountId === requesterAccountId);
}

/**
 * Whether this Run belongs to the installed Account. Every identity it was admitted with must
 * match, and a null native requester does not.
 */
export function isInstalledAccountExecutionRun(
  input: Readonly<{
    run?: Pick<ExecutionRunState, 'requesterWorkAttributionV1' | 'executionAuthorization' | 'nativeRequester'>;
    launch?: Pick<ExecutionRunProjectLaunchContext, 'ingress' | 'requester'>;
    installedAccountId: string | undefined;
  }>,
): boolean {
  const { run, launch, installedAccountId } = input;
  const admitted = [
    run?.executionAuthorization?.binding.accountId,
    run?.requesterWorkAttributionV1?.accountId,
    run?.nativeRequester?.requester.accountId,
    launch?.ingress?.callerInputAuthorization?.binding.accountId,
    launch?.ingress?.machineAdmission?.actorAccountId,
    launch?.ingress?.requesterSessionBootstrap?.attribution.accountId,
    launch?.requester?.bootstrap.attribution.accountId,
  ];
  return run?.nativeRequester !== null
    && admitted.every(accountId => accountId === undefined || accountId === installedAccountId);
}
