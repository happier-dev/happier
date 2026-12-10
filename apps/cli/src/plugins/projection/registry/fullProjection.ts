import { buildPluginContributionRegistry } from './normalize/package';
import { projectLoadedPluginRegistry } from './loadedProjection';
import { loadCurrentBundledPluginLocatorResult } from './builtIn/locators';
import type { ResolvedContributionInputs } from './types';

export function projectLoadedPluginContributes(
  params: Omit<Parameters<typeof projectLoadedPluginRegistry>[0], 'pluginRegistry'>,
): ResolvedContributionInputs {
    const pluginRegistry = buildPluginContributionRegistry({
        loadedPlugins: params.loadResult.loadedPlugins,
        loadDiagnosticsByPluginId: params.loadResult.diagnosticsByPluginId,
        pluginEnablementById: params.pluginEnablementById,
        admittedGraph: params.admittedGraph,
        providerContributionKeys: params.providerContributionKeys,
        contributionDomain: params.contributionDomain,
        agentIdentity: params.agentIdentity,
        ...(params.provenance === 'external'
            ? {
                referenceGraph: params.referenceGraph ?? loadCurrentBundledPluginLocatorResult().admittedGraph,
            }
            : {}),
    });
    return projectLoadedPluginRegistry({ ...params, pluginRegistry });
}
