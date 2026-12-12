import type { AgentUiBehavior } from '@/agents/registry/registryUiBehavior';

export const AGY_UI_BEHAVIOR_OVERRIDE: AgentUiBehavior = {
    sessionUsage: {
        // Antigravity (`agy` ACP) emits active context occupancy via `usage_update` notifications
        // (`used` / `size`), while turn-end `PromptResponse.usage` (`acp-prompt-usage`) carries
        // cumulative multi-call turn sums rather than active context occupancy. Only explicitly
        // reported occupancy may be shown in the composer gauge.
        contextUsageBadge: 'reportedOnly',
    },
};
