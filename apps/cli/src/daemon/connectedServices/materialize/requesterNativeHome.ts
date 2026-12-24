import { join } from 'node:path';
import type { ConnectedServiceStateSharingDescriptor } from '@/agent/catalog/types';

/** Whether the Agent can work from a home of the Session's own, for another person or for this computer's owner. */
export function supportsConnectedServiceNativeHome(
  descriptor: ConnectedServiceStateSharingDescriptor | null | undefined,
  requesterOwned: boolean,
): boolean {
  return descriptor?.providerSupportStatus === 'supported'
    || (requesterOwned && descriptor?.nativeHome?.requesterEnvironment !== undefined);
}

/**
 * The environment that makes `nativeRoot` another person's whole Agent home. The
 * launch and a move of the Session both read it here, so they name one place.
 */
export function resolveRequesterNativeHomeEnvironment(
  nativeRoot: string,
  nativeHome: NonNullable<ConnectedServiceStateSharingDescriptor['nativeHome']>,
): Readonly<Record<string, string>> {
  return {
    [nativeHome.environmentKey]: nativeRoot,
    ...nativeHome.requesterEnvironment?.values,
    ...Object.fromEntries(Object.entries(nativeHome.requesterEnvironment?.paths ?? {})
      .map(([key, relativePath]) => [key, join(nativeRoot, relativePath)])),
  };
}
