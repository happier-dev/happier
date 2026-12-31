import type { DeploymentReadControllerV1, DeploymentReadDemandV1 } from '@happier-dev/deployments';

import { deploymentAddressExpected, deploymentLiveAddressDemand, resolveDeploymentLiveAddress, type DeploymentLiveAddress } from './deploymentLiveAddressFacts';
import { useDeploymentEnvironmentDomains, useReceiptRead } from './useDeploymentReads';

/**
 * The address the version an Environment runs now is reached at, read from its receipt and, where the platform reports
 * none, from its Domains. `none`: both are read and there is no address to wait for. `reading`: one of them is still being read.
 */
export function useDeploymentLiveAddress(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
  activeDeploymentId: string | null, demand: DeploymentReadDemandV1,
): Readonly<{ address: DeploymentLiveAddress | null; none: boolean; reading: boolean }> {
  const serving = useReceiptRead(controller, activeDeploymentId ? environmentId : null, activeDeploymentId, demand);
  const value = serving.snapshot.value;
  const active = value?.content ? value : null;
  const needsDomains = deploymentLiveAddressDemand(active, true);
  const domains = useDeploymentEnvironmentDomains(needsDomains ? controller : null, needsDomains ? environmentId : null, demand);
  const address = active ? resolveDeploymentLiveAddress(active, domains.result.items, true) : null;
  const none = !address?.url && active !== null && needsDomains
    && (domains.result.status === 'empty' || domains.result.status === 'ready')
    && !deploymentAddressExpected(active, domains.result.items, true);
  const unread = ({ value: read, status }: Readonly<{ value: unknown; status: string }>) => read === null && status !== 'unavailable';
  const reading = !address?.url && activeDeploymentId !== null && (unread(serving.snapshot) || needsDomains && unread(domains.snapshot));
  return { address, none, reading };
}
