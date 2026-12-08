import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { CapabilitiesDetectRequest, CapabilitiesDetectResponse, MachineAgentInventoryItem } from '@happier-dev/protocol/capabilities';
import type { DemoStory } from '@happier-dev/protocol/demo/story';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginMachineMaterializationSnapshotV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { REGISTRY_ACTION_INPUT_SCHEMAS_V1 as inputs } from '@happier-dev/protocol/registries/registryActionsV1';
import { registrySourceSupportsKindV1 } from '@happier-dev/protocol/registries/registrySourcesV1';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { readBundledAgentPresentation } from '@happier-dev/agents/presentation';
import { MARKETPLACE_CAPABILITY_ID } from '@/components/settings/plugins/model/pluginMarketplaceModel';
import {
    applyPluginAccountAvailabilityProjectionRefresh,
    ensureBundledPluginUiDeclarationsLoaded,
} from '@/sync/domains/plugins/availability/projection';
import { demoUnavailableError } from '@/sync/runtime/demoUnavailable';
import { applyPromptLibraryCatalogSnapshot } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import type { DemoBackend } from './demoBackend';

export async function registerDemoPlugins(backend: DemoBackend, story: DemoStory, serverIdentityId: string): Promise<void> {
    const { source, registrySources, items, machineId, capability, contributions } = story.plugins;
    const scope = { serverId: story.serverId, accountId: story.profile.id };
    const agentId = 'claude';
    const identity = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId];
    const title = readBundledAgentPresentation(agentId)?.name ?? 'Claude';
    const agent = {
        id: agentId, identity, title, channel: 'stable', isBuiltIn: true, catalogAgentId: agentId, iconAgentId: agentId,
        providerOwnedEnvironmentKeys: [],
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
    } satisfies PluginProjectionV2['agentsById'][string];
    const agentProbe = {
        installed: true, version: null, latestVersion: null, update: { supported: false, command: null },
        signIn: { status: 'signedIn', required: false, loginSupport: 'unsupported' }, platform: { supported: true },
        install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [],
    } satisfies Omit<MachineAgentInventoryItem, 'agentId' | 'title'>;
    const projection = {
        ...contributions.projection,
        installedPackagesById: {
            ...contributions.projection.installedPackagesById,
            [identity.pluginId]: { id: identity.pluginId, displayName: title, version: '1.0.0',
                source: { kind: 'bundled', locator: identity.pluginId }, enabled: true },
        },
        agentsById: { [agentId]: agent },
    } satisfies PluginProjectionV2;
    const snapshot = PluginMachineMaterializationSnapshotV1Schema.parse({
        serverIdentityId, machineId,
        materializations: Object.values(contributions.projection.installedPackagesById).map(plugin => ({
            serverIdentityId, machineId, materializationId: plugin.occurrenceId, pluginId: plugin.id, version: plugin.version,
            sourceClass: 'gitRepository', portableRelease: false, uiArtifacts: [], enabled: plugin.enabled,
            trustState: 'trusted', observedAt: story.nowMs,
        })),
    });
    await ensureBundledPluginUiDeclarationsLoaded();
    applyPluginAccountAvailabilityProjectionRefresh({
        scope, failedPluginIds: [],
        snapshot: { availabilityCursor: 0, intentReads: [], snapshots: [snapshot], materializations: snapshot.materializations },
    });
    applyPromptLibraryCatalogSnapshot(scope, {
        catalog: { status: 'ready', rows: [{ record: { key: 'registry-sources', value: registrySources }, revision: 1 }],
            tombstones: [], diagnostics: [] },
        rawSettings: {}, sourceSettingsVersion: 1,
    }, true);
    backend.registerAction('registries.sources.list', input => {
        const { kind } = inputs['registries.sources.list'].parse(input);
        return { ok: true, result: { sources: !kind || registrySourceSupportsKindV1(source, kind) ? [source] : [] } };
    });
    backend.registerAction('registries.items.list', input => {
        const { kind, sourceIds, query, cursor } = inputs['registries.items.list'].parse(input);
        const eligible = registrySourceSupportsKindV1(source, kind) && (!sourceIds || sourceIds.includes(source.id));
        const summaries = cursor ? [] : items.map(item => item.summary).filter(item =>
            !query || item.title.toLowerCase().includes(query.trim().toLowerCase()));
        return { ok: true, result: { pages: eligible ? [{ sourceId: source.id,
            status: { state: 'ok', fetchedAt: story.nowMs }, items: summaries, nextCursor: null, total: summaries.length }] : [] } };
    });
    backend.registerAction('registries.items.read', input => {
        const { kind, sourceId, itemId } = inputs['registries.items.read'].parse(input);
        const item = items.find(candidate => candidate.summary.sourceId === sourceId && candidate.summary.itemId === itemId
            && candidate.summary.kind === kind);
        return item ? { ok: true, result: { item } } : { ok: false, errorCode: 'not_found', error: 'not_found' };
    });
    backend.registerRpc(RPC_METHODS.CAPABILITIES_DETECT, ({ target, payload }) => {
        if (target.id !== machineId) throw demoUnavailableError(RPC_METHODS.CAPABILITIES_DETECT);
        const requested = (payload as CapabilitiesDetectRequest | undefined)?.requests;
        const available = {
            [MARKETPLACE_CAPABILITY_ID]: { ok: true, checkedAt: story.nowMs, data: capability },
            [`cli.${agentId}`]: { ok: true, checkedAt: story.nowMs, data: agentProbe },
        } as const;
        return { protocolVersion: 1, results: Object.fromEntries(Object.entries(available)
            .filter(([id]) => requested?.some(request => request.id === id))) } satisfies CapabilitiesDetectResponse;
    });
    backend.registerRpc(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, ({ target }) => {
        if (target.id !== machineId) throw demoUnavailableError(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
        return { ...contributions, projection };
    });
}
