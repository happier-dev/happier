import { formatAgentLikeIdForDisplay as formatAgentId } from '@happier-dev/agents/presentation';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, isCustomAcpAgentContributionIdentityV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { readLegacyCustomAcpAgentCarrier } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { isBackendTargetKeyV2, parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readAcpDefinitionDisplayIdV1 } from '@happier-dev/protocol/registries/registrySourcesV1';

import { t } from '@/text';

/**
 * The name of an Agent no catalog here names, from its id, qualified id or target key. An Agent somebody set up
 * themselves is a custom one to everybody without its definition; any other id reads as its own part, never its plugin's.
 */
export function formatAgentLikeIdForDisplay(id: string | null | undefined): string {
    const value = String(id ?? '').trim();
    if (readLegacyCustomAcpAgentCarrier(value)) return t('crews.customAgent');
    const target = isBackendTargetKeyV2(value) ? parseBackendTargetKeyV2(value) : null;
    const identity = target?.kind === 'agent' ? target.identity : parseQualifiedPluginContributionKey(value);
    if (identity ? isCustomAcpAgentContributionIdentityV1(identity) : value === CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.localId) {
        return t('crews.customAgent');
    }
    return formatAgentId(readAcpDefinitionDisplayIdV1(identity?.localId ?? (target?.kind === 'backend' ? target.backendId : value)));
}
