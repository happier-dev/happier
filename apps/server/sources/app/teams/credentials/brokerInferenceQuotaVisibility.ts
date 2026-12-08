import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams';

/** An admitted inference request can disclose quota only for a direct share of the exact source. */
export function canDiscloseBrokerInferenceQuota(
    resourceQuotaVisible: boolean,
    source: TeamCredentialSourceBindingV1,
    throughPool = false,
): boolean {
    return resourceQuotaVisible && source.kind !== 'connected_pool' && !throughPool;
}
