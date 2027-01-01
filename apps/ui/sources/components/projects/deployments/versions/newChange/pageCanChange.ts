import type { DeploymentRuntimeTargetV1 } from '@happier-dev/protocol/deployments/deploymentTargetV1';
import type { DeploymentPages } from '../useDeploymentPages';

type DeploymentPageFacts = Pick<DeploymentPages, 'address'> & Readonly<{
    runtimeTarget: Pick<DeploymentRuntimeTargetV1, 'accepts'> | null;
    /** A release runs here now. */
    released: boolean;
}>;

export function pageCanChange(environment: DeploymentPageFacts): 'yes' | 'app' | 'noAddress' | 'noDomain' {
    const outputs = environment.runtimeTarget?.accepts;
    if (outputs?.length && outputs.every(output => output === 'native')) return 'app';
    if (environment.address !== null) return 'yes';
    return environment.released ? 'noDomain' : 'noAddress';
}
