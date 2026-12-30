import type { AgentUsageObservedPayloadV1 } from '@happier-dev/protocol/runtime/agentUsageObservedPayloadV1';

/** The usage source of an ACP `usage_update`: the Agent's own report closing a reply's usage. */
export const ACP_USAGE_UPDATE_SOURCE = 'acp-usage-update';

export function isNativeContextOnlyUsageObservation(
    event: AgentUsageObservedPayloadV1,
): event is AgentUsageObservedPayloadV1 & Required<Pick<AgentUsageObservedPayloadV1, 'context'>> {
    return event.scope === 'session_cumulative' && event.context !== undefined
        && event.context.source !== 'derived_estimate' && !event.tokens && !event.cost && !event.accounting && !event.promptCache;
}
