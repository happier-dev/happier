import { buildDynamicModelProbeCacheKey } from '@/sync/domains/models/dynamicModelProbeCacheKey';
import { findRetainedDynamicModelName } from '@/sync/domains/models/dynamicModelProbeCache';
import { findBundledModelName, getModelOptionsForAgentType } from '@/sync/domains/models/modelOptions';

/**
 * The name for a model a saved choice names only by its id, from what this device already holds: its Agent's own
 * catalog, the list last read from that Agent on that Home, then the models the App itself knows. It asks no machine,
 * so a closed row reads it as cheaply as the id. Null when none of them names it.
 */
export function findKnownModelName(input: Readonly<{
    agentId: string | null;
    agentTargetKey: string;
    modelId: string;
    providerConnectionId?: string | null;
    serverId: string | null | undefined;
}>): string | null {
    const { agentId, modelId } = input;
    const declared = agentId ? getModelOptionsForAgentType(agentId).find((option) => option.value === modelId)?.label.trim() : undefined;
    if (declared && declared !== modelId) return declared;
    // Names are the catalog's, not one machine's: the lookup ignores which machine read the list.
    const catalogKey = input.serverId ? buildDynamicModelProbeCacheKey({ serverId: input.serverId, targetKey: input.agentTargetKey,
        providerConnectionId: input.providerConnectionId ?? null, machineId: 'any' }) : null;
    return (catalogKey ? findRetainedDynamicModelName(catalogKey, modelId) : null) ?? findBundledModelName(modelId);
}
