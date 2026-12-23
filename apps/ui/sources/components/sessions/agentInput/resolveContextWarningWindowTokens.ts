import { isBundledAgentId } from '@/agents/catalog/catalog';
import { readAgentUniverseBackendTargetKey } from '@/agents/catalog/agentUniverse';
import { resolveAgentUiBehavior, type AgentUiBehavior } from '@/agents/registry/registryUiBehavior';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { resolveSessionModelSelectionDisposition } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import type { CurrentSessionRunnerProcessIdentity } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import type { Metadata } from '@happier-dev/session-core/state';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionModelsState } from '@/sync/domains/sessionControl/readSessionControlMetadata';
import { getAgentStaticModels } from '@happier-dev/agents';
import { readSessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { findCurrentSessionModel } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionContextUsageSnapshotV1 } from '@happier-dev/protocol/usage/contextUsage';

const CONTEXT_WARNING_WINDOW_RATIO = 0.95;

function normalizeModelId(raw: unknown): string {
    return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function normalizeContextWindowTokens(raw: unknown): number | null {
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : null;
}

function resolveCatalogContextWindowTokens(agentId: string, modelId: string): number | null {
    if (!modelId || !isBundledAgentId(agentId)) return null;
    const matchingModel = getAgentStaticModels(agentId)
        .find((model) => normalizeModelId(model.id) === modelId) ?? null;
    return normalizeContextWindowTokens(matchingModel?.contextWindowTokens);
}

/**
 * The Agent's context-window behavior for the machine that owns this Session.
 *
 * An installed Agent's descriptor is a per-machine fact and two machines can
 * hold different versions of it, so a machine-blind read here would warn a
 * Session on machine B using machine A's model rules or default window.
 */
function resolveSessionContextWindowBehavior(
    agentId: string,
    metadata: Metadata | null | undefined,
    accountScope?: ServerAccountScope | null,
): AgentUiBehavior['contextWindow'] {
    return resolveAgentUiBehavior(agentId, resolveSessionMachineId(metadata), accountScope).contextWindow;
}

function resolveBehaviorContextWindowTokensForModel(
    agentId: string,
    metadata: Metadata | null | undefined,
    model: Readonly<{ id?: unknown; description?: unknown }> | null | undefined,
    accountScope?: ServerAccountScope | null,
): number | null {
    const modelId = normalizeModelId(model?.id);
    if (!modelId) return null;
    return normalizeContextWindowTokens(
        resolveSessionContextWindowBehavior(agentId, metadata, accountScope)?.getContextWindowTokensForModel?.({
            modelId,
            description: model?.description,
        }),
    );
}

export function toContextWarningWindowTokens(contextWindowTokens: number): number {
    return Math.max(1, Math.floor(contextWindowTokens * CONTEXT_WARNING_WINDOW_RATIO));
}

type ContextUsageData = Readonly<{
    contextWindowTokens?: number;
    contextSize?: number;
    contextSnapshot?: SessionContextUsageSnapshotV1;
}> | null | undefined;

export function resolveContextWindowTokens(params: Readonly<{
    accountScope?: ServerAccountScope | null;
    agentId: string;
    agentTargetKey?: string | null;
    metadata: Metadata | null | undefined;
    sessionActive?: boolean;
    currentRunnerProcessIdentity?: CurrentSessionRunnerProcessIdentity | null;
    usageData?: ContextUsageData;
}>): number | null {
    const snapshotContextWindowTokens = normalizeContextWindowTokens(
        params.usageData?.contextSnapshot?.windowTokens,
    );
    if (snapshotContextWindowTokens !== null) {
        return snapshotContextWindowTokens;
    }

    const liveContextWindowTokens = normalizeContextWindowTokens(params.usageData?.contextWindowTokens);
    if (liveContextWindowTokens !== null) {
        return liveContextWindowTokens;
    }

    const assumed = resolveAssumedContextWindowTokens(params);
    const bumpForObservedUsage = resolveSessionContextWindowBehavior(params.agentId, params.metadata, params.accountScope)
        ?.bumpContextWindowTokensForObservedUsage;
    return assumed === null || !bumpForObservedUsage
        ? assumed
        : bumpForObservedUsage({
            contextWindowTokens: assumed,
            observedUsedTokens: params.usageData?.contextSize,
        });
}

function resolveAssumedContextWindowTokens(params: Readonly<{
    accountScope?: ServerAccountScope | null;
    agentId: string;
    agentTargetKey?: string | null;
    metadata: Metadata | null | undefined;
    sessionActive?: boolean;
    currentRunnerProcessIdentity?: CurrentSessionRunnerProcessIdentity | null;
    usageData?: ContextUsageData;
}>): number | null {
    if (typeof params.sessionActive !== 'boolean') {
        return null;
    }
    const agentTargetKey = params.agentTargetKey ?? readAgentUniverseBackendTargetKey(params.agentId);
    if (agentTargetKey === null) return null;
    const disposition = resolveSessionModelSelectionDisposition({
        agentId: params.agentId,
        agentTargetKey,
        metadata: params.metadata,
        sessionActive: params.sessionActive,
        currentRunnerProcessIdentity: params.currentRunnerProcessIdentity ?? null,
    });
    const contextSelection = disposition.contextSelection;
    if (params.sessionActive && contextSelection === null) {
        return null;
    }
    const providerBinding = readSessionProviderBindingMetadataV1(params.metadata);
    const sessionModelsState = readSessionModelsState(params.metadata);
    const selectedModelId = normalizeModelId(contextSelection?.modelId);
    if (contextSelection !== null && contextSelection.providerConnectionId !== null) {
        const bindingModel = providerBinding
            && 'connectionId' in providerBinding
            && providerBinding.connectionId === contextSelection.providerConnectionId
            && normalizeModelId(providerBinding.model?.id) === selectedModelId
            ? providerBinding.model
            : null;
        const bindingContextWindowTokens = normalizeContextWindowTokens(bindingModel?.contextWindowTokens);
        if (bindingContextWindowTokens !== null) return bindingContextWindowTokens;
        if (!sessionModelsState || sessionModelsState.agentId !== params.agentId) return null;
        const selectedProviderModel = Array.isArray(sessionModelsState.availableModels)
            ? sessionModelsState.availableModels.find(
                (model) => normalizeModelId(model.id) === selectedModelId,
            )
            : null;
        return normalizeContextWindowTokens(selectedProviderModel?.contextWindowTokens);
    }

    if (sessionModelsState && sessionModelsState.agentId === params.agentId) {
        const currentModel = findCurrentSessionModel(sessionModelsState);
        const matchingModel = currentModel && normalizeModelId(currentModel.id) === selectedModelId
            ? currentModel
            : sessionModelsState.availableModels?.find((model) => normalizeModelId(model.id) === selectedModelId);
        const contextWindowTokens = normalizeContextWindowTokens(matchingModel?.contextWindowTokens)
            ?? resolveBehaviorContextWindowTokensForModel(params.agentId, params.metadata, matchingModel, params.accountScope);
        if (contextWindowTokens !== null) {
            return contextWindowTokens;
        }
    }

    const behaviorContextWindowTokens = resolveBehaviorContextWindowTokensForModel(
        params.agentId,
        params.metadata,
        { id: selectedModelId },
        params.accountScope,
    );
    if (behaviorContextWindowTokens !== null) {
        return behaviorContextWindowTokens;
    }

    return resolveCatalogContextWindowTokens(params.agentId, selectedModelId)
        ?? normalizeContextWindowTokens(
            resolveSessionContextWindowBehavior(params.agentId, params.metadata, params.accountScope)?.getDefaultContextWindowTokens?.(),
        );
}

export function resolveContextWarningWindowTokens(params: Readonly<{
    accountScope?: ServerAccountScope | null;
    agentId: string;
    agentTargetKey?: string | null;
    metadata: Metadata | null | undefined;
    sessionActive?: boolean;
    currentRunnerProcessIdentity?: CurrentSessionRunnerProcessIdentity | null;
    usageData?: ContextUsageData;
}>): number | null {
    const contextWindowTokens = resolveContextWindowTokens(params);
    return contextWindowTokens === null ? null : toContextWarningWindowTokens(contextWindowTokens);
}
