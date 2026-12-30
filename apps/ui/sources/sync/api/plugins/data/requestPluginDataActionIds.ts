import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';

export function isMachineServicesHttpRequest(contribution: PluginContributionIdentityV1): boolean {
    return contribution.pluginId === HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 && contribution.localId === 'http/request';
}
