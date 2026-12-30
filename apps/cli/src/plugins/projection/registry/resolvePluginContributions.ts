import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { admitPluginContributionGraph } from './normalize/admission';
import { loadEnabledBundledPluginLocatorResult } from './builtIn/locators';
import type { ResolvePluginContributesParams } from './loadedProjection';
import type { ResolvedContributionInputs } from './types';
import { readPluginManifestReferencedPluginIdsV2 } from '@happier-dev/protocol/plugins/manifest/ingest';

export async function resolvePluginContributes(
    params: ResolvePluginContributesParams = {},
): Promise<ResolvedContributionInputs> {
    let loadResult = await loadInstalledPlugins({ happyHomeDir: params.happyHomeDir,
        ...(params.agentIdentity ? { pluginIds: [params.agentIdentity.pluginId] } : { pluginIds: params.pluginIds }),
    });
    // The full reference graph has already been admitted. Even a failed
    // installation can shadow a bundled source, so keep its diagnostics.
    if (params.referenceGraph && loadResult.loadedPlugins.length === 0
        && Object.keys(loadResult.diagnosticsByPluginId).length === 0
        && Object.keys(loadResult.materializationIdsByPluginId ?? {}).length === 0) {
        return {};
    }
    // Installed declarations are dynamic. Keep their reference universe intact,
    // while acquiring only the bundled declarations they actually refer to.
    const providerDomain = params.contributionDomain === 'providers' && !params.agentIdentity;
    const bundledReferenceIds = providerDomain
        ? [...new Set(loadResult.loadedPlugins.flatMap(plugin => [
            plugin.pluginId, ...readPluginManifestReferencedPluginIdsV2(plugin.manifest),
        ]))]
        : params.agentIdentity ? [params.agentIdentity.pluginId] : params.pluginIds;
    let referenceGraph = params.referenceGraph ?? loadEnabledBundledPluginLocatorResult({
        pluginIds: bundledReferenceIds,
        pluginEnablementById: params.pluginEnablementById,
    }).admittedGraph;
    let admittedGraph = admitPluginContributionGraph({ loadedPlugins: loadResult.loadedPlugins, referenceGraph,
        pluginEnablementById: params.pluginEnablementById });
    if (!providerDomain && (params.agentIdentity || params.pluginIds !== undefined) && Object.keys(admittedGraph.diagnosticsByPluginId).length > 0) {
        // Cross-plugin references are a real demand for the reference universe,
        // including installed peers. Keep the existing admission decision whole.
        loadResult = await loadInstalledPlugins({ happyHomeDir: params.happyHomeDir });
        referenceGraph = params.referenceGraph ?? loadEnabledBundledPluginLocatorResult({
            pluginEnablementById: params.pluginEnablementById,
        }).admittedGraph;
        admittedGraph = admitPluginContributionGraph({ loadedPlugins: loadResult.loadedPlugins, referenceGraph,
            pluginEnablementById: params.pluginEnablementById });
    }
    if (params.pluginIds !== undefined && !params.agentIdentity) {
        const selected = new Set(params.pluginIds);
        // Reference admission may need peers; projection still belongs to the requested scope.
        admittedGraph = { ...admittedGraph,
            loadedPlugins: admittedGraph.loadedPlugins.filter(plugin => selected.has(plugin.pluginId)) };
    }
    const project = params.agentIdentity || params.providerContributionKeys || providerDomain
        ? (await import('./selected')).projectSelectedLoadedPluginContributes
        : (await import('./fullProjection')).projectLoadedPluginContributes;
    return project({
        loadResult,
        provenance: 'external',
        existingAgentIds: params.existingAgentIds,
        providerContributionKeys: params.providerContributionKeys,
        contributionDomain: params.contributionDomain,
        agentIdentity: params.agentIdentity,
        referenceGraph,
        admittedGraph,
    });
}
