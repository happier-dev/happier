import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { useProjectSourceName } from '@/components/projects/sources/useProjectSources';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { useDeploymentAccountController } from './useDeploymentProject';
import { useDeploymentNamedEnvironments } from './useDeploymentReads';

/** "App · Environment" for a surface that only holds an Environment's id (an Inbox row); null until its name is read. */
export function useDeploymentEnvironmentPlace(serverId: string | null, environmentId: string | null): string | null {
    const { binding } = useServerCredentialAccountScopeBinding(environmentId ? serverId : null);
    const presented = useLayoutPresentationActive();
    const demand = React.useMemo(() => ({ mounted: true, visible: presented, focused: presented }), [presented]);
    const environmentIds = React.useMemo(() => environmentId ? [environmentId] : [], [environmentId]);
    const controller = useDeploymentAccountController(binding, environmentId !== null, demand, environmentId);
    const named = useDeploymentNamedEnvironments(controller, environmentIds, demand)?.find(item => item.environment.id === environmentId);
    const app = useProjectSourceName(binding, named?.environment.projectSourceId ?? null);
    return named ? joinHappierFacts(app, named.title) : null;
}
