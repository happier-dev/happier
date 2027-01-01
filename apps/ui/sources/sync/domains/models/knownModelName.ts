import { buildDynamicModelProbeCacheKey } from '@/sync/domains/models/dynamicModelProbeCacheKey';
import { findRetainedDynamicModelName } from '@/sync/domains/models/dynamicModelProbeCache';
import {
    findBundledModelName,
    findModelOptionForEffectiveModelId,
    getModelOptionsForAgentType,
    resolveSessionModelLabel,
    supportsFreeformModelSelectionForSession,
    type ModelCatalogNames,
    type ModelOption,
} from '@/sync/domains/models/modelOptions';
import type { ComposerOptionsInputV1 } from '@happier-dev/protocol/embed';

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

/**
 * The name the composer gives the Agent's own chosen model, for every place that repeats that choice. The id itself
 * when nobody names it; null while the Agent's list, which may still name it, is being read.
 */
export function readChosenModelName(input: Readonly<{
    agentId: string;
    modelId: string;
    modelOptions: readonly ModelOption[];
    composerOptionsInput?: ComposerOptionsInputV1 | null;
    catalogNames?: ModelCatalogNames | null;
}>): string | null {
    const { agentId, catalogNames, composerOptionsInput, modelId } = input;
    const found = findModelOptionForEffectiveModelId(input.modelOptions, modelId);
    if (found && found.label !== found.value) return found.label;
    const named = resolveSessionModelLabel(agentId, composerOptionsInput, modelId) || catalogNames?.retainedModelName?.(modelId);
    if (named) return named;
    if (catalogNames?.namesPending && !supportsFreeformModelSelectionForSession(agentId, composerOptionsInput)) return null;
    return findBundledModelName(modelId) ?? modelId;
}
