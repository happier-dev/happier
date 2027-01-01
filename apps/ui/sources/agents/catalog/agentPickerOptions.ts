import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import type { TranslationKey } from '@/text';
import type { AgentId } from '@/agents/registry/registryCore';
import { getAgentCore } from '@/agents/registry/registryCore';

import { resolveBundledAgentIdFromContributionIdentity } from './resolveBundledAgentIdFromContributionIdentity';

/** Exact source for a choice whose Agent title can also name an independent contribution. */
export function formatQualifiedAgentPickerLabel(identity: PluginContributionIdentityV1, title?: string): string {
    const bundledId = resolveBundledAgentIdFromContributionIdentity(identity);
    if (bundledId) return title ?? formatAgentLikeIdForDisplay(bundledId);
    const qualifiedId = buildQualifiedPluginContributionKey(identity);
    return joinHappierFacts(title ?? formatAgentLikeIdForDisplay(qualifiedId), qualifiedId);
}

export type AgentPickerOption = Readonly<{
    agentId: AgentId;
    title: string;
    subtitleKey: TranslationKey;
    iconName: string;
}>;

/**
 * Legacy picker rows use catalog names and bundled subtitle/icon metadata.
 * Installed Agents are offered through the backend catalog with their own
 * contributed presentation.
 */
export function getAgentPickerOptions(agentIds: readonly AgentId[]): readonly AgentPickerOption[] {
    return agentIds.flatMap((agentId) => {
        const core = getAgentCore(agentId);
        if (!core) return [];
        return [{
            agentId,
            title: formatAgentLikeIdForDisplay(core.id),
            subtitleKey: core.subtitleKey,
            iconName: core.ui.agentPickerIconName,
        }];
    });
}
