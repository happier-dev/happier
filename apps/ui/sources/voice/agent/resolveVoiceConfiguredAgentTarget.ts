import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import { getResolvedBackendCatalogEntries, resolveOperationalBackendTargetForAgentSelection } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { resolveAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import type { PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { refreshAcpCatalog } from '@/sync/engine/settings/acpCatalogEngine';
import { getAcpCatalogSnapshot } from '@/sync/store/settings/acpCatalogSnapshot';
import { storage } from '@/sync/domains/state/storage';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';
import {
    projectVoiceConfiguredAgentTarget,
    VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE,
    type VoiceConfiguredAgentSelection,
    type ResolvedVoiceConfiguredAgentTarget,
} from './projectVoiceConfiguredAgentTarget';

export { VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE } from './projectVoiceConfiguredAgentTarget';
export type { VoiceConfiguredAgentSelection, ResolvedVoiceConfiguredAgentTarget } from './projectVoiceConfiguredAgentTarget';

/** Catalog declarations for the selected carrier, shared by Voice Session creation and Run startup. */
export async function resolveVoiceExecutionAgentCatalogEntry(params: Readonly<{
    backendTarget: PersistedBackendTargetRefV2;
    machineId: string | null | undefined;
    serverId: string;
    signal?: AbortSignal;
    projectionInputs?: Awaited<ReturnType<typeof loadDaemonMergedProjectionInputs>>;
}>) {
    const projection = params.projectionInputs !== undefined ? params.projectionInputs : await loadDaemonMergedProjectionInputs({
        machineId: params.machineId, serverId: params.serverId, signal: params.signal,
        sections: ['agentsById', 'installedPackagesById'],
    });
    const operationalTarget = resolveOperationalBackendTargetForAgentSelection({
        backendTarget: params.backendTarget, mergedProviderProjectionById: projection?.mergedProviderProjectionById,
    });
    if (!operationalTarget) return null;
    const agentId = projection?.mergedBackendProjectionById[operationalTarget.backendId]?.agentId
        ?? operationalTarget.backendId;
    const entry = resolveAgentCatalogProjection(agentId, {
        enabledAgentIds: [],
        mergedProviderProjectionById: projection?.mergedProviderProjectionById,
        mergedBackendProjectionById: projection?.mergedBackendProjectionById,
    });
    return { agentId, entry };
}

/**
 * The ONE resolver that turns the user's configured Voice Agent selection into
 * the exact backend target the spawn and start corridors execute.
 *
 * A selection carrying exact facts (target key and/or qualified identity) is
 * resolved against the current Agent catalog — the machine's projection for
 * external Agents, the local catalog for bundled ones. A selection the current
 * catalog cannot honor fails closed: spawning or starting a different Agent
 * than the one the user picked is a silent correctness bug, not a fallback.
 * Selections written before exact target facts existed keep the legacy raw-id
 * behavior so every persisted bundled profile continues to work.
 */
export async function resolveVoiceConfiguredAgentTarget(params: Readonly<{
    machineId: string | null | undefined;
    selection: VoiceConfiguredAgentSelection;
    accountScope?: ServerAccountScope | null;
    signal?: AbortSignal;
    projectionInputs?: Awaited<ReturnType<typeof loadDaemonMergedProjectionInputs>>;
}>): Promise<ResolvedVoiceConfiguredAgentTarget> {
    const agentId = normalizeNonEmptyString(params.selection.agentId);
    const targetKeySelection = normalizeNonEmptyString(params.selection.agentTargetKey);
    const identitySelection = params.selection.agentIdentity ?? null;
    const unavailable = (): ResolvedVoiceConfiguredAgentTarget => ({
        ok: false,
        errorCode: VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE,
        agentId: agentId ?? '',
        agentTargetKey: targetKeySelection,
    });
    const state = storage.getState();
    const scope = params.accountScope === undefined ? state.settingsScope : params.accountScope;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (params.accountScope !== undefined && (!scope || !lifetime
        || !areAccountSettingsScopesEqual(scope, lifetime.scope))) return unavailable();
    const backendEnabledByTargetKey = state.settings?.backendEnabledByTargetKey ?? null;
    const knownTarget = projectVoiceConfiguredAgentTarget({
        selection: params.selection, entries: null, backendEnabledByTargetKey,
    });
    if (knownTarget) return knownTarget;

    if (!scope || !lifetime || !areAccountSettingsScopesEqual(scope, lifetime.scope)) return unavailable();
    const enabledAgentIds = getEnabledAgentIds({ backendEnabledByTargetKey });
    let projectionInputs: Awaited<ReturnType<typeof loadDaemonMergedProjectionInputs>> = params.projectionInputs ?? null;
    const resolveFromCurrentCatalog = () => {
        const snapshot = getAcpCatalogSnapshot(scope);
        return projectVoiceConfiguredAgentTarget({
            selection: params.selection,
            entries: getResolvedBackendCatalogEntries({
                enabledAgentIds,
                // Retained/loading ACP rows cannot authorize a configured
                // definition. Bundled and installed Agents have other owners.
                acpCatalogSnapshot: snapshot && !snapshot.stale ? snapshot.catalog : undefined,
                backendEnabledByTargetKey,
                mergedProviderProjectionById: projectionInputs?.mergedProviderProjectionById ?? null,
                mergedBackendProjectionById: projectionInputs?.mergedBackendProjectionById ?? null,
                discoveredBackendIds: projectionInputs?.discoveredBackendIds,
            }),
            backendEnabledByTargetKey,
            mergedProviderProjectionById: projectionInputs?.mergedProviderProjectionById,
        })!;
    };
    // Resolve from the selected Agent's actual authority before demanding
    // unrelated configured-ACP rows. End/Start must not turn an unavailable
    // Account ACP row into removal of a still-present bundled Agent.
    const currentTarget = resolveFromCurrentCatalog();
    if (currentTarget.ok) return currentTarget;
    if (identitySelection && params.projectionInputs === undefined) {
        projectionInputs = await loadDaemonMergedProjectionInputs({
            machineId: normalizeNonEmptyString(params.machineId),
            serverId: scope.serverId,
            signal: params.signal,
            sections: ['agentsById', 'installedPackagesById'],
        });
        if (!lifetime.isCurrent()) return unavailable();
        const projectedTarget = resolveFromCurrentCatalog();
        if (projectedTarget.ok) return projectedTarget;
    }
    const snapshot = getAcpCatalogSnapshot(scope);
    if (snapshot?.catalog.status !== 'ready' || snapshot.stale) await refreshAcpCatalog(scope);
    if (!lifetime.isCurrent()) return unavailable();
    return resolveFromCurrentCatalog();
}
