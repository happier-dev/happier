import { buildPluginContributionRegistry } from './normalize/package';
import { projectLoadedPluginRegistry } from './loadedProjection';
import { loadCurrentBundledPluginLocatorResult } from './builtIn/locators';
import type { AdmittedPluginContributionGraph } from './normalize/admission';
import type { ResolvedContributionInputs } from './types';

const firstPartyFullProjectionByAdmittedGraph = new WeakMap<AdmittedPluginContributionGraph, ResolvedContributionInputs>();

function canReuseFirstPartyFullProjection(
  params: Omit<Parameters<typeof projectLoadedPluginRegistry>[0], 'pluginRegistry'>,
): params is Omit<Parameters<typeof projectLoadedPluginRegistry>[0], 'pluginRegistry'> & Readonly<{
  admittedGraph: AdmittedPluginContributionGraph;
}> {
  return params.admittedGraph !== undefined
    && params.provenance === 'first_party'
    && params.loadResult.loadedPlugins === params.admittedGraph.loadedPlugins
    && Object.keys(params.loadResult.diagnosticsByPluginId).length === 0
    && params.pluginIds === undefined
    && params.existingAgentIds === undefined
    && params.providerContributionKeys === undefined
    && params.contributionDomain === undefined
    && params.agentIdentity === undefined
    && params.referenceGraph === undefined
    && params.pluginEnablementById === undefined;
}

export function projectLoadedPluginContributes(
  params: Omit<Parameters<typeof projectLoadedPluginRegistry>[0], 'pluginRegistry'>,
): ResolvedContributionInputs {
    const reusable = canReuseFirstPartyFullProjection(params);
    if (reusable) {
        const cached = firstPartyFullProjectionByAdmittedGraph.get(params.admittedGraph);
        if (cached) return cached;
    }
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
    const projected = projectLoadedPluginRegistry({ ...params, pluginRegistry });
    if (reusable) {
        const frozen = Object.freeze(projected);
        firstPartyFullProjectionByAdmittedGraph.set(params.admittedGraph, frozen);
        return frozen;
    }
    return projected;
}
