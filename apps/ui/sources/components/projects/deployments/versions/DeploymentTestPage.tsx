import * as React from 'react';
import type { DeploymentReadDemandV1 } from '@happier-dev/deployments';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { DeploymentTestView } from './DeploymentTestView';
import { useDeploymentTestLinks } from './useDeploymentTestLinks';

/** One test, with where it was made. What comes next before it starts stands on the draft's and the flag's page. */
export function DeploymentTestPage({ lifetime, projectSourceId, demand, ...view }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
    demand: DeploymentReadDemandV1;
}> & Omit<React.ComponentProps<typeof DeploymentTestView>, 'links'>) {
    const links = useDeploymentTestLinks(lifetime, { projectSourceId, environmentId: view.version.environmentId }, view.version, demand);
    return <DeploymentTestView {...view} links={links} />;
}
