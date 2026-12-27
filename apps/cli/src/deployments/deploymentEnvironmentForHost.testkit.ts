import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { hasDeploymentArtifactContentV1, isLiveDeploymentContentRowV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';

export function createLiveDeploymentEnvironmentDetailFixture() {
    const detail = createDeploymentEnvironmentDetailV1();
    if (!isLiveDeploymentContentRowV1(detail.environment)) throw new Error('Expected a live deployment Environment fixture');
    return { ...detail, environment: detail.environment };
}

export function requireDeploymentTargetLinkFixturesWithContent(links: DeploymentEnvironmentDetailV1['targetLinks']) {
    return links.map(row => {
        if (!hasDeploymentArtifactContentV1(row.targetLink)) throw new Error('Expected deployment Target Link fixture content');
        return { ...row, targetLink: row.targetLink };
    });
}
