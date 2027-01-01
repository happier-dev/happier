import {
    buildQualifiedPluginContributionKey,
    type PluginContributionIdentityV1,
} from '@happier-dev/protocol/plugins/contribution-identity';
import type { ResolvedActionContribution, ResolvedContributionRegistry } from './types';

/** Exact resolution at the committed registry owner, including identity-only withdrawals. */
export function resolveActionContribution(
    registry: Pick<ResolvedContributionRegistry, 'resolveActionContribution' | 'actionsById'>,
    identity: PluginContributionIdentityV1,
): ReturnType<NonNullable<ResolvedContributionRegistry['resolveActionContribution']>> {
    if (registry.resolveActionContribution) return registry.resolveActionContribution(identity);
    const action = readResolvedActionContribution(registry, identity);
    return action ? { status: 'available', action } : { status: 'unknown' };
}

/** Reads the canonical admitted declaration without enumerating or re-admitting it. */
export function readResolvedActionContribution(
    registry: Pick<ResolvedContributionRegistry, 'actionsById'>,
    identity: PluginContributionIdentityV1,
): ResolvedActionContribution | null {
    return registry.actionsById?.get(buildQualifiedPluginContributionKey(identity)) ?? null;
}

/** Bind Action resolution to the registry's admitted index and withdrawn identities. */
export function bindResolvedActionContribution(
    registry: Pick<ResolvedContributionRegistry, 'actionsById' | 'disabledActionIdentitiesByPluginId'>,
): NonNullable<ResolvedContributionRegistry['resolveActionContribution']> {
    const disabled = new Set(Object.values(registry.disabledActionIdentitiesByPluginId ?? {}).flat().map(buildQualifiedPluginContributionKey));
    return (identity) => {
        const key = buildQualifiedPluginContributionKey(identity);
        const action = registry.actionsById?.get(key);
        if (action) return { status: 'available', action };
        return disabled.has(key) ? { status: 'unavailable', errorCode: 'plugin_disabled' } : { status: 'unknown' };
    };
}
