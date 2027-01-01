import * as React from 'react';
import type { DeploymentReadDemandV1 } from '@happier-dev/deployments';
import type { DeploymentVersionDraftLinksV1, DeploymentVersionServingV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { useDeploymentTestLinks, type DeploymentTestLink } from './useDeploymentTestLinks';
import { useTestNextStep, type TestNextStep } from './useTestNextStep';

export type TestMakingFacts = Readonly<{ links: readonly DeploymentTestLink[]; nextStep: TestNextStep }>;

/** Where a change is being made and what comes next, for each page that shows it. */
export function TestMaking({ lifetime, projectSourceId, demand, made, onStart, children }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
    demand: DeploymentReadDemandV1;
    made: Readonly<{ environmentId: string; key: string; links?: DeploymentVersionDraftLinksV1; serving?: DeploymentVersionServingV1; choices: readonly Readonly<{ id: string; name: string | null }>[] }>;
    onStart?: () => void;
    children: (facts: TestMakingFacts) => React.ReactNode;
}>) {
    const address = { projectSourceId, environmentId: made.environmentId };
    const links = useDeploymentTestLinks(lifetime, address, made, demand);
    const nextStep = useTestNextStep(lifetime, address, made, demand, onStart);
    return children({ links, nextStep });
}
