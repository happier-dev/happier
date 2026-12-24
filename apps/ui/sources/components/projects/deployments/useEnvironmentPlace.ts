import * as React from 'react';
import { readPlatformResourceName } from '@happier-dev/deployments';

import { useProjectSourceNameReading } from '@/components/projects/sources/useProjectSources';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useServerScopedMachineName } from '@/sync/store/hooks';
import { t } from '@/text';

import { formatDeploymentLiveAddress } from './deploymentLiveAddressFacts';
import { useDeploymentAccountController } from './useDeploymentProject';
import { useDeploymentLiveAddress } from './useDeploymentLiveAddress';
import { useEnvironmentRecord } from './useEnvironmentName';

/**
 * Which Environment a request is about, in the words a person knows it by: its Project, its own name, where it runs
 * and the address it is reached at now. A Project or name still being read holds its place with the loading word;
 * the place and address are null until known.
 */
export function useEnvironmentPlace(serverId: string | null, environmentId: string | null) {
    const { value, settled } = useEnvironmentRecord(serverId, environmentId);
    const { binding } = useServerCredentialAccountScopeBinding(environmentId ? serverId : null);
    const reading = environmentId !== null && serverId !== null && !settled && value === null;
    const project = useProjectSourceNameReading(binding, value?.environment.projectSourceId ?? null);
    const runtime = value?.runtimeTargetLink ?? null;
    const machine = useServerScopedMachineName(serverId, runtime?.machines.length === 1 ? runtime.machines[0] : null);
    const active = environmentId !== null;
    const demand = React.useMemo(() => ({ mounted: active, visible: active, focused: active }), [active]);
    const controller = useDeploymentAccountController(binding, active, demand, environmentId);
    const url = useDeploymentLiveAddress(controller, environmentId, runtime?.activeDeploymentId ?? null, demand).address?.url;
    // Own computers are named by the computer, a platform by the project or service it runs there.
    const platform = readPlatformResourceName(value?.targetLinks.find(row => row.targetLink.id === runtime?.id)?.content);
    const projectName = project.name ?? (reading || project.resolving ? t('common.loading') : null);
    const environmentName = value?.content?.name ?? (reading ? t('common.loading') : null);
    const where = machine ?? platform;
    const address = url ? formatDeploymentLiveAddress(url) : null;
    return React.useMemo(() => ({ projectName, environmentName, where, address }), [projectName, environmentName, where, address]);
}
