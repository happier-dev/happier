import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-key';

import type {
    ResolvedContributionProvenance,
} from './types';

export {
    indexAgentRoutingIdsByContributionIdentity,
    readAgentRoutingIdForContributionIdentity,
    resolveAgentContributionQualifiedId,
    resolveAgentRoutingId,
} from '@happier-dev/agents/runtime/identity/routing';

/**
 * Resolves the host routing id for one contributed Agent.
 *
 * Durable Agent identity is `{pluginId, localId}`. Two independently authored
 * plugins may legitimately declare the same natural local id — `assistant` is
 * the obvious example — so the routing id an installed Agent is keyed, looked
 * up, selected and dispatched by has to carry the owning Plugin id as well.
 *
 * Bundled first-party Agents keep their unqualified released identifier: those
 * ids already travel in persisted Sessions, CLI subcommands and wire targets,
 * and the bundled set is generated, closed and collision-free. That is the one
 * boundary concession, not an alias table: nothing maps a qualified identity
 * back onto a different Agent's id.
 */
export function resolveContributedAgentRoutingId(params: Readonly<{
    pluginId: string;
    localId: string;
    provenance: ResolvedContributionProvenance;
}>): string {
    return params.provenance === 'first_party'
        ? params.localId
        : buildQualifiedPluginContributionKey({
            pluginId: params.pluginId,
            localId: params.localId,
        });
}
