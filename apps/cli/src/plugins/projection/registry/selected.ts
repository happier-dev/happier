import type { PluginContributionIdentityV1 } from '@happier-dev/protocol';
import { projectPluginContributionRegistry } from './normalize/registry';
import { projectLoadedPluginRegistry } from './loadedProjection';
import { loadCurrentBundledPluginLocatorResult, loadEnabledBundledPluginLocatorResult } from './builtIn/locators';
import { projectBuiltInContributionInputs, type ResolvedBuiltInContributionInputs } from './builtIn/project';
import type { ResolvedContributionInputs } from './types';
import type { ResolvedPluginEnablement } from './types';
import { BUNDLED_FIRST_PARTY_PROVIDER_PLUGIN_IDS } from './sources/generatedBundledPluginManifests';

type ContributionSelection = Readonly<{
  agentIdentity?: PluginContributionIdentityV1;
  providerContributionKeys?: readonly string[];
  contributionDomain?: 'providers';
  pluginIds?: readonly string[];
}>;

/** The existing exact family gate cannot expose Workflow declarations. */
export function projectSelectedLoadedPluginContributes(
  params: Omit<Parameters<typeof projectLoadedPluginRegistry>[0], 'pluginRegistry'>,
): ResolvedContributionInputs {
  if (!params.agentIdentity && !params.providerContributionKeys && !params.contributionDomain) {
    throw new Error('An Agent or Provider selection is required');
  }
  const pluginRegistry = projectPluginContributionRegistry({
    loadedPlugins: params.loadResult.loadedPlugins,
    admittedGraph: params.admittedGraph,
    providerContributionKeys: params.providerContributionKeys,
    contributionDomain: params.contributionDomain,
    agentIdentity: params.agentIdentity,
    ...(params.provenance === 'external' ? { referenceGraph: params.referenceGraph ?? loadCurrentBundledPluginLocatorResult().admittedGraph } : {}),
    // LoadedPlugin carries the canonical ingress result; projection must not
    // structurally parse and copy an already-admitted declaration again.
    canonicalize: (_entry, value) => value,
  });
  return projectLoadedPluginRegistry({ ...params, pluginRegistry });
}

export function resolveSelectedBuiltInContributions(params: ContributionSelection & Readonly<{
  pluginEnablementById?: Readonly<Record<string, ResolvedPluginEnablement>>;
}>): ResolvedBuiltInContributionInputs {
  const bundled = loadEnabledBundledPluginLocatorResult({
    pluginIds: params.agentIdentity ? [params.agentIdentity.pluginId]
      : params.contributionDomain === 'providers'
        ? BUNDLED_FIRST_PARTY_PROVIDER_PLUGIN_IDS.filter(pluginId => !params.pluginIds || params.pluginIds.includes(pluginId))
        : undefined,
    pluginEnablementById: params.pluginEnablementById,
  });
  const projected = projectSelectedLoadedPluginContributes({
    loadResult: { loadedPlugins: bundled.loadedPlugins,
      diagnosticsByPluginId: Object.fromEntries(bundled.pluginFailures.map(failure => [failure.pluginId, [failure.diagnostic]])) },
    provenance: 'first_party', ...params, admittedGraph: bundled.admittedGraph,
  });
  return { ...projectBuiltInContributionInputs(projected, params), pluginEnablementById: params.pluginEnablementById };
}
