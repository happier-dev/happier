import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { useProjectSourceName } from '@/components/projects/sources/useProjectSources';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { useDeploymentAccountController } from './useDeploymentProject';
import { useDeploymentEnvironmentRecord } from './useDeploymentReads';

/** "App · Environment" for a surface that only holds an Environment's id (an Inbox row); null until its name is read. */
export function useDeploymentEnvironmentPlace(serverId: string | null, environmentId: string | null): string | null {
    const { binding } = useServerCredentialAccountScopeBinding(environmentId ? serverId : null);
    const presented = useLayoutPresentationActive();
    const demand = React.useMemo(() => ({ mounted: true, visible: presented, focused: presented }), [presented]);
    const controller = useDeploymentAccountController(binding, environmentId !== null, demand, environmentId);
    const { snapshot } = useDeploymentEnvironmentRecord(controller, environmentId, demand);
    const record = snapshot.value;
    const app = useProjectSourceName(binding, record?.environment.projectSourceId ?? null);
    return joinHappierFacts(app, record?.content?.name);
}
