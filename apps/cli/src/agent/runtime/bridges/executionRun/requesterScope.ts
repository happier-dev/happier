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
