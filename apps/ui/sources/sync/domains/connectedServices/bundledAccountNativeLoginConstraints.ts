import {
    BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS,
    BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS,
    BUNDLED_CANONICAL_AGENT_DECLARATIONS,
} from '@/agents/registry/generatedBundledPluginEntries';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveProviderConnectedAccountDeclarationsV1 } from '@happier-dev/protocol/providers/contributions';
import { resolveConnectedAccountNativeLoginConstraintsV1, type ConnectedAccountAgentDeclarationV1 } from '@happier-dev/protocol/teams';
import type { ConnectedAccountUiProjectionEntryV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';

/** The bundled Agents with the Account services they sign in with. */
export const BUNDLED_CONNECTED_ACCOUNT_AGENTS: readonly ConnectedAccountAgentDeclarationV1[] = Object.values(BUNDLED_CANONICAL_AGENT_DECLARATIONS).flatMap(declaration => declaration.cli?.displayName ? [{
    identity: declaration.identity,
    title: declaration.cli.displayName,
    providerRequirements: declaration.providerRequirements,
    connectedAccounts: declaration.connectedAccounts.map(purpose => ({
        service: qualifyPluginContributionReferenceV1(purpose.service, declaration.identity.pluginId),
    })),
}] : []);

/** Static bundled declarations are available before a Machine or Account projection answers. */
export function readBundledAccountNativeLoginConstraints(service: PluginContributionIdentityV1): NonNullable<ConnectedAccountUiProjectionEntryV1['nativeLoginRequiredBy']> {
    return resolveConnectedAccountNativeLoginConstraintsV1(service, BUNDLED_CONNECTED_ACCOUNT_AGENTS);
}

/**
 * Whether this Account service only works as somebody's own login: every Agent that uses it needs that, and no
 * Agent or Provider reaches it through the machine that holds it. Only a bundled service answers; an installed
 * plugin's consumers aren't all known here, so its use stays offered.
 */
export function isBundledAccountServiceOwnLoginOnly(service: PluginContributionIdentityV1): boolean {
    const key = buildQualifiedPluginContributionKey(service);
    if (!Object.hasOwn(BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS, key)) return false;
    const uses = (declared: readonly Readonly<{ service: PluginContributionIdentityV1 }>[] | undefined) =>
        declared?.some(purpose => buildQualifiedPluginContributionKey(purpose.service) === key) === true;
    return readBundledAccountNativeLoginConstraints(service).length > 0
        && !BUNDLED_CONNECTED_ACCOUNT_AGENTS.some(agent => agent.providerRequirements && uses(agent.connectedAccounts))
        && !Object.values(BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS).some(({ contributionKey, definition }) => {
            const identity = parseQualifiedPluginContributionKey(contributionKey);
            return identity !== null && uses(resolveProviderConnectedAccountDeclarationsV1({ identity, definition }).connectedAccounts);
        });
}
