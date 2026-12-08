import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';

type ServiceExport = NonNullable<NonNullable<DeploymentEnvironmentContentV1['ownServer']>['serviceExports']>[number];

/** A private export is shared through a joined network or the Happier network; every surface reads it here. */
export function isPrivateServiceExport(entry: ServiceExport): boolean {
  return entry.exposure === 'privateNetwork' || entry.transport?.kind === 'iroh';
}
