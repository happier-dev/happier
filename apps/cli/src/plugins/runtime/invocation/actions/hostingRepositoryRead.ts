import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { isUnapprovedWorkForAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { normalizeScmHostingRepositoryIdentity, readScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity,
  type ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

/** The one repository a hosting read names. An input that also names one in another way, or asks where a new one could go, names none. */
function readNamedRepository(value: unknown): ScmHostingRepositoryIdentityV1 | null {
  const input = readRecord(value);
  if (!input.provider) return normalizeScmHostingRepositoryIdentity(readRecord(input.repository));
  return input.repository !== undefined || input.owner !== undefined || input.repositoryName !== undefined
    || input.defaultRepositoryName !== undefined || readRecord(input.reference).url !== undefined ? null : readScmHostingRepositoryIdentity(readRecord(input.provider));
}

/** Reading at a hosting service uses the executing Account's sign-in, so another person reaches only the repository of this Session's folder. */
export async function readsBeyondSessionRepository(context: ActionExecutorContext | undefined, input: unknown): Promise<boolean> {
  if (!isUnapprovedWorkForAnotherPersonV1(context)) return false;
  const named = readNamedRepository(input);
  return !named || !sameScmHostingRepositoryIdentity(named, await context?.readSessionRepository?.());
}
