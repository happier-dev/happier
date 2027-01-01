import { readSessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import { parseQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

import { getAgentCore } from '@/agents/catalog/catalog';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/resolveBundledAgentIdFromContributionIdentity';
import { useProjectedConnectedServicesRegistry, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readSessionAgentLabel } from '@/components/sessions/companion/summary/useSessionSummaryModel';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { resolveSessionUsageAccount } from '@/sync/domains/connectedServices/resolveSessionUsageAccount';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

/** The name of the account that pays for the viewer's own Session. Null while somebody else may pay (a pool, a Team's key, a model Provider) or it isn't recorded. */
export function useSessionOwnAccountName(session: Session | null): string | null {
    const registry = useProjectedConnectedServicesRegistry();
    const localize = useProjectedPluginLocalizedTextResolver();
    const metadata = session ? readSessionOwnerMetadataView(session) : null;
    const agentId = session ? readSessionPresentationAgentId(session) : null;
    if (!session || !metadata || !agentId || readSessionProviderBindingMetadataV1(metadata)) return null;
    const account = resolveSessionUsageAccount({ metadata, agentId });
    // An Agent whose plugin brings the account goes by one name with it; OpenCode signs in with somebody else's.
    const isItsOwn = (service: PluginContributionIdentityV1 | null) => service !== null
        && resolveBundledAgentIdFromContributionIdentity({ pluginId: service.pluginId, localId: agentId }) !== null;
    if (account.status === 'known' && account.groupId === null) {
        const { service } = account.account;
        return (isItsOwn(service) ? readSessionAgentLabel(session) : null)
            ?? resolveQualifiedConnectedServiceRegistryDisplayName(registry, service, t, localize);
    }
    return account.status === 'not_connected' && getAgentCore(agentId)?.connectedServices?.supportedServiceIds
        .some(id => isItsOwn(parseQualifiedPluginContributionKey(readBuiltInLegacyConnectedAccountServiceKeyIngress(id)))) ? readSessionAgentLabel(session) : null;
}
