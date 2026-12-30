import type { DeploymentRuntimeTargetV1 } from '@happier-dev/protocol/deployments/deploymentTargetV1';
import type { DeploymentPages } from '../useDeploymentPages';

type DeploymentPageFacts = Pick<DeploymentPages, 'address'> & Readonly<{
    runtimeTarget: Pick<DeploymentRuntimeTargetV1, 'accepts'> | null;
}>;

export function pageCanChange(environment: DeploymentPageFacts): 'yes' | 'app' | 'noAddress' {
    const outputs = environment.runtimeTarget?.accepts;
    if (outputs?.length && outputs.every(output => output === 'native')) return 'app';
    return environment.address === null ? 'noAddress' : 'yes';
}
